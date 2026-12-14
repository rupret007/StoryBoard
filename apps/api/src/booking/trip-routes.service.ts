import { Injectable } from "@nestjs/common";
import { TRIP_ROUTING_DAYS, TRIP_ROUTING_HORIZON_DAYS, isValidIanaTimeZone, tripRoutes, type TripAnchor } from "@storyboard/shared";
import { dateOnly, eventLocalDate, timeOffInclude } from "../operations/member-unavailability";
import { expandRules, ruleDates } from "../operations/time-off-rules";
import { PrismaService } from "../prisma/prisma.service";
import { gigNights } from "./gig-nights";
import { optedOutVenueIds } from "./venue-opt-out";

const DAY_MS = 86_400_000;
const VENUE_SCAN_LIMIT = 1000;
const HELD_STAGES = ["hold", "offer", "confirmed"] as const;
const place = (venue: { id: string; name: string; city: string; region: string | null; lat: number | null; lng: number | null }) =>
  ({ id: venue.id, name: venue.name, city: venue.city, region: venue.region, lat: venue.lat, lng: venue.lng });

/**
 * Trip routing for one band: open nights around each confirmed or held date
 * and this band's nearby venues for them. Read-only and advisory: names,
 * cities and miles only; no contacts, addresses or time-off notes. Venues
 * reachable through an address on the band's opt-out list are left out like
 * do-not-contact venues.
 */
@Injectable()
export class TripRoutesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(artistId: string, now = new Date()) {
    const db = this.prisma.client;
    const settings = await db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } });
    const zone = settings?.timezone && isValidIanaTimeZone(settings.timezone) ? settings.timezone : "UTC";
    const today = eventLocalDate({ startsAt: now, timezone: zone })!;
    const first = new Date(`${today}T00:00:00Z`);
    const lastDay = new Date(first.getTime() + (TRIP_ROUTING_HORIZON_DAYS + TRIP_ROUTING_DAYS) * DAY_MS);
    const last = lastDay.toISOString().slice(0, 10);
    const venueSelect = { id: true, name: true, city: true, region: true, lat: true, lng: true } as const;
    const activeMember = { artistId, active: true };
    const [gigs, bookings, venues, blocks, rules, optedOut] = await Promise.all([
      db.bandEvent.findMany({
        where: { artistId, type: "gig", status: { not: "cancelled" }, startsAt: { gte: new Date(first.getTime() - DAY_MS), lt: new Date(lastDay.getTime() + 2 * DAY_MS) } },
        select: { id: true, title: true, status: true, startsAt: true, endsAt: true, timezone: true, opportunityId: true, venue: { select: venueSelect } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }]
      }),
      db.bookingOpportunity.findMany({
        where: { artistId, stage: { in: [...HELD_STAGES] }, targetDate: { gte: first, lt: new Date(lastDay.getTime() + DAY_MS) } },
        select: { id: true, title: true, stage: true, targetDate: true, venue: { select: venueSelect } }
      }),
      db.venue.findMany({
        where: { artistId },
        orderBy: { id: "asc" },
        take: VENUE_SCAN_LIMIT,
        select: {
          ...venueSelect, doNotContact: true, fitScore: true,
          opportunities: { where: { artistId, stage: { notIn: ["closed"] } }, orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 1, select: { stage: true } }
        }
      }),
      db.memberUnavailability.findMany({
        where: { artistId, bandMember: activeMember, startsOn: { lte: lastDay }, endsOn: { gte: first } },
        select: { startsOn: true, endsOn: true, bandMember: { select: { name: true } } }
      }),
      db.memberUnavailabilityRule.findMany({
        where: { artistId, bandMember: activeMember, startsOn: { lte: lastDay }, OR: [{ untilOn: null }, { untilOn: { gte: first } }] },
        include: timeOffInclude
      }),
      optedOutVenueIds(db, artistId)
    ]);

    const busy = new Set<string>();
    const anchors: TripAnchor[] = [];
    const anchoredOpportunities = new Set<string>();
    for (const gig of gigs) {
      const covered = gigNights(gig, zone);
      const date = covered[0];
      if (!date) continue;
      // A show that runs past midnight takes both nights.
      for (const night of covered) busy.add(night);
      if (gig.opportunityId) anchoredOpportunities.add(gig.opportunityId);
      if (gig.venue && (gig.status === "confirmed" || gig.status === "hold")) {
        anchors.push({ id: `event:${gig.id}`, kind: gig.status === "confirmed" ? "confirmed" : "held", date, title: gig.title, venue: place(gig.venue) });
      }
    }
    for (const row of bookings) {
      if (!row.targetDate) continue;
      const date = dateOnly(row.targetDate);
      busy.add(date);
      if (anchoredOpportunities.has(row.id) || !row.venue || row.stage === "offer") continue;
      anchors.push({ id: `booking:${row.id}`, kind: row.stage === "confirmed" ? "confirmed" : "held", date, title: row.title, venue: place(row.venue) });
    }

    const away: Record<string, string[]> = {};
    const mark = (date: string, name: string) => {
      const names = (away[date] ??= []);
      if (!names.includes(name)) names.push(name);
    };
    for (const block of blocks) {
      for (let day = Math.max(block.startsOn.getTime(), first.getTime()); day <= Math.min(block.endsOn.getTime(), lastDay.getTime()); day += DAY_MS) {
        mark(new Date(day).toISOString().slice(0, 10), block.bandMember.name);
      }
    }
    for (const block of expandRules(rules.map(ruleDates), today, last)) mark(block.startsOn, block.bandMember.name);

    const routing = tripRoutes({
      today,
      anchors,
      busyDates: [...busy],
      away,
      venues: venues.map((venue) => ({ ...place(venue), doNotContact: venue.doNotContact || optedOut.has(venue.id), fitScore: venue.fitScore, activeStage: venue.opportunities[0]?.stage ?? null }))
    });
    return { ...routing, timezone: zone, truncated: venues.length === VENUE_SCAN_LIMIT, generatedAt: now.toISOString() };
  }
}
