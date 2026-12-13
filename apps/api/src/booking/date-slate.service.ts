import { ConflictException, Injectable } from "@nestjs/common";
import { WEEKEND_BOARD_MAX_WEEKS, WEEKEND_NIGHTS, dateSlate, dateSlateNights, dateSlatePair, isValidIanaTimeZone } from "@storyboard/shared";
import { ApprovalsService } from "../approvals/approvals.service";
import { dateOnly, eventLocalDate, timeOffInclude } from "../operations/member-unavailability";
import { expandRules, ruleDates } from "../operations/time-off-rules";
import { PrismaService } from "../prisma/prisma.service";
import { scoreRecordedVenueFit, venueFitFields, venueFitProfileSelect } from "../venues/venue-fit-data";
import { dateSlateHoldApproval, dateSlateHoldSourceKey, dateSlateInputFromRows, type DateSlateRows } from "./date-slate-hold";
import { sharedMemberBusy } from "./shared-member-busy";

const DAY_MS = 86_400_000;
const VENUE_SCAN_LIMIT = 1000;
const HELD_STAGES = ["hold", "offer", "confirmed"] as const;
const OPEN_DECISION = new Set(["pending", "proposed"]);
const place = { select: { name: true, lat: true, lng: true } } as const;
type Actor = { actorLabel: string; actorOperatorId: string };

/**
 * Best dates for one band: its venues × its open nights, ranked and explained.
 * Every read is scoped to the band. Names, cities, drive minutes and ratings
 * only; no contacts, addresses or time-off notes. The one write stages a
 * pending hold request in Approvals and nothing else.
 */
@Injectable()
export class DateSlateService {
  constructor(private readonly prisma: PrismaService, private readonly approvals: ApprovalsService) {}

  async slate(artistId: string, weeks: number, now = new Date()) {
    const { rows, zone, truncated, weekdays } = await this.rows(artistId, weeks, now);
    const rules = rows.rules;
    return {
      ...dateSlate(dateSlateInputFromRows(artistId, rows)),
      timezone: zone, weeks, weekdays, truncated,
      rules: { maxDriveMinutes: rules?.maxDriveMinutes ?? null, regions: [...(rules?.regions ?? [])] }
    };
  }

  /** Re-checks the pair against today's facts, then stages one pending hold request. */
  async stage(artistId: string, venueId: string, date: string, actor: Actor, now = new Date()) {
    const { rows } = await this.rows(artistId, WEEKEND_BOARD_MAX_WEEKS, now);
    const pair = dateSlatePair(dateSlateInputFromRows(artistId, rows), venueId, date);
    if (pair.status !== "ranked") throw new ConflictException(`${pair.reason}${/[.!?]$/.test(pair.reason) ? "" : "."} Nothing was staged.`);
    const existing = await this.prisma.client.approvalRequest.findUnique({
      where: { artistId_sourceKey: { artistId, sourceKey: dateSlateHoldSourceKey(venueId, date) } },
      select: { id: true, status: true }
    });
    if (existing) {
      if (OPEN_DECISION.has(existing.status)) return { approvalId: existing.id, status: existing.status, reused: true };
      throw new ConflictException("A hold request for this venue and night was already decided in Approvals.");
    }
    const [row] = await this.approvals.createMany(artistId, [dateSlateHoldApproval(pair.entry, actor)]);
    return { approvalId: row!.id, status: row!.status, reused: false };
  }

  private async rows(artistId: string, weeks: number, now: Date) {
    const db = this.prisma.client;
    const [settings, rules, profile] = await Promise.all([
      db.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } }),
      db.bandBookingRules.findUnique({ where: { artistId }, select: { maxDriveMinutes: true, preferredNights: true, regions: true } }),
      db.artistBookingProfile.findUnique({ where: { artistId }, select: venueFitProfileSelect })
    ]);
    const zone = settings?.timezone && isValidIanaTimeZone(settings.timezone) ? settings.timezone : "UTC";
    const today = eventLocalDate({ startsAt: now, timezone: zone })!;
    const weekdays = rules?.preferredNights.length ? [...rules.preferredNights].sort((a, b) => a - b) : [...WEEKEND_NIGHTS];
    const dates = dateSlateNights(today, weeks, weekdays);
    // Today is read too, so the first night can route from tonight's show.
    const first = new Date(`${today}T00:00:00Z`);
    const lastDay = new Date(`${dates.at(-1) ?? today}T00:00:00Z`);
    const activeMember = { artistId, active: true };
    const [gigs, bookings, venues, blocks, timeOffRules] = await Promise.all([
      // UTC padding covers local dates on either side of the window.
      db.bandEvent.findMany({
        where: { artistId, type: "gig", status: { not: "cancelled" }, startsAt: { gte: new Date(first.getTime() - DAY_MS), lt: new Date(lastDay.getTime() + 2 * DAY_MS) } },
        select: { artistId: true, title: true, startsAt: true, timezone: true, venue: place },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }]
      }),
      // Booking targets are stored as UTC calendar dates.
      db.bookingOpportunity.findMany({
        where: { artistId, stage: { in: [...HELD_STAGES] }, targetDate: { gte: first, lt: new Date(lastDay.getTime() + DAY_MS) } },
        select: { artistId: true, title: true, stage: true, targetDate: true, venue: place },
        orderBy: { id: "asc" }
      }),
      db.venue.findMany({
        where: { artistId },
        orderBy: { id: "asc" },
        take: VENUE_SCAN_LIMIT,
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
          doNotContact: venue.doNotContact, activeStage: venue.opportunities[0]?.stage ?? null
        };
      }),
      shows: [
        ...gigs.flatMap((gig) => {
          const date = eventLocalDate({ startsAt: gig.startsAt, timezone: gig.timezone?.trim() || zone });
          return date ? [{ artistId: gig.artistId, date, state: "booked" as const, title: gig.title, venue: gig.venue }] : [];
        }),
        ...bookings.flatMap((row) => row.targetDate
          ? [{ artistId: row.artistId, date: dateOnly(row.targetDate), state: row.stage === "confirmed" ? "booked" as const : "held" as const, title: row.title, venue: row.venue }]
          : [])
      ],
      away,
      otherBandDates
    };
    return { rows, zone, weekdays, truncated: venues.length === VENUE_SCAN_LIMIT };
  }
}
