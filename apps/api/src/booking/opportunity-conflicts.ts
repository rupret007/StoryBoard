import { isValidIanaTimeZone } from "@storyboard/shared";
import type { PrismaClient } from "../generated/prisma/client";
import { dateOnly, eventLocalDate, schedulingConflicts, timeOffInclude } from "../operations/member-unavailability";
import { expandRules, ruleDates } from "../operations/time-off-rules";
import { sharedMemberBusy } from "./shared-member-busy";

type ConflictDB = Pick<PrismaClient, "bandEvent" | "bookingOpportunity" | "managerSettings" |
  "memberUnavailability" | "memberUnavailabilityRule"> & Partial<Pick<PrismaClient, "artistMembership" | "bandMember">>;
type Conflict = { kind: "show" | "hold" | "offer" | "time_off"; label: string; href: string };
type ConflictDate = { date: string; excludeOpportunityId?: string; excludeEventId?: string };

const dayMs = 86_400_000;
export const opportunityConflictBatchSize = 50;

export async function opportunityDateConflicts(db: ConflictDB, artistId: string, input: ConflictDate) {
  const [conflicts] = await opportunityDatesConflicts(db, artistId, [input]);
  return conflicts!;
}

export async function opportunityDatesConflicts(db: ConflictDB, artistId: string, inputs: ConflictDate[]) {
  const dates = [...new Set(inputs.map(({ date }) => date))];
  if (!dates.length) return [];
  // Query only windows around requested days, even when target dates are years apart.
  // An event's recorded timezone can put its local date on either side of its UTC date.
  const windows = dates.map((date) => {
    const start = new Date(date);
    return { start, next: new Date(+start + dayMs), before: new Date(+start - dayMs), after: new Date(+start + 2 * dayMs) };
  });
  const activeMember = { artistId, active: true };
  const [shows, opportunities, blocks, ruleRows, settings] = await Promise.all([
    db.bandEvent.findMany({
      where: { artistId, type: "gig", status: { not: "cancelled" }, OR: windows.map(({ before, after }) => ({
        startsAt: { gte: before, lt: after }
      })) },
      select: { id: true, title: true, startsAt: true, timezone: true, opportunityId: true },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }]
    }),
    db.bookingOpportunity.findMany({
      where: { artistId, stage: { in: ["hold", "offer", "confirmed"] }, OR: windows.map(({ start, next }) => ({
        targetDate: { gte: start, lt: next }
      })) },
      select: { id: true, title: true, stage: true, targetDate: true },
      orderBy: [{ targetDate: "asc" }, { id: "asc" }]
    }),
    db.memberUnavailability.findMany({
      where: { artistId, bandMember: activeMember, OR: windows.map(({ start }) => ({
        startsOn: { lte: start }, endsOn: { gte: start }
      })) },
      select: { bandMemberId: true, startsOn: true, endsOn: true, ...timeOffInclude },
      orderBy: { id: "asc" }
    }),
    db.memberUnavailabilityRule.findMany({
      where: { artistId, bandMember: activeMember, OR: windows.map(({ start }) => ({
        startsOn: { lte: start },
        AND: [
          { OR: [{ untilOn: null }, { untilOn: { gte: start } }] },
          { OR: [{ frequency: "weekly", weekday: start.getUTCDay() }, { frequency: "monthly", dayOfMonth: start.getUTCDate() }] }
        ]
      })) },
      select: { id: true, bandMemberId: true, startsOn: true, untilOn: true, frequency: true, weekday: true, dayOfMonth: true, ...timeOffInclude },
      orderBy: { id: "asc" }
    }),
    db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } })
  ]);
  const configuredZone = settings?.timezone?.trim();
  const bandZone = configuredZone && isValidIanaTimeZone(configuredZone) ? configuredZone : "America/Chicago";
  const datedShows = shows.map((show) => {
    const zone = show.timezone?.trim();
    return { ...show, date: eventLocalDate({ ...show, timezone: zone && isValidIanaTimeZone(zone) ? zone : bandZone }) };
  });
  const rules = ruleRows.map((rule) => ruleDates({ ...rule, note: null }));
  const byDate = new Map(dates.map((date) => {
    const away = new Map(schedulingConflicts(artistId, date, [...blocks, ...expandRules(rules, date, date)])
      .map(({ bandMemberId, memberName }) => [bandMemberId, memberName]));
    return [date, {
      shows: datedShows.filter((show) => show.date === date),
      opportunities: opportunities.filter((row) => row.targetDate && dateOnly(row.targetDate) === date),
      away: [...away.values()]
    }] as const;
  }));
  // People who play in both bands: the other band's shows, holds and time off count too.
  const otherBands = await sharedMemberBusy(db, artistId, dates);
  return inputs.map(({ date, excludeOpportunityId, excludeEventId }): Conflict[] => {
    const matches = byDate.get(date)!;
    return [
      ...otherBands.filter((busy) => busy.date === date).map(({ kind, label }) => ({ kind, label, href: kind === "time_off" ? "/calendar" : "/booking" })),
      ...matches.shows.filter((show) => show.id !== excludeEventId && (!excludeOpportunityId || show.opportunityId !== excludeOpportunityId))
        .map((show) => ({ kind: "show" as const, label: show.title, href: `/operations/events/${show.id}` })),
      ...matches.opportunities.filter(({ id }) => id !== excludeOpportunityId).map(({ stage, title }) => ({
        kind: stage === "hold" ? "hold" as const : "offer" as const,
        label: `${title} (${stage})`, href: "/booking"
      })),
      ...matches.away.map((name) => ({ kind: "time_off" as const, label: `${name} away`, href: "/calendar" }))
    ];
  });
}
