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

export function rehearsalEndsAt(startsAt: string, hours: number) {
  return new Date(Date.parse(startsAt) + Math.round(hours * 3_600_000)).toISOString();
}

export function rsvpSummary({ available, unavailable, tentative, unknown }: RsvpCounts) {
  return `${available} of ${available + unavailable + tentative + unknown} in`;
}
