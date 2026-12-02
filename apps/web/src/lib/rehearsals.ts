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

export function rehearsalEndsAt(startsAt: string, hours: number) {
  return new Date(Date.parse(startsAt) + hours * 3_600_000).toISOString();
}

export function rsvpSummary({ available, unavailable, tentative, unknown }: RsvpCounts) {
  return `${available} of ${available + unavailable + tentative + unknown} in`;
}
