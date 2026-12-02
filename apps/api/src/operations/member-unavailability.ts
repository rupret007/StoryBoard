import { instantToDateTimeLocal } from "@storyboard/shared";
import { z } from "zod";

export const calendarDate = z.iso.date().refine((value) => !value.startsWith("0000"), "Use a year between 0001 and 9999");
const dayMs = 86_400_000;

export const timeOffCreate = z.object({
  bandMemberId: z.string().min(1),
  startsOn: calendarDate,
  endsOn: calendarDate,
  note: z.string().max(200).trim().optional()
}).refine(({ startsOn, endsOn }) => {
  const span = Date.parse(endsOn) - Date.parse(startsOn);
  return span >= 0 && span < 366 * dayMs;
}, "Choose an inclusive range of 1 to 366 days");

export const timeOffQuery = z.object({
  from: calendarDate.optional(),
  to: calendarDate.optional()
}).refine(({ from, to }) => !from || !to || from <= to, "From must be on or before To");

export type TimeOffCreate = z.infer<typeof timeOffCreate>;
export type TimeOffQuery = z.infer<typeof timeOffQuery>;

export const dateOnly = (date: Date) => date.toISOString().slice(0, 10);
export const timeOffInclude = { bandMember: { select: { name: true } } } as const;

type EventTime = { startsAt?: Date | null; timezone?: string | null };
type Response = { response: string; bandMember: { id: string; artistId: string; name: string } };
export type EventConflictInput = EventTime & { throughDay?: string | null; participants?: Response[] };

export function eventLocalDate(event: EventTime) {
  if (!event.startsAt) return null;
  const zone = event.timezone?.trim();
  if (!zone) return dateOnly(event.startsAt);
  const local = instantToDateTimeLocal(event.startsAt, zone);
  return local.ok ? local.value.slice(0, 10) : dateOnly(event.startsAt);
}

type Block = { bandMemberId: string; bandMember: { name: string } } & (
  { startsOn: Date; endsOn: Date; recurring?: never } |
  { startsOn: string; endsOn: string; source: "time_off"; recurring: true; summary: string }
);
type Conflict = {
  bandMemberId: string;
  memberName: string;
  startsOn: string | null;
  endsOn: string | null;
} & ({ source: "blocked_date" | "event_response" } | { source: "time_off"; recurring: true; summary: string });

export function schedulingConflicts(artistId: string, day: string | null, blocks: Block[], participants: Response[] = [], throughDay = day) {
  const conflicts: Conflict[] = [];
  const seenRanges = new Set<string>();
  const seenMembers = new Set<string>();
  for (const block of blocks) {
    const { bandMemberId } = block;
    const startsOn = block.recurring ? block.startsOn : dateOnly(block.startsOn);
    const endsOn = block.recurring ? block.endsOn : dateOnly(block.endsOn);
    if (!day || (throughDay ?? day) < startsOn || day > endsOn) continue;
    const key = JSON.stringify([bandMemberId, startsOn, endsOn]);
    if (seenRanges.has(key)) continue;
    seenRanges.add(key);
    seenMembers.add(bandMemberId);
    conflicts.push({ bandMemberId, memberName: block.bandMember.name, startsOn, endsOn,
      ...(block.recurring ? { source: block.source, recurring: true, summary: block.summary } : { source: "blocked_date" })
    });
  }
  for (const { bandMember, response } of participants) {
    if (bandMember.artistId !== artistId || response !== "unavailable" || seenMembers.has(bandMember.id)) continue;
    seenMembers.add(bandMember.id);
    conflicts.push({ bandMemberId: bandMember.id, memberName: bandMember.name, startsOn: day, endsOn: day, source: "event_response" });
  }
  return conflicts;
}
