import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, type Job } from "bullmq";
import { Redis as IORedis } from "ioredis";
import pino from "pino";
import { eventWorkAreaIds, prisma, Prisma, ReportStatus, type NotifChannel } from "@nc/db";
import {
  isEmployeeLineReminderEnabled,
  pushEmployeeReminderLine,
  pushReminderSummary,
  type ReminderSummary,
} from "./lineNotify.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../../.env"), override: true });

const log = pino({
  base: { service: "worker" },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: (label) => ({ level: label }),
  },
  transport: process.env.NODE_ENV === "production" ? undefined : { target: "pino-pretty" },
});

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const connection = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
const pub = new IORedis(REDIS_URL); // separate conn for publish
const WORKER_HEARTBEAT_TTL_SECONDS = 90;
const WORKER_HEARTBEAT_INTERVAL_MS = 10_000;
const PRISMA_IN_BATCH_SIZE = 5_000;
const PRISMA_CREATE_BATCH_SIZE = 1_000;

type ReportJob = {
  eventId: string;
  empId: string;
  status: keyof typeof ReportStatus;
  message?: string;
  location?: string;
  reportedAt: string;
  traceId?: string;
};

type ReminderScanJob = {
  actorId?: string;
  companyId?: string;
  workAreaId?: string | null;
};

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

async function reportedEmployeeIdsForEvent(
  eventId: string,
  empIds: string[],
): Promise<Set<string>> {
  const reportedIds = new Set<string>();
  for (const batch of chunks(empIds, PRISMA_IN_BATCH_SIZE)) {
    if (batch.length === 0) continue;
    const reports = await prisma.report.findMany({
      where: { eventId, empId: { in: batch } },
      select: { empId: true },
    });
    for (const report of reports) reportedIds.add(report.empId);
  }
  return reportedIds;
}

async function recentNotificationEmployeeIds(
  eventId: string,
  empIds: string[],
  channel: NotifChannel,
  since: Date,
): Promise<Set<string>> {
  const recentIds = new Set<string>();
  for (const batch of chunks(empIds, PRISMA_IN_BATCH_SIZE)) {
    if (batch.length === 0) continue;
    const logs = await prisma.notificationLog.findMany({
      where: {
        eventId,
        empId: { in: batch },
        channel,
        createdAt: { gte: since },
      },
      select: { empId: true },
    });
    for (const logRow of logs) recentIds.add(logRow.empId);
  }
  return recentIds;
}

async function createNotificationLogsInBatches(rows: Prisma.NotificationLogCreateManyInput[]) {
  for (const batch of chunks(rows, PRISMA_CREATE_BATCH_SIZE)) {
    if (batch.length > 0) await prisma.notificationLog.createMany({ data: batch });
  }
}

async function writeWorkerHeartbeat(queueName: "report.new" | "reminder.scan") {
  try {
    await pub.set(
      `nc:worker:heartbeat:${queueName}`,
      String(Date.now()),
      "EX",
      WORKER_HEARTBEAT_TTL_SECONDS,
    );
  } catch (err) {
    log.warn({ err, queueName }, "worker heartbeat write failed");
  }
}

async function recordWorkerJob(
  queueName: "report.new" | "reminder.scan",
  status: "completed" | "failed",
  durationMs: number,
) {
  try {
    const pipeline = pub.pipeline();
    pipeline.set(
      `nc:worker:heartbeat:${queueName}`,
      String(Date.now()),
      "EX",
      WORKER_HEARTBEAT_TTL_SECONDS,
    );
    pipeline.hset("nc:worker:last_job_duration_ms", queueName, String(Math.max(0, durationMs)));
    pipeline.hincrby(`nc:worker:jobs:${queueName}`, status, 1);
    await pipeline.exec();
  } catch (err) {
    log.warn({ err, queueName, status }, "worker metric write failed");
  }
}

function jobDurationMs(job: Job<unknown>): number {
  if (typeof job.finishedOn === "number" && typeof job.processedOn === "number") {
    return Math.max(0, job.finishedOn - job.processedOn);
  }
  return 0;
}

function startHeartbeat() {
  const beat = () => {
    Promise.all([writeWorkerHeartbeat("report.new"), writeWorkerHeartbeat("reminder.scan")]).catch(
      (err) => log.warn({ err }, "worker heartbeat batch failed"),
    );
  };
  beat();
  const timer = setInterval(beat, WORKER_HEARTBEAT_INTERVAL_MS);
  timer.unref();
  return timer;
}

