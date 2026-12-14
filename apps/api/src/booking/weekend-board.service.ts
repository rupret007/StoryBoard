import { Injectable } from "@nestjs/common";
import {
  bandCalendarDay, bandDay, bandTimeZone, OPEN_DEAL_STATUSES, weekendBoard, weekendNightDates, type WeekendAway, type WeekendOffer
} from "@storyboard/shared";
import { eventLocalDate, timeOffInclude } from "../operations/member-unavailability";
import { expandRules, ruleDates } from "../operations/time-off-rules";
import { PrismaService } from "../prisma/prisma.service";
import { OfferCoachService } from "./offer-coach.service";

const DAY_MS = 86_400_000;

/**
 * This band's next Friday and Saturday nights: gigs, held dates, live offers,
 * members away. Each offer carries the shared next move from Offer Check.
 * Read-only; names and titles only (no contacts, no time-off notes).
 */
@Injectable()
export class WeekendBoardService {
  constructor(private readonly prisma: PrismaService, private readonly offers: OfferCoachService) {}

  async board(artistId: string, weeks: number, now = new Date()) {
    const db = this.prisma.client;
    const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    const zone = bandTimeZone(settings?.timezone);
    const today = bandDay(now, zone);
    const nights = new Set(weekendNightDates(today, weeks));
    const last = [...nights].at(-1) ?? today;
    const first = new Date(`${today}T00:00:00Z`);
    const end = new Date(`${last}T00:00:00Z`);
    const activeMember = { artistId, active: true };
    const [gigs, bookings, blocks, rules, deals] = await Promise.all([
      // UTC padding covers local dates on either side of the window.
      db.bandEvent.findMany({
        where: { artistId, type: "gig", status: { not: "cancelled" }, startsAt: { gte: new Date(first.getTime() - DAY_MS), lt: new Date(end.getTime() + 2 * DAY_MS) } },
        select: { id: true, title: true, status: true, startsAt: true, timezone: true, opportunityId: true, venue: { select: { name: true } } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }]
      }),
      // Booking targets and deal dates are calendar dates; a day of padding covers ones saved with a clock time.
      db.bookingOpportunity.findMany({
        where: { artistId, stage: { not: "closed" }, targetDate: { gte: new Date(first.getTime() - DAY_MS), lt: new Date(end.getTime() + 2 * DAY_MS) } },
        select: { id: true, title: true, stage: true, targetDate: true }
      }),
      db.memberUnavailability.findMany({
        where: { artistId, bandMember: activeMember, startsOn: { lte: end }, endsOn: { gte: first } },
        select: { startsOn: true, endsOn: true, bandMember: { select: { name: true } } }
      }),
      db.memberUnavailabilityRule.findMany({
        where: { artistId, bandMember: activeMember, startsOn: { lte: end }, OR: [{ untilOn: null }, { untilOn: { gte: first } }] },
        include: timeOffInclude
      }),
      db.dealOffer.findMany({
        where: { artistId, status: { in: [...OPEN_DEAL_STATUSES] }, performanceDate: { gte: new Date(first.getTime() - DAY_MS), lt: new Date(end.getTime() + 2 * DAY_MS) } },
        select: { id: true, title: true, performanceDate: true, opportunityId: true, offerAmountMinor: true, currency: true },
        orderBy: [{ performanceDate: "asc" }, { id: "asc" }]
      })
    ]);
    const views = deals.length ? await this.offers.list(artistId, now) : [];
    const dealMoves = new Map(views.flatMap((view) => (view.source === "deal" && view.move ? [[view.id, view.move] as const] : [])));
    const offers: WeekendOffer[] = deals.flatMap((deal) => {
      const date = bandCalendarDay(deal.performanceDate, zone);
      const move = dealMoves.get(deal.id);
      return date && nights.has(date) ? [{
        date, dealId: deal.id, title: deal.title, opportunityId: deal.opportunityId, feeMinor: deal.offerAmountMinor, currency: deal.currency,
        move: move ? { action: move.action, label: move.label } : null
      }] : [];
    });
    const away: WeekendAway[] = [];
    for (const date of nights) {
      const day = new Date(`${date}T00:00:00Z`);
      for (const block of blocks) if (block.startsOn <= day && block.endsOn >= day) away.push({ date, name: block.bandMember.name });
    }
    // The window is at most 12 weeks, inside expandRules' 400-day limit.
    for (const block of expandRules(rules.map(ruleDates), today, last)) {
      if (nights.has(block.startsOn)) away.push({ date: block.startsOn, name: block.bandMember.name });
    }
    const board = weekendBoard({
      today, weeks,
      gigs: gigs.flatMap((gig) => {
        const date = eventLocalDate({ startsAt: gig.startsAt, timezone: gig.timezone?.trim() || zone });
        return date ? [{ date, eventId: gig.id, title: gig.title, venueName: gig.venue?.name ?? null, status: gig.status, opportunityId: gig.opportunityId }] : [];
      }),
      bookings: bookings.flatMap((row) => {
        const date = bandCalendarDay(row.targetDate, zone);
        return date ? [{ date, opportunityId: row.id, title: row.title, stage: row.stage }] : [];
      }),
      away,
      offers
    });
    return { ...board, timezone: zone, weeks };
  }
}
