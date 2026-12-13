import {
  OFFER_TRAVEL_CATEGORY, knownIanaTimeZone, showForecast,
  type OfferEvaluationInput, type OfferHistory, type OfferTerms, type ShowForecast, type ShowForecastPastShow
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { dateOnly } from "../operations/member-unavailability";
import { opportunityConflictBatchSize, opportunityDatesConflicts } from "./opportunity-conflicts";

type Db = Prisma.TransactionClient;

export const offerVenueSelect = {
  artistId: true, id: true, city: true, region: true, country: true, capacity: true, driveMinutesFromBase: true
} satisfies Prisma.VenueSelect;
export type OfferVenue = Prisma.VenueGetPayload<{ select: typeof offerVenueSelect }>;

export type OfferContextSource = {
  venue: OfferVenue | null;
  eventId: string | null;
  opportunityId: string | null;
  date: string | null;
  currency: string | null;
};

const expenseSelect = { category: true, currency: true, amountMinor: true } satisfies Prisma.ExpenseSelect;
type Expense = Prisma.ExpenseGetPayload<{ select: typeof expenseSelect }>;
const historyEventSelect = {
  id: true, venueId: true, startsAt: true, venue: { select: offerVenueSelect }, attendance: true,
  settlement: { select: { artistId: true, status: true, currency: true, grossMinor: true, merchAppliedMinor: true } }
} satisfies Prisma.BandEventSelect;
const historyDealSelect = {
  id: true, eventId: true, offerAmountMinor: true, currency: true,
  event: { select: { artistId: true, venue: { select: offerVenueSelect }, status: true } },
  opportunity: { select: { artistId: true, venue: { select: offerVenueSelect } } }
} satisfies Prisma.DealOfferSelect;

/** The band's own past shows for the internal show forecast. Read-only; never feeds a draft. */
const forecastEventSelect = {
  id: true, artistId: true, startsAt: true, timezone: true, venueId: true, attendance: true,
  venue: { select: { artistId: true, capacity: true } },
  settlement: { select: { artistId: true, status: true, currency: true, netMinor: true, doorGrossMinor: true } }
} satisfies Prisma.BandEventSelect;

function localDay(at: Date, zone: string | null) {
  if (zone) {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
    } catch { /* fall back to the UTC day */ }
  }
  return at.toISOString().slice(0, 10);
}

type HistoryEvent = Prisma.BandEventGetPayload<{ select: typeof historyEventSelect }> & { expenses: Expense[] };
type HistoryDeal = Prisma.DealOfferGetPayload<{ select: typeof historyDealSelect }>;

const clean = (value: string | null) => value?.trim().toLowerCase() || null;
const sameCurrency = (actual: string, expected: string | null) => actual.toUpperCase() === expected;
const validMoney = (value: number | null): value is number => value !== null && Number.isSafeInteger(value) && value >= 0;

function comparableRoom(target: OfferVenue, other: OfferVenue, artistId: string) {
  if (other.artistId !== artistId || target.id === other.id) return false;
  if (target.country && other.country && clean(target.country) !== clean(other.country)) return false;
  const region = clean(target.region);
  const city = clean(target.city);
  const nearby = region ? region === clean(other.region) : city && city === clean(other.city);
  return Boolean(nearby && (!target.capacity || !other.capacity ||
    (other.capacity >= target.capacity / 2 && other.capacity <= target.capacity * 2)));
}

function historicalPay(source: OfferContextSource, artistId: string, events: HistoryEvent[], deals: HistoryDeal[]): OfferHistory | null {
  if (!source.venue || !source.currency) return null;
  const venue = source.venue;
  const newestFirst = [...events].sort((a, b) => Number(b.startsAt) - Number(a.startsAt) || a.id.localeCompare(b.id));
  for (const scope of ["venue", "region"] as const) {
    const matches = (room: OfferVenue | null) => room?.artistId === artistId &&
      (scope === "venue" ? room.id === venue.id : comparableRoom(venue, room, artistId));
    const settlements = newestFirst.flatMap((event) => {
      const row = event.settlement;
      return matches(event.venue) && row?.artistId === artistId && row.status === "finalized" &&
        sameCurrency(row.currency, source.currency) && validMoney(row.grossMinor - row.merchAppliedMinor)
        ? [row.grossMinor - row.merchAppliedMinor] : [];
    });
    if (settlements.length) return { scope, source: "settlements", grossMinors: settlements.slice(0, 12) };

    const seenShows = new Set<string>();
    const accepted = deals.flatMap((deal) => {
      const event = deal.event?.artistId === artistId ? deal.event : null;
      const opportunity = deal.opportunity?.artistId === artistId ? deal.opportunity : null;
      if (deal.eventId && (!event || event.status === "cancelled" || seenShows.has(deal.eventId))) return [];
      if (!matches(event?.venue ?? opportunity?.venue ?? null) || !sameCurrency(deal.currency, source.currency) || !validMoney(deal.offerAmountMinor)) return [];
      if (deal.eventId) seenShows.add(deal.eventId);
      return [deal.offerAmountMinor];
    });
    if (accepted.length) return { scope, source: "deals", grossMinors: accepted.slice(0, 12) };
  }
  return null;
}