async function processReport(job: Job<ReportJob>) {
  const { eventId, empId, status, message, location, reportedAt, traceId } = job.data;

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { closed: true },
  });
  if (!event || event.closed) {
    log.warn({ eventId, empId, traceId }, "report ignored because event is closed or missing");
    return;
  }

  // Idempotent upsert on (eventId, empId)
  await prisma.report.upsert({
    where: { eventId_empId: { eventId, empId } },
    create: {
      eventId,
      empId,
      status: status as ReportStatus,
      message,
      location,
      reportedAt: new Date(reportedAt),
    },
    update: {
      status: status as ReportStatus,
      message,
      location,
      reportedAt: new Date(reportedAt),
    },
  });

  // Update Redis live-stats (sorted by status)
  const statsKey = `stats:event:${eventId}`;
  await pub.hincrby(statsKey, status, 1);
  await pub.expire(statsKey, 60 * 60 * 24);

  // Notify dashboards via pub/sub
  await pub.publish(
    "stats.updated",
    JSON.stringify({ eventId, empId, status, at: new Date().toISOString() }),
  );

  log.info({ eventId, empId, status, traceId }, "report persisted");
}

const worker = new Worker<ReportJob>("report.new", processReport, {
  connection,
  concurrency: 10,
});

const heartbeatTimer = startHeartbeat();

worker.on("active", () => void writeWorkerHeartbeat("report.new"));
worker.on("completed", (job) => {
  log.debug({ id: job.id, durationMs: jobDurationMs(job) }, "job done");
  void recordWorkerJob("report.new", "completed", jobDurationMs(job));
});
worker.on("failed", (job, err) => {
  log.error({ id: job?.id, err, durationMs: job ? jobDurationMs(job) : 0 }, "job failed");
  void recordWorkerJob("report.new", "failed", job ? jobDurationMs(job) : 0);
});

log.info("Report worker started, waiting for jobs…");

/**
 * Reminder scan — runs from either the env-controlled schedule or the admin demo trigger.
 *
 * Job:
 *   1. Iterate every open Event.
 *   2. For each event, find Employees in scope who do NOT have a Report yet.
 *   3. Insert NotificationLog rows with channel=FCM, status=SENT (simulated).
 *   4. Also nudge each Manager whose subordinate(s) are unreported (channel=EMAIL).
 *
 * Dedupe: a NotificationLog within the past hour for (eventId, empId, channel) blocks a new one.
 */
const REMINDER_DEDUPE_MS = 60 * 60 * 1000;

