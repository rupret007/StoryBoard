import {
  OPEN_DEAL_STATUSES, WEEKEND_BOARD_MAX_WEEKS, WEEKEND_NIGHTS, bandCalendarDay, bandDay, bandTimeZone, dateSlateNights, dateSlatePair
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { dateOnly, timeOffInclude } from "../operations/member-unavailability";
import { expandRules, ruleDates } from "../operations/time-off-rules";
import { scoreRecordedVenueFit, venueFitFields, venueFitProfileSelect } from "../venues/venue-fit-data";
import { dateSlateHoldTarget, dateSlateInputFromRows, type DateSlateRows } from "./date-slate-hold";
import { gigNights } from "./gig-nights";
import { sharedMemberBusy } from "./shared-member-busy";
import { optedOutVenueIds } from "./venue-opt-out";

type Db = Prisma.TransactionClient;
const DAY_MS = 86_400_000;
export const DATE_SLATE_VENUE_SCAN_LIMIT = 1000;
const HELD_STAGES = ["hold", "offer", "confirmed"] as const;
const place = { select: { name: true, lat: true, lng: true } } as const;

/**
 * Everything the slate ranks, read for one band only. Venues marked do not
 * contact, or reachable through an address on the band's opt-out list, come
 * back as do-not-contact so the slate hides them and staging refuses them.
 */
export async function loadDateSlateRows(db: Db, artistId: string, weeks: number, now: Date) {
  const [settings, rules, profile, optedOut] = await Promise.all([
    db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } }),
    db.bandBookingRules.findUnique({ where: { artistId }, select: { maxDriveMinutes: true, preferredNights: true, regions: true } }),
    db.artistBookingProfile.findUnique({ where: { artistId }, select: venueFitProfileSelect }),
    optedOutVenueIds(db, artistId)
  ]);
  const zone = bandTimeZone(settings?.timezone);
  const today = bandDay(now, zone);
  const weekdays = rules?.preferredNights.length ? [...rules.preferredNights].sort((a, b) => a - b) : [...WEEKEND_NIGHTS];
  const dates = dateSlateNights(today, weeks, weekdays);
  // Today is read too, so the first night can route from tonight's show.
  const first = new Date(`${today}T00:00:00Z`);
  const lastDay = new Date(`${dates.at(-1) ?? today}T00:00:00Z`);
  const activeMember = { artistId, active: true };
  const [gigs, bookings, venues, blocks, timeOffRules, deals] = await Promise.all([
    // UTC padding covers local dates on either side of the window, including a show that ran past midnight.
    db.bandEvent.findMany({
      where: { artistId, type: "gig", status: { not: "cancelled" }, startsAt: { gte: new Date(first.getTime() - DAY_MS), lt: new Date(lastDay.getTime() + 2 * DAY_MS) } },
      select: { artistId: true, title: true, startsAt: true, endsAt: true, timezone: true, venue: place },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }]
    }),
    // Booking targets and deal dates are calendar dates; a day of padding covers ones saved with a clock time.
    db.bookingOpportunity.findMany({
      where: { artistId, stage: { in: [...HELD_STAGES] }, targetDate: { gte: new Date(first.getTime() - DAY_MS), lt: new Date(lastDay.getTime() + 2 * DAY_MS) } },
      select: { artistId: true, title: true, stage: true, targetDate: true, venue: place },
      orderBy: { id: "asc" }
    }),
    db.venue.findMany({
      where: { artistId },
      orderBy: { id: "asc" },
      take: DATE_SLATE_VENUE_SCAN_LIMIT,
      select: {
        ...venueFitFields(artistId, now),
        artistId: true, id: true, name: true, city: true, region: true, lat: true, lng: true, fitScore: true, programmingMonths: true, doNotContact: true,
        opportunities: { where: { artistId, stage: { notIn: ["closed"] } }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 1, select: { stage: true } }
      }
    }),
    db.memberUnavailability.findMany({
      where: { artistId, bandMember: activeMember, startsOn: { lte: lastDay }, endsOn: { gte: first } },
      select: { artistId: true, startsOn: true, endsOn: true, bandMember: { select: { name: true } } }
    }),
    db.memberUnavailabilityRule.findMany({
      where: { artistId, bandMember: activeMember, startsOn: { lte: lastDay }, OR: [{ untilOn: null }, { untilOn: { gte: first } }] },
      include: timeOffInclude
    }),
    // A live offer for a night means the night is not open to pitch.
    db.dealOffer.findMany({
      where: { artistId, status: { in: [...OPEN_DEAL_STATUSES] }, performanceDate: { gte: new Date(first.getTime() - DAY_MS), lt: new Date(lastDay.getTime() + 2 * DAY_MS) } },
      select: { artistId: true, title: true, performanceDate: true },
      orderBy: [{ performanceDate: "asc" }, { id: "asc" }]
    })
  ]);

  const nights = new Set(dates);
  const away: DateSlateRows["away"][number][] = [];
  for (const block of blocks) {
    for (const date of nights) {
      const day = new Date(`${date}T00:00:00Z`);
      if (block.startsOn <= day && block.endsOn >= day) away.push({ artistId: block.artistId, date, name: block.bandMember.name });
    }
  }
  // The window is at most 12 weeks, inside expandRules' 400-day limit.
  for (const block of expandRules(timeOffRules.map(ruleDates), today, dateOnly(lastDay))) {
    if (nights.has(block.startsOn)) away.push({ artistId, date: block.startsOn, name: block.bandMember.name });
  }
  // A shared member's night with another band blocks the night; only the date comes back.
  const otherBandDates = [...new Set((await sharedMemberBusy(db, artistId, dates, now)).map((busy) => busy.date))];

  const rows: DateSlateRows = {
    today, dates,
    rules: rules ? { maxDriveMinutes: rules.maxDriveMinutes, regions: rules.regions } : null,
    venues: venues.map((venue) => {
      const computed = venue.fitScore === null ? scoreRecordedVenueFit(venue, profile, rules?.maxDriveMinutes ?? null, null).score : null;
      return {
        artistId: venue.artistId, id: venue.id, name: venue.name, city: venue.city, region: venue.region, lat: venue.lat, lng: venue.lng,
        fitScore: venue.fitScore ?? computed, fitSource: venue.fitScore !== null ? "rating" as const : computed !== null ? "computed" as const : null,
        programmingMonths: venue.programmingMonths, driveMinutesFromBase: venue.driveMinutesFromBase,
        doNotContact: venue.doNotContact || optedOut.has(venue.id), activeStage: venue.opportunities[0]?.stage ?? null
      };
    }),
    shows: [
      ...gigs.flatMap((gig) => {
        const covered = gigNights(gig, zone);
        return covered.length ? [{ artistId: gig.artistId, date: covered[0]!, nights: covered, state: "booked" as const, title: gig.title, venue: gig.venue }] : [];
      }),
      ...bookings.flatMap((row) => {
        const date = bandCalendarDay(row.targetDate, zone);
        const state = row.stage === "confirmed" ? "booked" as const : row.stage === "offer" ? "offer" as const : "held" as const;
        return date ? [{ artistId: row.artistId, date, state, title: row.title, venue: row.venue }] : [];
      }),
      // No venue, so an offer never anchors trip routing; it only takes the night.
      ...deals.flatMap((deal) => {
        const date = bandCalendarDay(deal.performanceDate, zone);
        return date ? [{ artistId: deal.artistId, date, state: "offer" as const, title: deal.title, venue: null }] : [];
      })
    ],
    away,
    otherBandDates
  };
  return { rows, zone, weekdays, truncated: venues.length === DATE_SLATE_VENUE_SCAN_LIMIT };
}

/**
 * Why a venue and night can no longer take a hold request, or null when it
 * still ranks on this band's slate with today's facts. Staging and approving
 * both ask this, so neither trusts what was true when the button was drawn.
 */
export async function dateSlatePairProblem(db: Db, artistId: string, venueId: string, date: string, now: Date) {
  const { rows } = await loadDateSlateRows(db, artistId, WEEKEND_BOARD_MAX_WEEKS, now);
  if (date <= rows.today) return { problem: "That night has passed", entry: null };
  const pair = dateSlatePair(dateSlateInputFromRows(artistId, rows), venueId, date);
  return pair.status === "ranked" ? { problem: null, entry: pair.entry } : { problem: pair.reason, entry: null };
}

/** Approve-time check for a saved hold request. An unreadable payload is a problem too. */
export async function dateSlateHoldProblem(db: Db, artistId: string, payload: unknown, now: Date) {
  const target = dateSlateHoldTarget(payload);
  if (!target) return "This hold request is missing its venue or night";
  return (await dateSlatePairProblem(db, artistId, target.venueId, target.date, now)).problem;
}
