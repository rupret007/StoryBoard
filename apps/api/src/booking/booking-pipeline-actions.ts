import { BOOKING_LOOP_ITEM_LIMIT, programmingLeadDays, programmingMonthNames, programmingWindow, venueCalendarDay, type BookingLoopItem, type BookingLoopPipeline } from "@storyboard/shared";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { dateOnly, eventLocalDate, schedulingConflicts, timeOffInclude } from "../operations/member-unavailability";
import { expandRules, ruleDates } from "../operations/time-off-rules";

import { venueContactHistory, venueTimeZone } from "../venues/venue-contact-history";

const dayMs = 86_400_000;
const dealsHref = "/operations?tab=deals";
const limit = BOOKING_LOOP_ITEM_LIMIT;
const monthDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const titleSelect = { id: true, title: true } as const;
const daysFrom = (now: Date, days: number) => new Date(now.getTime() + days * dayMs);

export function holdTiming(day: string | null, now: Date) {
  if (!day) return "No target date";
  const days = (Date.parse(day) - Date.parse(dateOnly(now))) / dayMs;
  if (days === 0) return "Today";
  const span = `${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
  return days > 0 ? `in ${span}` : `${span} ago`;
}

export function stalledOpportunityWhere(
  artistId: string, now: Date, pipelineFollowUpIds: string[],
  dueProspect: Prisma.BookingProspectWhereInput, dueRecipient: Prisma.BookingCampaignRecipientWhereInput
): Prisma.BookingOpportunityWhereInput {
  return {
    artistId, stage: { in: ["outreach", "conversation", "offer"] }, updatedAt: { lt: daysFrom(now, -10) },
    id: { notIn: pipelineFollowUpIds },
    bookingProspects: { none: dueProspect },
    campaignRecipients: { none: { AND: [dueRecipient, { prospect: dueProspect }] } }
  };
}

type Hold = { id: string; targetDate: Date | null };

export async function anotherShowThatDay(db: Prisma.TransactionClient, artistId: string, hold: Hold, day: string) {
  // A show's recorded zone can put it on either side of UTC midnight.
  const midnight = new Date(day);
  let cursor: { id: string } | undefined;
  const pageSize = 50;
  for (;;) {
    const gigs: { id: string; startsAt: Date | null; timezone: string | null }[] = await db.bandEvent.findMany({
      where: {
        artistId, type: "gig", status: { in: ["confirmed", "completed"] },
        AND: { OR: [
          { startsAt: { gte: daysFrom(midnight, -1), lt: daysFrom(midnight, 2) } },
          { startsAt: null, opportunity: { artistId, targetDate: { gte: midnight, lt: daysFrom(midnight, 1) } } }
        ] },
        OR: [{ opportunityId: null }, { opportunityId: { not: hold.id } }]
      },
      select: { id: true, startsAt: true, timezone: true },
      orderBy: { id: "asc" }, take: pageSize,
      ...(cursor ? { cursor, skip: 1 } : {})
    });
    if (gigs.some((gig) => gig.startsAt === null || eventLocalDate(gig) === day)) return true;
    const last = gigs.at(-1);
    if (!last || gigs.length < pageSize) return false;
    cursor = { id: last.id };
  }
}

export async function holdDetail(db: PrismaClient, artistId: string, hold: Hold, now: Date) {
  const day = hold.targetDate && dateOnly(hold.targetDate);
  const timing = holdTiming(day, now);
  if (!day) return timing;
  const midnight = new Date(day);
  const [block, rule, anotherShow] = await Promise.all([
    db.memberUnavailability.findFirst({
      where: { artistId, startsOn: { lte: midnight }, endsOn: { gte: midnight } },
      select: { bandMemberId: true, startsOn: true, endsOn: true, ...timeOffInclude }
    }),
    db.memberUnavailabilityRule.findFirst({
      where: {
        artistId, startsOn: { lte: midnight },
        AND: [
          { OR: [{ untilOn: null }, { untilOn: { gte: midnight } }] },
          { OR: [
            { frequency: "weekly", weekday: midnight.getUTCDay() },
            { frequency: "monthly", dayOfMonth: midnight.getUTCDate() }
          ] }
        ]
      },
      select: { id: true, bandMemberId: true, startsOn: true, untilOn: true, frequency: true,
        weekday: true, dayOfMonth: true, ...timeOffInclude }
    }),
    anotherShowThatDay(db, artistId, hold, day)
  ]);
  const recurring = rule ? expandRules([ruleDates({ ...rule, note: null })], day, day) : [];
  const away = schedulingConflicts(artistId, day, [...(block ? [block] : []), ...recurring]).length > 0;
  return [
    timing,
    ...(away ? ["Conflict: a member is away"] : []),
    ...(anotherShow ? ["Conflict: another show that day"] : [])
  ].join(" · ");
}

async function step(href: string, total: Promise<number>, sample: Promise<BookingLoopItem[]>) {
  const [count, items] = await Promise.all([total, sample]);
  return { href, count, items };
}

export async function venuePipelineActions(db: PrismaClient, artistId: string, now: Date) {
  const select = { id: true, name: true, programmingMonths: true, nextContactAt: true } as const;
  const [due, seasonal] = await Promise.all([
    db.venue.findMany({
      where: { artistId, nextContactAt: { lte: now },
        opportunities: { none: { artistId, stage: { in: ["conversation", "offer", "hold", "confirmed"] } } } },
      select, orderBy: [{ nextContactAt: "asc" }, { id: "asc" }]
    }),
    db.venue.findMany({
      where: { artistId, programmingMonths: { isEmpty: false } }, select, orderBy: [{ name: "asc" }, { id: "asc" }]
    })
  ]);
  const zone = seasonal.length ? await venueTimeZone(db, artistId) : "UTC";
  const today = venueCalendarDay(now, zone);
  const openings = seasonal.flatMap((venue) => {
    const window = programmingWindow(venue.programmingMonths, now, zone);
    return window.state === "opens_soon" && window.monthsUntil != null && window.nextOpenMonth != null
      ? [{ venue, ahead: window.monthsUntil, month: window.nextOpenMonth }]
      : [];
  });
  const history = openings.length ? await venueContactHistory(db, artistId, openings.map(({ venue }) => venue.id)) : null;
  const href = "/venues";
  const item = (venue: { id: string; name: string }, detail: string) =>
    ({ id: venue.id, label: venue.name, detail, href: `/venues?venue=${venue.id}#venue-schedule` });
  const action = (items: BookingLoopItem[]) => items.length ? { href, count: items.length, items: items.slice(0, limit) } : undefined;
  const recontact = action(due.map((venue) => item(venue, `Due ${monthDay.format(venue.nextContactAt!)}`)));
  const season = action(openings.sort((a, b) => a.ahead - b.ahead).flatMap(({ venue, ahead, month }) => {
    const opening = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + ahead, 1));
    const contacted = history?.get(venue.id);
    return contacted && venueCalendarDay(contacted, zone) >= daysFrom(opening, -programmingLeadDays) ? []
      : [item(venue, `Books from ${programmingMonthNames[month - 1]}`)];
  }));
  return {
    ...(recontact && { venue_recontact_due: recontact }),
    ...(season && { venue_season_opening: season })
  };
}

