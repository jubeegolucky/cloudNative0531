import { Gauge } from "prom-client";
import { env } from "./env.js";
import { redisConnection, reminderQueue, reportQueue } from "./queue.js";

const QUEUE_COUNT_TYPES = [
  "waiting",
  "active",
  "delayed",
  "completed",
  "failed",
  "paused",
  "prioritized",
  "waiting-children",
] as const;

const WORKER_HEARTBEATS = [
  { worker: "nc-worker", queue: "report.new", key: "nc:worker:heartbeat:report.new" },
  { worker: "nc-worker", queue: "reminder.scan", key: "nc:worker:heartbeat:reminder.scan" },
] as const;

const WORKER_HEALTH_THRESHOLD_SECONDS = 60;
let customMetricsRegistered = false;

function parseHeartbeatAgeSeconds(raw: string | null): number {
  if (!raw) return -1;
  const timestampMs = Number(raw);
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return -1;
  return Math.max(0, Math.round((Date.now() - timestampMs) / 1000));
}

export function registerCustomMetrics() {
  if (customMetricsRegistered) return;
  customMetricsRegistered = true;

  const queueMonitorUp = new Gauge({
    name: "nc_queue_monitor_up",
    help: "Whether API can collect BullMQ queue metrics from Redis.",
  });

  // eslint-disable-next-line sonarjs/constructor-for-side-effects -- prom-client registers gauges globally.
  new Gauge({
    name: "nc_queue_jobs",
    help: "BullMQ job counts by queue and state.",
    labelNames: ["queue", "state"] as const,
    collect: async function () {
      this.reset();
      const queues = [
        { name: "report.new", queue: reportQueue },
        { name: "reminder.scan", queue: reminderQueue },
      ];
      try {
        for (const item of queues) {
          const [counts, repeatables] = await Promise.all([
            item.queue.getJobCounts(...QUEUE_COUNT_TYPES),
            item.queue.getRepeatableJobs(),
          ]);
          for (const state of QUEUE_COUNT_TYPES) {
            this.set({ queue: item.name, state }, counts[state] ?? 0);
          }
          this.set({ queue: item.name, state: "repeatable" }, repeatables.length);
        }
        queueMonitorUp.set(1);
      } catch {
        queueMonitorUp.set(0);
      }
    },
  });

  // eslint-disable-next-line sonarjs/constructor-for-side-effects -- prom-client registers gauges globally.
  new Gauge({
    name: "nc_worker_heartbeat_age_seconds",
    help: "Seconds since the worker last wrote a heartbeat. -1 means missing heartbeat.",
    labelNames: ["worker", "queue"] as const,
    collect: async function () {
      this.reset();
      try {
        for (const heartbeat of WORKER_HEARTBEATS) {
          const raw = await redisConnection.get(heartbeat.key);
          this.set(
            { worker: heartbeat.worker, queue: heartbeat.queue },
            parseHeartbeatAgeSeconds(raw),
          );
        }
      } catch {
        for (const heartbeat of WORKER_HEARTBEATS) {
          this.set({ worker: heartbeat.worker, queue: heartbeat.queue }, -1);
        }
      }
    },
  });

  // eslint-disable-next-line sonarjs/constructor-for-side-effects -- prom-client registers gauges globally.
  new Gauge({
    name: "nc_worker_up",
    help: "Worker health inferred from Redis heartbeat. 1 is healthy, 0 is stale or missing.",
    labelNames: ["worker", "queue"] as const,
    collect: async function () {
      this.reset();
      try {
        for (const heartbeat of WORKER_HEARTBEATS) {
          const raw = await redisConnection.get(heartbeat.key);
          const ageSeconds = parseHeartbeatAgeSeconds(raw);
          this.set(
            { worker: heartbeat.worker, queue: heartbeat.queue },
            ageSeconds >= 0 && ageSeconds <= WORKER_HEALTH_THRESHOLD_SECONDS ? 1 : 0,
          );
        }
      } catch {
        for (const heartbeat of WORKER_HEARTBEATS) {
          this.set({ worker: heartbeat.worker, queue: heartbeat.queue }, 0);
        }
      }
    },
  });

  // eslint-disable-next-line sonarjs/constructor-for-side-effects -- prom-client registers gauges globally.
  new Gauge({
    name: "nc_worker_last_job_duration_ms",
    help: "Last completed or failed BullMQ job processing duration in milliseconds.",
    labelNames: ["queue"] as const,
    collect: async function () {
      this.reset();
      try {
        const durations = await redisConnection.hgetall("nc:worker:last_job_duration_ms");
        for (const heartbeat of WORKER_HEARTBEATS) {
          const value = Number(durations[heartbeat.queue] ?? 0);
          this.set({ queue: heartbeat.queue }, Number.isFinite(value) ? value : 0);
        }
      } catch {
        for (const heartbeat of WORKER_HEARTBEATS) {
          this.set({ queue: heartbeat.queue }, 0);
        }
      }
    },
  });

  // eslint-disable-next-line sonarjs/constructor-for-side-effects -- prom-client registers gauges globally.
  new Gauge({
    name: "nc_worker_jobs_observed",
    help: "Worker job outcomes observed by the worker and stored in Redis.",
    labelNames: ["queue", "status"] as const,
    collect: async function () {
      this.reset();
      try {
        for (const heartbeat of WORKER_HEARTBEATS) {
          const outcomes = await redisConnection.hgetall(`nc:worker:jobs:${heartbeat.queue}`);
          for (const [status, raw] of Object.entries(outcomes)) {
            const value = Number(raw);
            this.set(
              { queue: heartbeat.queue, status },
              Number.isFinite(value) && value >= 0 ? value : 0,
            );
          }
        }
      } catch {
        // Keep the scrape alive; worker_up/queue_monitor_up carry the failure signal.
      }
    },
  });

  new Gauge({
    name: "nc_build_info",
    help: "Build metadata for the API process.",
    labelNames: ["service", "version", "commit"] as const,
  }).set(
    {
      service: "api",
      version: process.env.npm_package_version ?? "0.1.0",
      commit: env.COMMIT_SHA ?? "unknown",
    },
    1,
  );
}