/**
 * `forecast: false` skips the show forecast and its past-show read. Draft
 * preparation passes it: the forecast is never an input to a draft.
 */
export async function loadOfferContexts(
  db: Db, artistId: string, sources: (OfferContextSource & { terms?: OfferTerms | null })[], now: Date,
  options: { forecast?: boolean } = {}
) {
  if (!sources.length) return [];
  const withForecast = options.forecast !== false;
  const venues = sources.flatMap(({ venue }) => venue ?? []);
  const venueIds = [...new Set(venues.map(({ id }) => id))];
  const eventIds = [...new Set(sources.flatMap(({ eventId }) => eventId ?? []))];
  const markets: Prisma.VenueWhereInput[] = venues.map(({ city, region }) => region?.trim()
    ? { region: { equals: region.trim(), mode: "insensitive" } }
    : { city: { equals: city.trim(), mode: "insensitive" } });
  const venueFilter: Prisma.VenueWhereInput = { artistId, OR: markets };
  const dateChecks = sources.map((source) => source.date ? {
    date: source.date, city: source.venue?.city ?? null,
    ...(source.opportunityId ? { excludeOpportunityId: source.opportunityId } : {}),
    ...(source.eventId ? { excludeEventId: source.eventId } : {})
  } : null);
  const dated = dateChecks.flatMap((row) => row ?? []);
  const conflicts: NonNullable<OfferEvaluationInput["conflicts"]>[] = [];
  // The scheduling service also checks shared band members, active holds and recurring time off.
  for (let i = 0; i < dated.length; i += opportunityConflictBatchSize) {
    conflicts.push(...await opportunityDatesConflicts(db, artistId, dated.slice(i, i + opportunityConflictBatchSize), now));
  }
  const pastWhere = {
    artistId, type: "gig", status: { in: ["confirmed", "completed"] }, startsAt: { lt: now, not: null }
  } satisfies Prisma.BandEventWhereInput;
  const eventSelect = { ...historyEventSelect, expenses: { where: { artistId }, select: expenseSelect } };
  const [rules, profile, members, pastHere, pastNearby, pastDeals, bookedExpenses, forecastEvents, settings] = await Promise.all([
    db.bandBookingRules.findUnique({
      where: { artistId }, select: { approvedAt: true, feeFloorMinor: true, currency: true, maxDriveMinutes: true, preferredNights: true, merchCutPercent: true }
    }),
    db.artistBookingProfile.findUnique({ where: { artistId }, select: { typicalDraw: true, preferredShowDays: true } }),
    db.bandMember.findMany({
      where: { artistId, active: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { name: true, defaultSplitBasisPoints: true }
    }),
    venueIds.length ? db.bandEvent.findMany({
      where: { ...pastWhere, venueId: { in: venueIds } }, orderBy: [{ startsAt: "desc" }, { id: "asc" }], take: 250, select: eventSelect
    }) : [],
    markets.length ? db.bandEvent.findMany({
      where: { ...pastWhere, venue: venueFilter, venueId: { notIn: venueIds }, settlement: { artistId, status: "finalized" } },
      orderBy: [{ startsAt: "desc" }, { id: "asc" }], take: 250, select: eventSelect
    }) : [],
    markets.length ? db.dealOffer.findMany({
      where: { artistId, status: { in: ["accepted", "completed"] }, performanceDate: { lt: now },
        offerAmountMinor: { not: null }, OR: [
          { event: { artistId, venue: venueFilter } }, { opportunity: { artistId, venue: venueFilter } }
        ] },
      orderBy: [{ performanceDate: "desc" }, { id: "asc" }], take: 250, select: historyDealSelect
    }) : [],
    eventIds.length ? db.expense.findMany({
      where: { artistId, eventId: { in: eventIds }, event: { artistId } }, select: { ...expenseSelect, eventId: true }
    }) : [],
    withForecast
      ? db.bandEvent.findMany({ where: pastWhere, orderBy: [{ startsAt: "desc" }, { id: "asc" }], take: 250, select: forecastEventSelect })
      : [],
    withForecast ? db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } }) : null
  ]);
  const bandZone = knownIanaTimeZone(settings?.timezone);
  const forecastHistory: ShowForecastPastShow[] = forecastEvents.flatMap((event) => event.startsAt ? [{
    id: event.id, artistId: event.artistId, date: localDay(event.startsAt, knownIanaTimeZone(event.timezone) ?? bandZone),
    venueId: event.venueId, venueArtistId: event.venue?.artistId ?? null, capacity: event.venue?.capacity ?? null,
    attendance: event.attendance, settlement: event.settlement
  }] : []);

  let dateIndex = 0;
  return sources.map((source, index) => {
    const onDate = dateChecks[index] ? conflicts[dateIndex++] : [];
    const eventsHere = pastHere.filter((event) => event.venueId === source.venue?.id && event.id !== source.eventId);
    const expenses = (rows: Expense[], travel: boolean) => rows.filter((row) => sameCurrency(row.currency, source.currency) &&
      validMoney(row.amountMinor) && OFFER_TRAVEL_CATEGORY.test(row.category) === travel);
    const sum = (rows: Expense[]) => rows.reduce((total, row) => total + row.amountMinor, 0);
    const current = bookedExpenses.filter((row) => row.eventId === source.eventId);
    const travel = current.length ? expenses(current, true) : [];
    const currentOther = current.length ? expenses(current, false) : [];
    const lastTravel = eventsHere.find((event) => expenses(event.expenses, true).length);
    const lastOther = eventsHere.find((event) => expenses(event.expenses, false).length);
    const pastAttendance = eventsHere.flatMap((event) => validMoney(event.attendance) ? [event.attendance] : []).slice(0, 6);
    const pastTravelMinor = lastTravel ? sum(expenses(lastTravel.expenses, true)) : null;
    const expensesMinor = currentOther.length ? sum(currentOther) : lastOther ? sum(expenses(lastOther.expenses, false)) : null;
    const notes = lastOther?.startsAt && !currentOther.length
      ? [`Other expenses use what the band recorded here on ${dateOnly(lastOther.startsAt)}.`] : [];
    const context: Omit<OfferEvaluationInput, "terms"> = {
      floor: rules && rules.feeFloorMinor !== null
        ? { amountMinor: rules.feeFloorMinor, currency: rules.currency, approved: Boolean(rules.approvedAt) } : null,
      capacity: source.venue?.capacity ?? null,
      typicalDraw: profile?.typicalDraw ?? null,
      pastAttendance,
      driveMinutes: source.venue?.driveMinutesFromBase ?? null,
      maxDriveMinutes: rules?.maxDriveMinutes ?? null,
      preferredNights: rules?.preferredNights.length ? rules.preferredNights : profile?.preferredShowDays ?? [],
      recordedTravelMinor: travel.length ? sum(travel) : null,
      pastTravelMinor,
      pastTravelOn: lastTravel?.startsAt && !travel.length ? dateOnly(lastTravel.startsAt) : null,
      expensesMinor,
      members: members.map((member) => ({ name: member.name, basisPoints: member.defaultSplitBasisPoints })),
      date: source.date,
      history: historicalPay(source, artistId, [...eventsHere, ...pastNearby, ...pastHere.filter((event) => event.venueId !== source.venue?.id)], pastDeals),
      merchCutPercent: rules?.merchCutPercent ?? null,
      conflicts: onDate ?? []
    };
    const forecast: ShowForecast | null = withForecast ? showForecast({
      artistId, date: source.date, venueId: source.venue?.id ?? null, capacity: source.venue?.capacity ?? null,
      currency: source.currency, ticketPriceMinor: source.terms?.door?.ticketPriceMinor ?? null, excludeShowId: source.eventId
    }, forecastHistory) : null;
    return { context, notes, forecast };
  });
}
