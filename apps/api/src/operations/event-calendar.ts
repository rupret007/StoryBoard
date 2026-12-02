import { instantToDateTimeLocal } from "@storyboard/shared";
import { z } from "zod";

const dayMs = 24 * 60 * 60 * 1000;

export const eventCalendarQuerySchema = z.object({
  from: z.iso.date(),
  to: z.iso.date()
}).refine(({ from, to }) => to >= from, {
  path: ["to"], message: "End date must be on or after the start date"
}).refine(({ from, to }) => Date.parse(to) - Date.parse(from) < 62 * dayMs, {
  path: ["to"], message: "Calendar window must be at most 62 days"
});

export type EventCalendarQuery = z.infer<typeof eventCalendarQuerySchema>;

export function calendarCandidateStarts({ from, to }: EventCalendarQuery) {
  // Offsets are less than a day in either direction. Filter this padded
  // UTC range by each event's own local date after the database read.
  return { gte: new Date(Date.parse(from) - dayMs), lt: new Date(Date.parse(to) + 2 * dayMs) };
}

export function eventLocalDate(start: Date, timezone: string | null): string {
  const local = instantToDateTimeLocal(start, timezone?.trim() || "UTC");
  return local.ok ? local.value.slice(0, 10) : start.toISOString().slice(0, 10);
}