async function processReminderScan(job: Job<ReminderScanJob>) {
  const scanScope = job.data ?? {};
  const openEvents = await prisma.event.findMany({
    where: {
      closed: false,
      ...(scanScope.companyId ? { companyId: scanScope.companyId } : {}),
    },
    select: { id: true, companyId: true, scope: true },
  });
  if (openEvents.length === 0) {
    log.debug("reminder scan: no open events");
    return { events: 0, employeeReminders: 0, managerReminders: 0 };
  }

  let employeeReminders = 0;
  let employeeLineSent = 0;
  let employeeLineFailed = 0;
  let managerReminders = 0;
  let totalUnreported = 0;
  const eventStats: Array<{ title: string; unreported: number }> = [];
  const since = new Date(Date.now() - REMINDER_DEDUPE_MS);

  for (const ev of openEvents) {
    const fullEvent = await prisma.event.findUnique({
      where: { id: ev.id },
      select: { title: true },
    });
    const eventWorkAreas = eventWorkAreaIds(ev.scope);
    if (eventWorkAreas && scanScope.workAreaId && !eventWorkAreas.includes(scanScope.workAreaId)) {
      continue;
    }
    let workAreaWhere: string | { in: string[] } | undefined;
    if (scanScope.workAreaId) {
      workAreaWhere = scanScope.workAreaId;
    } else if (eventWorkAreas && eventWorkAreas.length > 0) {
      workAreaWhere = { in: eventWorkAreas };
    }
    const allEmps = await prisma.employee.findMany({
      where: {
        companyId: ev.companyId,
        active: true,
        role: { not: "ADMIN" },
        ...(workAreaWhere ? { workAreaId: workAreaWhere } : {}),
      },
      select: { id: true, role: true, deptId: true, name: true, email: true, lineUserId: true },
    });
    const reportedIds = await reportedEmployeeIdsForEvent(
      ev.id,
      allEmps.map((e) => e.id),
    );
    const unreported = allEmps.filter((e) => !reportedIds.has(e.id));
    if (unreported.length === 0) continue;

    totalUnreported += unreported.length;
    eventStats.push({ title: fullEvent?.title ?? ev.id, unreported: unreported.length });

    // ─ Employee reminders ───────────────────────────────────────────
    const empIdsToRemind = unreported.map((e) => e.id);
    const recentEmpLogged = await recentNotificationEmployeeIds(
      ev.id,
      empIdsToRemind,
      "FCM",
      since,
    );
    const empPayload = empIdsToRemind
      .filter((id) => !recentEmpLogged.has(id))
      .map((empId) => ({
        eventId: ev.id,
        empId,
        channel: "FCM" as const,
        status: "SENT" as const,
      }));
    if (empPayload.length > 0) {
      await createNotificationLogsInBatches(empPayload);
      employeeReminders += empPayload.length;

      if (isEmployeeLineReminderEnabled()) {
        const newlyRemindedIds = new Set(empPayload.map((row) => row.empId));
        const lineTargets = unreported.filter((employee) => {
          return newlyRemindedIds.has(employee.id) && Boolean(employee.lineUserId);
        });
        const lineResults = await Promise.allSettled(
          lineTargets.map(async (employee) => {
            await pushEmployeeReminderLine({
              lineUserId: employee.lineUserId!,
              eventId: ev.id,
              eventTitle: fullEvent?.title ?? ev.id,
            });
            return employee.id;
          }),
        );
        const lineLogs = lineResults.map((result, index) => {
          const employee = lineTargets[index]!;
          if (result.status === "fulfilled") {
            employeeLineSent++;
            return {
              eventId: ev.id,
              empId: employee.id,
              channel: "LINE" as const,
              status: "SENT" as const,
            };
          }
          employeeLineFailed++;
          return {
            eventId: ev.id,
            empId: employee.id,
            channel: "LINE" as const,
            status: "FAILED" as const,
            lastError: result.reason instanceof Error ? result.reason.message : "LINE push failed",
          };
        });
        if (lineLogs.length > 0) {
          await createNotificationLogsInBatches(lineLogs);
        }
      }
    }

    // ─ Manager reminders (one per manager whose dept tree has any unreported) ──
    const unreportedDeptIds = new Set(unreported.map((e) => e.deptId));
    const managers = allEmps.filter((e) => e.role === "MANAGER" && unreportedDeptIds.has(e.deptId));
    if (managers.length === 0) continue;
    const managerIds = managers.map((m) => m.id);
    const recentMgrLogged = await recentNotificationEmployeeIds(ev.id, managerIds, "EMAIL", since);
    const mgrPayload = managerIds
      .filter((id) => !recentMgrLogged.has(id))
      .map((empId) => ({
        eventId: ev.id,
        empId,
        channel: "EMAIL" as const,
        status: "SENT" as const,
      }));
    if (mgrPayload.length > 0) {
      await createNotificationLogsInBatches(mgrPayload);
      managerReminders += mgrPayload.length;
    }
  }

  log.info(
    {
      events: openEvents.length,
      employeeReminders,
      employeeLineSent,
      employeeLineFailed,
      managerReminders,
      totalUnreported,
    },
    "reminder scan finished",
  );

  // Best-effort LINE push (no-op if LINE_NOTIFY_ENABLED != "true")
  const summary: ReminderSummary = {
    eventsScanned: openEvents.length,
    totalUnreported,
    employeesNotified: employeeLineSent || employeeReminders,
    managersNotified: managerReminders,
    topEvents: eventStats.sort((a, b) => b.unreported - a.unreported),
  };
  await pushReminderSummary(summary);

  return { events: openEvents.length, employeeReminders, managerReminders };
}

const reminderWorker = new Worker("reminder.scan", processReminderScan, {
  connection,
  concurrency: 1,
});
reminderWorker.on("active", () => void writeWorkerHeartbeat("reminder.scan"));
reminderWorker.on("completed", (job) => {
  log.debug({ id: job.id, durationMs: jobDurationMs(job) }, "reminder scan done");
  void recordWorkerJob("reminder.scan", "completed", jobDurationMs(job));
});
reminderWorker.on("failed", (job, err) => {
  log.error({ id: job?.id, err, durationMs: job ? jobDurationMs(job) : 0 }, "reminder scan failed");
  void recordWorkerJob("reminder.scan", "failed", job ? jobDurationMs(job) : 0);
});

log.info("Reminder worker started, waiting for reminder scan jobs…");

async function shutdown() {
  log.info("Shutting down worker…");
  clearInterval(heartbeatTimer);
  await worker.close();
  await reminderWorker.close();
  await connection.quit();
  await pub.quit();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
