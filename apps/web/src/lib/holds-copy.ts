import { bandToday, describeTaskDueDate, holdState, scrubCopiedField, type HoldState } from "@storyboard/shared";

/** Fields already on a hold row, plus optional notes and priority that must be redacted. */
export type HoldCopyInput = {
  title?: string | null;
  venueName?: string | null;
  date?: string | Date | null;
  expiresOn?: string | Date | null;
  state?: HoldState | null;
  priority?: string | null;
  notes?: string | null;
};

const STATUS: Record<HoldState, string> = {
  active: "Held",
  expiring: "Ends soon",
  no_expiry: "No last day",
  expired: "expired - ran out"
};

function isInstant(value: unknown): value is Date {
  return Object.prototype.toString.call(value) === "[object Date]";
}

function parseInstant(value: string | Date | null | undefined): Date | null {
  if (isInstant(value)) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (day) {
    const year = Number(day[1]);
    const month = Number(day[2]);
    const date = Number(day[3]);
    const utc = new Date(Date.UTC(year, month - 1, date));
    if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== date) return null;
    return utc;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function utcDayKey(value: string | Date | null | undefined): string | null {
  const instant = parseInstant(value);
  if (!instant) return null;
  const month = String(instant.getUTCMonth() + 1).padStart(2, "0");
  const day = String(instant.getUTCDate()).padStart(2, "0");
  return `${instant.getUTCFullYear()}-${month}-${day}`;
}

function dateLabel(value: string | Date | null | undefined, today: string): string | null {
  const key = utcDayKey(value);
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const described = describeTaskDueDate(`${key}T12:00:00.000Z`, new Date(`${today}T12:00:00.000Z`));
  if (!described) return null;
  const flag = described.timing === "past" ? " (passed)" : described.timing === "today" ? " (today)" : "";
  return `${described.label}${flag}`;
}

function recordedState(hold: HoldCopyInput, today: string): HoldState {
  return holdState(utcDayKey(hold.expiresOn), today);
}

/**
 * Plain text for the band's holds, including expired holds that still need a decision.
 * Today follows the band's zone, matching the Holds panel. Notes and priority are redacted. Nothing is sent.
 */
export function formatHoldsCopyText(
  holds: readonly HoldCopyInput[] | null | undefined,
  now: Date = new Date(),
  timeZone = "UTC"
): string {
  const today = bandToday(now, timeZone);
  const listed = (Array.isArray(holds) ? holds : []).flatMap((hold) => {
    if (!hold) return [];
    return [{ hold, state: recordedState(hold, today) }];
  });
  const order = { expiring: 0, no_expiry: 1, active: 2, expired: 3 } as const;
  listed.sort((left, right) => order[left.state] - order[right.state]);
  if (!listed.length) return "No active holds.";
  const expired = listed.filter((row) => row.state === "expired").length;
  const lines = [expired && expired === listed.length
    ? `${expired} expired ${expired === 1 ? "hold needs" : "holds need"} a decision.`
    : "Holds"];
  for (const { hold, state } of listed) {
    const title = scrubCopiedField(hold.title) || "Hold";
    const venue = scrubCopiedField(hold.venueName);
    const name = venue ? `${title} at ${venue}` : title;
    const show = dateLabel(hold.date, today);
    const last = dateLabel(hold.expiresOn, today);
    const priority = scrubCopiedField(hold.priority);
    const notes = scrubCopiedField(hold.notes);
    lines.push([
      `• ${name}`,
      STATUS[state],
      show ? `show ${show}` : "show date not set",
      state === "no_expiry" ? null : last ? `last day ${last}` : "last day not set",
      priority ? `priority ${priority}` : null,
      notes ? `notes ${notes}` : null
    ].filter((part): part is string => Boolean(part)).join(" - "));
  }
  return lines.join("\n");
}