export async function bookingPipelineActions(
  db: PrismaClient, artistId: string, now: Date, pipelineFollowUps: Promise<string[]>,
  dueProspect: Prisma.BookingProspectWhereInput, dueRecipient: Prisma.BookingCampaignRecipientWhereInput
): Promise<BookingLoopPipeline> {
  const offers: Prisma.DealOfferWhereInput = { artistId, status: { in: ["draft", "proposed", "negotiating"] } };
  const holds = { artistId, stage: "hold" } as const;
  const confirmedGig = { artistId, type: "gig", status: "confirmed" } as const;
  const advance: Prisma.BandEventWhereInput = {
    ...confirmedGig, startsAt: { gte: now, lte: daysFrom(now, 21) },
    OR: [{ loadInAt: null }, { doorsAt: null }]
  };
  const settle: Prisma.BandEventWhereInput = {
    ...confirmedGig, startsAt: { gte: daysFrom(now, -60), lt: now },
    OR: [
      { settlement: { is: null } },
      { settlement: { isNot: { artistId, status: "finalized" } } }
    ]
  };
  const bookingItem = (row: { id: string; title: string }, detail: string) =>
    ({ id: row.id, label: row.title, detail, href: `/booking?opportunity=${row.id}#opportunity-${row.id}` });

  const [offerStep, holdStep, advanceStep, settleStep, stalledStep, venueActions] = await Promise.all([
    step(dealsHref, db.dealOffer.count({ where: offers }),
      db.dealOffer.findMany({
        where: offers, select: { ...titleSelect, expiresAt: true },
        orderBy: [{ expiresAt: { sort: "asc", nulls: "last" } }, { id: "asc" }], take: limit
      }).then((rows) => rows.map(({ id, title, expiresAt }) => ({
        id, label: title, detail: expiresAt ? `Expires ${monthDay.format(expiresAt)}` : "No expiry", href: dealsHref
      })))),
    step("/booking", db.bookingOpportunity.count({ where: holds }),
      db.bookingOpportunity.findMany({
        where: holds, select: { ...titleSelect, targetDate: true },
        orderBy: [{ targetDate: { sort: "asc", nulls: "last" } }, { id: "asc" }], take: limit
      }).then((rows) => Promise.all(rows.map(async (row) => bookingItem(row, await holdDetail(db, artistId, row, now)))))),
    step("/operations?tab=events", db.bandEvent.count({ where: advance }),
      db.bandEvent.findMany({
        where: advance, select: { ...titleSelect, loadInAt: true, doorsAt: true },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }], take: limit
      }).then((rows) => rows.map(({ id, title, loadInAt, doorsAt }) => ({
        id, label: title, detail: `Missing ${loadInAt ? "doors" : doorsAt ? "load-in" : "load-in and doors"} time`,
        href: `/operations/events/${id}`
      })))),
    step(dealsHref, db.bandEvent.count({ where: settle }),
      db.bandEvent.findMany({
        where: settle, select: titleSelect, orderBy: [{ startsAt: "desc" }, { id: "asc" }], take: limit
      }).then((rows) => rows.map(({ id, title }) => ({
        id, label: title, detail: "Settlement needs finalizing", href: dealsHref
      })))),
    pipelineFollowUps.then((ids) => {
      const where = stalledOpportunityWhere(artistId, now, ids, dueProspect, dueRecipient);
      return step("/booking", db.bookingOpportunity.count({ where }),
        db.bookingOpportunity.findMany({
          where, select: { ...titleSelect, updatedAt: true }, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit
        }).then((rows) => rows.map((row) => bookingItem(row, `Last updated ${monthDay.format(row.updatedAt)}`))));
    }),
    venuePipelineActions(db, artistId, now)
  ]);
  return {
    ...venueActions,
    offers: offerStep, holds: holdStep, stalled: stalledStep, settle: settleStep,
    advance: { ...advanceStep, href: advanceStep.items[0]?.href ?? advanceStep.href }
  };
}
