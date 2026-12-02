import { eventCreateSchema, isValidIanaTimeZone } from "@storyboard/shared";
import { z } from "zod";

const dayMs = 86_400_000;
export const rehearsalQuery = z.object({ from: z.iso.date(), to: z.iso.date() })
  .refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) < 92 * dayMs, {
    path: ["to"], message: "Choose an inclusive window of 1 to 92 days"
  });

const slot = z.object({
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).optional(),
  timezone: z.string().trim().min(1).max(80).refine((zone) => !/^[+-]/.test(zone) && isValidIanaTimeZone(zone), "Use a valid IANA timezone")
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
export type RehearsalSlot = z.infer<typeof rehearsalPreview>;
export type RehearsalCreate = z.infer<typeof rehearsalCreate>;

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
