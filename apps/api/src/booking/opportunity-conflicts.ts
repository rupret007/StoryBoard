import { ConflictException } from "@nestjs/common";
import { HOLD_CONFLICT_PREFIX, blockingHoldConflicts, bookingStageLabel, isValidIanaTimeZone, travelBufferProblems, type TravelBooking } from "@storyboard/shared";
import type { PrismaClient } from "../generated/prisma/client";
import { dateOnly, eventLocalDate, schedulingConflicts, timeOffInclude } from "../operations/member-unavailability";
import { expandRules, ruleDates } from "../operations/time-off-rules";
import { activeHoldWhere } from "./active-hold-where";
import { sharedMemberBusy, sharedMemberTravelBusy } from "./shared-member-busy";

type ConflictDB = Pick<PrismaClient, "bandEvent" | "bookingOpportunity" | "managerSettings" |
  "memberUnavailability" | "memberUnavailabilityRule"> & Partial<Pick<PrismaClient, "artistMembership" | "bandMember" | "artistBookingProfile">>;
type Conflict = { kind: "show" | "hold" | "offer" | "time_off" | "travel"; label: string; href: string; booking?: { id: string; confirmed: boolean } };
/** city: where the new date would be. When left out, the excluded opportunity's venue city is used. */
type ConflictDate = { date: string; excludeOpportunityId?: string; excludeEventId?: string; city?: string | null; repeatTitle?: string; repeatStartsAt?: Date | null };

const dayMs = 86_400_000;
export const opportunityConflictBatchSize = 50;

export async function configuredBookingTimezone(db: Pick<ConflictDB, "managerSettings">, artistId: string) {
  const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
  const zone = settings?.timezone?.trim();
  return zone && isValidIanaTimeZone(zone) ? zone : undefined;
}

export async function opportunityDateConflicts(db: ConflictDB, artistId: string, input: ConflictDate, now = new Date()) {
  const [conflicts] = await opportunityDatesConflicts(db, artistId, [input], now);
  return conflicts!;
}

/** Run the same date check used by hold review before committing a hold or confirmation. */
export async function assertShowDateReviewed(
  db: ConflictDB, artistId: string, input: ConflictDate, acknowledgeConflicts?: boolean
) {
  const conflicts = blockingHoldConflicts(await opportunityDateConflicts(db, artistId, input));
  if (conflicts.length && !acknowledgeConflicts) {
    throw new ConflictException(`${HOLD_CONFLICT_PREFIX} ${conflicts.map(({ label }) => label).join(" · ")}. Check with the band before continuing.`);
  }
  return conflicts.map(({ kind }) => kind);
}

export async function opportunityDatesConflicts(db: ConflictDB, artistId: string, inputs: ConflictDate[], now = new Date(), options?: { includeBookingSource: true }) {
  const dates = [...new Set(inputs.map(({ date }) => date))];
  if (!dates.length) return [];
  // Query only windows around requested days, even when target dates are years apart.
  // An event's recorded timezone can put its local date on either side of its UTC date.
  const windows = dates.map((date) => {
    const start = new Date(date);
    return { start, next: new Date(+start + dayMs), before: new Date(+start - dayMs), after: new Date(+start + 2 * dayMs) };
  });
  const activeMember = { artistId, active: true };
  const bandZone = await configuredBookingTimezone(db, artistId);
  // The holds board names Central when the band has not saved a zone. Conflict checks use that same day, so a hold the board calls expired does not keep blocking the night.
  const activeHold = activeHoldWhere(now, bandZone ?? "America/Chicago");
  const [shows, opportunities, blocks, ruleRows] = await Promise.all([
    db.bandEvent.findMany({
      where: { artistId, type: "gig", status: { not: "cancelled" }, OR: windows.map(({ before, after }) => ({
        startsAt: { gte: before, lt: after }
      })) },
      select: { id: true, title: true, startsAt: true, timezone: true, opportunityId: true },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }]
    }),
    db.bookingOpportunity.findMany({
      where: {
        artistId, AND: [{ OR: [{ stage: { in: ["offer", "confirmed"] } }, activeHold] }],
        OR: windows.map(({ start, next }) => ({ targetDate: { gte: start, lt: next } }))
      },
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
    })
  ]);
  const showZone = (timezone: string | null | undefined) => {
    const eventZone = timezone?.trim();
    if (eventZone && isValidIanaTimeZone(eventZone)) return eventZone;
    return bandZone;
  };
  const datedShows = shows.map((show) => ({ ...show, date: eventLocalDate({ ...show, timezone: showZone(show.timezone) ?? null }) }));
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
  const travel = await travelNeighbors(db, artistId, inputs, bandZone, activeHold);
  // People who play in both bands: the other band's shows, holds and time off count too, as a generic "Busy (other band)".
  const otherBands = await sharedMemberBusy(db, artistId, dates, now);
  // Travel-day flag for sibling bands' adjacent out-of-town shows; the sibling band's city/venue/title never leaves sharedMemberTravelBusy.
  const otherBandsTravel = await sharedMemberTravelBusy(db, artistId, travel.inputsWithCity, travel.homeCity, now);
  return inputs.map(({ date, excludeOpportunityId, excludeEventId, repeatTitle, repeatStartsAt }): Conflict[] => {
    const matches = byDate.get(date)!;
    return [
      ...otherBands.filter((busy) => busy.date === date).map(({ kind, label }) => ({ kind, label, href: "/calendar" })),
      ...otherBandsTravel.filter((busy) => busy.date === date).map(({ kind, label }) => ({ kind, label, href: "/calendar" })),
      ...matches.shows.filter((show) => show.id !== excludeEventId && (!excludeOpportunityId || show.opportunityId !== excludeOpportunityId))
        .map((show) => ({
          kind: "show" as const,
          label: repeatTitle && repeatStartsAt && show.title === repeatTitle && show.startsAt && +show.startsAt === +repeatStartsAt
            ? `${show.title} (a copy of this show)`
            : show.title,
          href: `/operations/events/${show.id}`
        })),
      ...matches.opportunities.filter(({ id }) => id !== excludeOpportunityId).map(({ id, stage, title }) => ({
        ...(options?.includeBookingSource && { booking: { id, confirmed: stage === "confirmed" } }),
        kind: stage === "hold" ? "hold" as const : "offer" as const,
        label: `${title} (${bookingStageLabel(stage)})`, href: "/booking"
      })),
      ...matches.away.map((name) => ({ kind: "time_off" as const, label: `${name} away`, href: "/calendar" })),
      ...travel.conflictsFor(date, excludeOpportunityId, excludeEventId)
    ];
  });
}

