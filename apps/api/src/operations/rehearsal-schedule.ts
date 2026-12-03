import { dateTimeLocalToIso, eventCreateSchema, isValidIanaTimeZone } from "@storyboard/shared";
import { z } from "zod";
import { calendarDate, dateOnly } from "./member-unavailability";

const dayMs = 86_400_000;
export const rehearsalQuery = z.object({ from: z.iso.date(), to: z.iso.date() })
  .refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < 92 * dayMs, {
    path: ["to"], message: "Choose an inclusive window of 1 to 92 days"
  });

const timezoneSchema = z.string().trim().min(1).max(80)
  .refine((zone) => !/^[+-]/.test(zone) && isValidIanaTimeZone(zone), "Use a valid IANA timezone");

export const rehearsalSuggestionQuery = z.object({
  from: calendarDate,
  to: calendarDate,
  startTime: z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/, "Use a 24-hour time (HH:MM)"),
  durationMinutes: z.coerce.number().int().min(30).max(480).default(120),
  timezone: timezoneSchema,
  weekdays: z.string().regex(/^[0-6](?:,[0-6])*$/).transform((value) => value.split(",").map(Number)).optional()
}).refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < 31 * dayMs, {
  path: ["to"], message: "Choose an inclusive window of 1 to 31 days"
});

const slot = z.object({
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).optional(),
  timezone: timezoneSchema
});
const validEnd = ({ startsAt, endsAt }: z.infer<typeof slot>) => !endsAt || Date.parse(endsAt) > Date.parse(startsAt);
const endError = { path: ["endsAt"], message: "Event end must be after its start" };
export const rehearsalPreview = slot.strict().refine(validEnd, endError);
export const rehearsalCreate = slot.extend({
  title: eventCreateSchema.shape.title.default("Rehearsal"),
  locationName: z.string().trim().max(240).optional(),
  notes: z.string().trim().max(3000).optional()
}).strict().refine(validEnd, endError);

export type RehearsalQuery = z.infer<typeof rehearsalQuery>;
export type RehearsalSuggestionQuery = z.infer<typeof rehearsalSuggestionQuery>;
export type RehearsalSlot = z.infer<typeof rehearsalPreview>;
export type RehearsalCreate = z.infer<typeof rehearsalCreate>;

export function rehearsalCandidates({ from, to, startTime, durationMinutes, timezone, weekdays }: RehearsalSuggestionQuery) {
  const candidates = [];
  for (let day = Date.parse(from); day <= Date.parse(to); day += dayMs) {
    const calendarDay = new Date(day);
    if (weekdays && !weekdays.includes(calendarDay.getUTCDay())) continue;
    const date = dateOnly(calendarDay);
    const start = dateTimeLocalToIso(`${date}T${startTime}`, timezone);
    // Match the create form's handling of nonexistent and ambiguous local times.
    if (!start.ok) continue;
    const startsAt = new Date(start.value);
    const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);
    candidates.push({ date, startsAt, endsAt, timezone });
  }
  return candidates;
}

export function openRehearsalSlots(candidates: ReturnType<typeof rehearsalCandidates>, conflicts: { source: string }[][]) {
  const skipped = { away: 0, busy: 0 };
  const suggestions = candidates.filter((_, index) => {
    const dayConflicts = conflicts[index] ?? [];
    const away = dayConflicts.some(({ source }) => source === "blocked_date" || source === "time_off");
    const busy = dayConflicts.some(({ source }) => source === "event_overlap");
    if (away) skipped.away++;
    if (busy) skipped.busy++;
    return !away && !busy;
  }).slice(0, 10).map(({ startsAt, endsAt, ...candidate }) => ({
    ...candidate, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString()
  }));
  return { suggestions, skipped };
}

// Overlaps use half-open intervals. An event without an end occupies two hours.
export const defaultEventDurationMs = 2 * 60 * 60 * 1000;
export const effectiveEnd = (start: Date, end?: Date | null) => end?.getTime() ?? start.getTime() + defaultEventDurationMs;

export function overlaps(aStart: Date, aEnd: Date | null | undefined, bStart: Date, bEnd: Date | null | undefined) {
  const a = aStart.getTime(), b = bStart.getTime();
  const endA = effectiveEnd(aStart, aEnd), endB = effectiveEnd(bStart, bEnd);
  return Math.max(a, b) < Math.min(endA, endB);
}

type TimedEvent = { id?: string; startsAt: Date | null; endsAt?: Date | null };
type BandEventSlot = TimedEvent & { id: string; artistId: string; title: string; type: string; status: string };

export function eventOverlapConflicts(artistId: string, slot: TimedEvent, events: BandEventSlot[]) {
  return events.flatMap(({ id, artistId: band, title, type, status, startsAt, endsAt }) =>
    band === artistId && id !== slot.id && status !== "cancelled" && slot.startsAt && startsAt &&
      overlaps(slot.startsAt, slot.endsAt, startsAt, endsAt)
      ? [{ source: "event_overlap" as const, eventId: id, title, type, startsAt }]
      : []);
}
