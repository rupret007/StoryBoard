import { instantToDateTimeLocal, zonedDay } from "@storyboard/shared";
import type { SchedulingConflict } from "./types";

export type RehearsalConflict = SchedulingConflict | {
  source: "event_overlap"; eventId: string; title: string; type: string; startsAt: string;
};
export type RsvpCounts = Record<"available" | "unavailable" | "tentative" | "unknown", number>;
export type Rehearsal = {
  id: string; title: string; startsAt: string; endsAt: string | null; timezone: string | null;
  locationName: string | null; notes: string | null; rsvp: RsvpCounts;
  myMemberId: string | null; myResponse: keyof RsvpCounts | null;
  availableMembers: string[]; conflicts: RehearsalConflict[];
};

export type RehearsalSuggestion = { date: string; startsAt: string; endsAt: string; timezone: string };
export type RehearsalSuggestions = {
  suggestions: RehearsalSuggestion[];
  skipped: { away: number; busy: number };
};

export function suggestionWeekdays(data: FormData) {
  return data.getAll("weekdays").join(",");
}

export function formatRehearsalSuggestion({ startsAt, endsAt, timezone }: RehearsalSuggestion) {
  const date = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric" });
  const time = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" });
  const start = new Date(startsAt);
  return `${date.format(start)} · ${time.format(start)}–${time.format(new Date(endsAt))}`;
}

/** Inclusive query window starting on the zone's calendar day, not the UTC date. */
export function rehearsalQueryRange(now: Date, timeZone: string, spanDays: number) {
  const local = timeZone ? instantToDateTimeLocal(now, timeZone) : { ok: false as const, code: "invalid_timezone" as const, message: "" };
  const from = (local.ok ? local.value.slice(0, 10) : zonedDay(now, timeZone)) || now.toISOString().slice(0, 10);
  const to = new Date(Date.parse(`${from}T00:00:00.000Z`) + spanDays * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

export function rehearsalEndsAt(startsAt: string, hours: number) {
  return new Date(Date.parse(startsAt) + Math.round(hours * 3_600_000)).toISOString();
}

export function rsvpSummary({ available, unavailable, tentative, unknown }: RsvpCounts) {
  return `${available} of ${available + unavailable + tentative + unknown} in`;
}