type TravelNeighbors = {
  /** Band home city, or null when it isn't configured (travel can't be judged). */
  homeCity: string | null;
  /** The same inputs resolved to a plain `{ date, city }` list for cross-band travel checks. */
  inputsWithCity: readonly { date: string; city: string | null }[];
  /** Own-band travel conflicts for one input, keyed by date and the exclude args. */
  conflictsFor: (date: string, excludeOpportunityId?: string, excludeEventId?: string) => Conflict[];
};

/**
 * Travel-day buffer for this band: an out-of-town date the night before or
 * after a show or hold in a different out-of-town city. Needs the band's home
 * city and both cities; with any of them missing it says nothing. Also
 * resolves each input's city once so the cross-band travel check can reuse it.
 */
async function travelNeighbors(
  db: ConflictDB, artistId: string, inputs: ConflictDate[], bandZone: string | undefined, activeHold: ReturnType<typeof activeHoldWhere>
): Promise<TravelNeighbors> {
  const noOwnBand = { conflictsFor: () => [] as Conflict[] };
  if (!db.artistBookingProfile) return { homeCity: null, inputsWithCity: [], ...noOwnBand };
  const ownVenueCity = { where: { artistId }, select: { city: true } };
  const lookup = inputs.filter((row) => row.city === undefined && row.excludeOpportunityId).map((row) => row.excludeOpportunityId!);
  const [profile, own] = await Promise.all([
    db.artistBookingProfile.findUnique({ where: { artistId }, select: { homeCity: true } }),
    lookup.length
      ? db.bookingOpportunity.findMany({ where: { artistId, id: { in: lookup } }, select: { id: true, venue: ownVenueCity } })
      : Promise.resolve([])
  ]);
  const ownCity = new Map(own.map((row) => [row.id, row.venue?.city ?? null]));
  const cityFor = (row: ConflictDate) => row.city !== undefined ? row.city : (row.excludeOpportunityId ? ownCity.get(row.excludeOpportunityId) ?? null : null);
  const inputsWithCity = inputs.map((row) => ({ date: row.date, city: cityFor(row) }));
  const homeCity = profile?.homeCity?.trim() || null;
  if (!homeCity || !inputs.some((row) => cityFor(row))) return { homeCity, inputsWithCity, ...noOwnBand };
  const windows = [...new Set(inputs.map((row) => row.date))].map((date) => {
    const start = new Date(date);
    return { start, from: new Date(+start - 2 * dayMs), to: new Date(+start + 3 * dayMs) };
  });
  const [shows, holds] = await Promise.all([
    db.bandEvent.findMany({
      where: { artistId, type: "gig", status: { not: "cancelled" }, OR: windows.map(({ from, to }) => ({ startsAt: { gte: from, lt: to } })) },
      select: { id: true, startsAt: true, timezone: true, opportunityId: true, venue: ownVenueCity }
    }),
    db.bookingOpportunity.findMany({
      where: {
        artistId, AND: [{ OR: [{ stage: "confirmed" }, activeHold] }],
        OR: windows.map(({ start }) => ({ targetDate: { gte: new Date(+start - dayMs), lt: new Date(+start + 2 * dayMs) } }))
      },
      select: { id: true, targetDate: true, venue: ownVenueCity }
    })
  ]);
  type Neighbor = TravelBooking & { opportunityId: string | null; eventId: string | null };
  const neighbors: Neighbor[] = [
    ...shows.flatMap((show) => {
      const eventZone = show.timezone?.trim();
      const date = eventLocalDate({ ...show, timezone: (eventZone && isValidIanaTimeZone(eventZone) ? eventZone : bandZone) ?? null });
      return date ? [{ date, city: show.venue?.city ?? null, opportunityId: show.opportunityId, eventId: show.id }] : [];
    }),
    ...holds.filter((row) => row.targetDate).map((row) => ({ date: dateOnly(row.targetDate!), city: row.venue?.city ?? null, opportunityId: row.id, eventId: null }))
  ];
  const conflictsFor = (date: string, excludeOpportunityId?: string, excludeEventId?: string): Conflict[] => {
    const input = inputs.find((row) => row.date === date && row.excludeOpportunityId === excludeOpportunityId && row.excludeEventId === excludeEventId);
    const city = input ? cityFor(input) : null;
    const booked = neighbors.filter((row) => (!excludeOpportunityId || row.opportunityId !== excludeOpportunityId) && (!excludeEventId || row.eventId !== excludeEventId));
    return travelBufferProblems({ date, city }, booked, homeCity).map(({ label }) => ({ kind: "travel" as const, label, href: "/calendar" }));
  };
  return { homeCity, inputsWithCity, conflictsFor };
}
