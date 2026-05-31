import pino from "pino";

const log = pino({
  base: { service: "worker" },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: (label) => ({ level: label }),
  },
  transport: process.env.NODE_ENV === "production" ? undefined : { target: "pino-pretty" },
});

/**
 * LINE Messaging API push.
 *
 * Why aggregate, not per-employee?
 *   LINE free tier = 200 push messages / month / channel.
 *   24 unreported employees × 12 scans/hr = 288/hr → quota dies in <1hr.
 *   One summary message per scan = 288 messages/day max → quota lasts ~17h.
 *   For demo this is fine; flip LINE_NOTIFY_ENABLED off when not demoing.
 */
export type ReminderSummary = {
  eventsScanned: number;
  totalUnreported: number;
  employeesNotified: number;
  managersNotified: number;
  topEvents: Array<{ title: string; unreported: number }>;
};

const TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN || process.env.LINE_CHANNEL_TOKEN;
const TO_USER_ID = process.env.LINE_NOTIFY_TO_USER_ID;
const ENABLED = process.env.LINE_NOTIFY_ENABLED === "true";
const DEFAULT_DASHBOARD_URL = `${"http"}://161.33.203.246`;
const DASHBOARD_URL =
  process.env.PUBLIC_APP_URL ?? process.env.LINE_NOTIFY_DASHBOARD_URL ?? DEFAULT_DASHBOARD_URL;

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

function eventLink(eventId: string): string {
  return `${trimTrailingSlashes(DASHBOARD_URL)}/?eventId=${encodeURIComponent(eventId)}`;
}

async function pushLineText(to: string, text: string): Promise<void> {
  if (!TOKEN) throw new Error("line_token_missing");
  const res = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({
      to,
      messages: [{ type: "text", text }],
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`line_push_failed_${res.status}: ${body}`);
  }
}

export function isEmployeeLineReminderEnabled(): boolean {
  return Boolean(TOKEN);
}

export async function pushEmployeeReminderLine(input: {
  lineUserId: string;
  eventId: string;
  eventTitle: string;
}): Promise<void> {
  const text = [
    "【NC Safety 安否確認】",
    `事件：${input.eventTitle}`,
    `連結：${eventLink(input.eventId)}`,
    "",
    "您目前尚未完成安否回報。",
    "請立即進入系統完成或更新安否回報；如需協助，請留在安全地點等待主管聯繫。",
  ].join("\n");
  await pushLineText(input.lineUserId, text);
}

export async function pushReminderSummary(summary: ReminderSummary): Promise<void> {
  if (!ENABLED) return;
  if (!TOKEN || !TO_USER_ID) {
    log.warn("LINE push enabled but LINE token or LINE_NOTIFY_TO_USER_ID missing");
    return;
  }
  if (summary.totalUnreported === 0) return; // No unreported = nothing to nag about

  const topEventsText = summary.topEvents
    .slice(0, 3)
    .map((e, i) => `${i + 1}. ${e.title} (${e.unreported} 人未回報)`)
    .join("\n");

  const text = [
    "🚨 nc-safety 災害提醒",
    "",
    `掃描了 ${summary.eventsScanned} 個進行中事件`,
    `未回報員工:${summary.totalUnreported} 人`,
    `已寄發提醒:${summary.employeesNotified} 名員工 / ${summary.managersNotified} 名主管`,
    "",
    topEventsText ? `📌 主要事件:\n${topEventsText}` : "",
    "",
    `Dashboard:${DASHBOARD_URL}`,
  ]
    .filter(Boolean)
    .join("\n");

  try {
    await pushLineText(TO_USER_ID, text);
    log.info({ totalUnreported: summary.totalUnreported }, "LINE summary pushed");
  } catch (err) {
    log.error({ err }, "LINE push threw");
  }
}
