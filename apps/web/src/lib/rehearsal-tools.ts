import { formatRecordedShowTime } from "@storyboard/shared";
import { buildShowCalendarIcs, buildVenueDirectionsUrl, showCalendarFilename, type ShowCalendarEvent } from "@/lib/show-calendar-ics";
import { rsvpSummary, type RsvpCounts } from "@/lib/rehearsals";

/** Two hours when a rehearsal has no end, or an end before its start. */
export const REHEARSAL_DEFAULT_DURATION_MS = 2 * 60 * 60 * 1000;
const FALLBACK_ZONE = "America/Chicago";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const TOKEN = /\b(?:sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+\S{8,})/i;
const PHONE = /(?:\+?\d{1,3}[\s.-])?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{10,}\b/;
const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);

/** Fields already on the rehearsal card. Notes, members, and contact details stay off the clipboard and the calendar file. */
export type RehearsalCopyInput = {
  id?: string | null;
  title?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  timezone?: string | null;
  locationName?: string | null;
  rsvp?: RsvpCounts | null;
};

function isControl(code: number) {
  return code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

function leaks(value: string) {
  return EMAIL.test(value) || TOKEN.test(value) || PHONE.test(value) || /mailto:|sms:/i.test(value);
}

/** C0/C1/CR/LF become spaces. Bidi marks are dropped. A field that still carries an email, phone, or token is omitted. */
export function cleanRehearsalField(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value) return null;
  // Soft hyphens, zero-width marks, and bidi overrides are deleted, not turned into spaces, before the leak check.
  const source = value.replace(/[\u00AD\u200B-\u200D\uFEFF\u2060\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "");
  let cleaned = "";
  let packed = "";
  for (const char of source) {
    const code = char.codePointAt(0) ?? 0;
    if (BIDI.has(code)) continue;
    if (isControl(code)) {
      cleaned += " ";
      continue;
    }
    cleaned += char;
    packed += char;
  }
  const text = cleaned.replace(/\s+/g, " ").trim();
  if (!text || leaks(text) || leaks(packed)) return null;
  return text;
}

/** Recorded zone, or Central when the stored zone is missing or not a real IANA name. */
export function rehearsalDisplayZone(timezone: string | null | undefined): string {
  const zone = timezone?.trim() ?? "";
  if (!zone) return FALLBACK_ZONE;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return FALLBACK_ZONE;
  }
}

function rehearsalWhen(startsAt: string | null | undefined, timezone: string | null | undefined): string | null {
  if (typeof startsAt !== "string" || !startsAt.trim()) return null;
  const formatted = formatRecordedShowTime(startsAt, rehearsalDisplayZone(timezone)).replaceAll("\u202f", " ").replaceAll("\u00a0", " ");
  return cleanRehearsalField(formatted);
}

function rsvpLine(rsvp: RsvpCounts | null | undefined): string | null {
  if (!rsvp) return null;
  const keys = ["available", "unavailable", "tentative", "unknown"] as const;
  if (keys.some((key) => typeof rsvp[key] !== "number" || !Number.isFinite(rsvp[key]))) return null;
  return rsvpSummary(rsvp);
}

/**
 * Plain text for the device clipboard. Title, recorded time, location, and RSVP count only.
 * Nothing is sent.
 */
export function formatRehearsalCopyText(row: RehearsalCopyInput | null | undefined): string {
  const lines = [cleanRehearsalField(row?.title) ?? "Rehearsal"];
  const when = rehearsalWhen(row?.startsAt, row?.timezone);
  if (when) lines.push(when);
  const location = cleanRehearsalField(row?.locationName);
  if (location) lines.push(location);
  const rsvp = rsvpLine(row?.rsvp);
  if (rsvp) lines.push(rsvp);
  return lines.join("\n");
}

/**
 * Still on the upcoming list through `endsAt` when that end is at or after the start.
 * Otherwise the rehearsal occupies two hours from `startsAt`.
 */
export function rehearsalStillListed(
  row: { startsAt?: string | null; endsAt?: string | null } | null | undefined,
  nowMs: number
): boolean {
  if (!row?.startsAt || !Number.isFinite(nowMs)) return false;
  const start = Date.parse(row.startsAt);
  if (!Number.isFinite(start)) return false;
  const end = typeof row.endsAt === "string" ? Date.parse(row.endsAt) : Number.NaN;
  const until = Number.isFinite(end) && end >= start ? end : start + REHEARSAL_DEFAULT_DURATION_MS;
  return until >= nowMs;
}

/** Maps link for a recorded rehearsal location. Hidden when that field is empty or not safe to copy. */
export function rehearsalDirectionsUrl(locationName: string | null | undefined): string | null {
  const location = cleanRehearsalField(locationName);
  if (!location) return null;
  return buildVenueDirectionsUrl({ venueName: location });
}

function rehearsalCalendarEvent(row: RehearsalCopyInput): ShowCalendarEvent {
  return {
    id: row.id ?? "",
    title: cleanRehearsalField(row.title) ?? "Rehearsal",
    startsAt: row.startsAt ?? null,
    endsAt: row.endsAt ?? null,
    timezone: rehearsalDisplayZone(row.timezone),
    venueName: cleanRehearsalField(row.locationName)
  };
}

/**
 * True when `buildRehearsalCalendarIcs` can use this start.
 * Whitespace-padded and invalid timestamps are rejected the same way `Date.parse` rejects them. Does not build the file.
 */
export function canBuildRehearsalCalendarIcs(row: { startsAt?: string | null } | null | undefined): boolean {
  if (!row || typeof row.startsAt !== "string" || !row.startsAt.trim()) return false;
  return Number.isFinite(Date.parse(row.startsAt));
}

/** RFC 5545 file for one rehearsal. `null` when the start is missing or invalid. Nothing is sent. */
export function buildRehearsalCalendarIcs(row: RehearsalCopyInput | null | undefined, now: Date = new Date()): string | null {
  if (!row) return null;
  return buildShowCalendarIcs(rehearsalCalendarEvent(row), now);
}

export function rehearsalCalendarFilename(row: RehearsalCopyInput): string {
  return showCalendarFilename(rehearsalCalendarEvent(row));
}
