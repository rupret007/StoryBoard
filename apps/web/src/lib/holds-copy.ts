import { describeTaskDueDate, holdState, scrubCopiedField, type HoldState } from "@storyboard/shared";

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
  expired: "Ran out"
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

function dateLabel(value: string | Date | null | undefined, now: Date): string | null {
  const instant = parseInstant(value);
  if (!instant) return null;
  const described = describeTaskDueDate(instant, now);
  if (!described) return null;
  const flag = described.timing === "past" ? " (passed)" : described.timing === "today" ? " (today)" : "";
  return `${described.label}${flag}`;
}

function recordedState(hold: HoldCopyInput, now: Date): HoldState {
  return holdState(utcDayKey(hold.expiresOn), utcDayKey(now) ?? "1970-01-01");
}

/**
 * Plain text for the band's active and upcoming holds.
 * Expired holds are omitted. Notes and priority are redacted. Nothing is sent.
 */
export function formatHoldsCopyText(holds: readonly HoldCopyInput[] | null | undefined, now: Date = new Date()): string {
  const active = (Array.isArray(holds) ? holds : []).flatMap((hold) => {
    if (!hold) return [];
    const state = recordedState(hold, now);
    if (state === "expired") return [];
    return [{ hold, state }];
  });
  if (!active.length) return "No active holds.";
  const lines = ["Holds"];
  for (const { hold, state } of active) {
    const title = scrubCopiedField(hold.title) || "Hold";
    const venue = scrubCopiedField(hold.venueName);
    const name = venue ? `${title} at ${venue}` : title;
    const show = dateLabel(hold.date, now);
    const last = dateLabel(hold.expiresOn, now);
    const priority = scrubCopiedField(hold.priority);
    const notes = scrubCopiedField(hold.notes);
    lines.push([
      `• ${name}`,
      STATUS[state],
      show ? `show ${show}` : "show date not set",
      state === "no_expiry" ? "no last day" : last ? `last day ${last}` : "last day not set",
      priority ? `priority ${priority}` : null,
      notes ? `notes ${notes}` : null
    ].filter((part): part is string => Boolean(part)).join(" — "));
  }
  return lines.join("\n");
}
