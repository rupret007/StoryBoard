import { Injectable } from "@nestjs/common";
import { isValidIanaTimeZone, weekendBoard, weekendNightDates, type WeekendAway } from "@storyboard/shared";
import { dateOnly, eventLocalDate, timeOffInclude } from "../operations/member-unavailability";
import { expandRules, ruleDates } from "../operations/time-off-rules";
import { PrismaService } from "../prisma/prisma.service";

const DAY_MS = 86_400_000;

/**
 * This band's next Friday and Saturday nights: gigs, held dates, members away.
 * Read-only; names and titles only (no contacts, no time-off notes).
 */
@Injectable()
export class WeekendBoardService {
  constructor(private readonly prisma: PrismaService) {}

  async board(artistId: string, weeks: number, now = new Date()) {
    const db = this.prisma.client;
    const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    const zone = settings?.timezone && isValidIanaTimeZone(settings.timezone) ? settings.timezone : "UTC";
    const today = eventLocalDate({ startsAt: now, timezone: zone })!;
    const nights = new Set(weekendNightDates(today, weeks));
    const last = [...nights].at(-1) ?? today;
    const first = new Date(`${today}T00:00:00Z`);
    const end = new Date(`${last}T00:00:00Z`);
    const activeMember = { artistId, active: true };
    const [gigs, bookings, blocks, rules] = await Promise.all([
      // UTC padding covers local dates on either side of the window.
      db.bandEvent.findMany({
        where: { artistId, type: "gig", status: { not: "cancelled" }, startsAt: { gte: new Date(first.getTime() - DAY_MS), lt: new Date(end.getTime() + 2 * DAY_MS) } },
        select: { id: true, title: true, status: true, startsAt: true, timezone: true, opportunityId: true, venue: { select: { name: true } } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }]
      }),
      // Booking targets are stored as UTC calendar dates.
      db.bookingOpportunity.findMany({
        where: { artistId, stage: { not: "closed" }, targetDate: { gte: first, lt: new Date(end.getTime() + DAY_MS) } },
        select: { id: true, title: true, stage: true, targetDate: true }
      }),
      db.memberUnavailability.findMany({
        where: { artistId, bandMember: activeMember, startsOn: { lte: end }, endsOn: { gte: first } },
        select: { startsOn: true, endsOn: true, bandMember: { select: { name: true } } }
      }),
      db.memberUnavailabilityRule.findMany({
        where: { artistId, bandMember: activeMember, startsOn: { lte: end }, OR: [{ untilOn: null }, { untilOn: { gte: first } }] },
        include: timeOffInclude
      })
    ]);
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
      bookings: bookings.flatMap((row) => row.targetDate ? [{ date: dateOnly(row.targetDate), opportunityId: row.id, title: row.title, stage: row.stage }] : []),
      away
    });
    return { ...board, timezone: zone, weeks };
  }
}
