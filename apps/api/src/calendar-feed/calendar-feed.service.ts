import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomBytes } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { hashOpaqueToken } from "../auth/opaque-token";
import type { RequestOperator } from "../auth/request-operator";
import { activeHoldWhere } from "../booking/active-hold-where";
import { dateOnly } from "../operations/member-unavailability";
import { PrismaService } from "../prisma/prisma.service";
import { renderCalendar, type CalendarFeedEvent, type CalendarFeedVenue } from "./ics";

const day = 86_400_000;
const hour = 3_600_000;

/** Safe place fields. Venue notes, contacts, and coordinates stay out of the feed. */
const publicVenueSelect = { name: true, city: true, addressLine: true, region: true } as const;

type PublicVenue = {
  name: string;
  city: string;
  addressLine?: string | null;
  region?: string | null;
};

function publicVenue(venue: PublicVenue | null | undefined): CalendarFeedVenue | null {
  if (!venue) return null;
  return {
    name: venue.name,
    city: venue.city,
    addressLine: venue.addressLine ?? null,
    region: venue.region ?? null
  };
}

function isDateOnlyShow(event: {
  type: string;
  endsAt: Date | null;
  startsAt: Date | null;
  opportunity?: { targetDate: Date | null } | null;
}) {
  // A gig whose start is exactly the booking date marker has no show clock.
  // Keep that calendar day even when the venue zone is west of UTC.
  return event.type === "gig" && !event.endsAt && Boolean(
    event.startsAt && event.opportunity?.targetDate && +event.startsAt === +event.opportunity.targetDate
  );
}

@Injectable()
export class CalendarFeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService
  ) {}

  async status(operatorId: string, artistId: string) {
    const row = await this.prisma.client.calendarFeedToken.findFirst({
      where: { operatorId, artistId, revokedAt: null },
      select: { createdAt: true, lastUsedAt: true }
    });
    return { active: !!row, createdAt: row?.createdAt ?? null, lastUsedAt: row?.lastUsedAt ?? null };
  }

  async rotate(operator: RequestOperator, artistId: string) {
    const token = randomBytes(32).toString("base64url");
    const base = (this.config.get<string>("API_URL")?.trim() || "http://localhost:4000").replace(/\/+$/, "");
    await this.change(operator, artistId, hashOpaqueToken(token));
    return { url: `${base}/calendar-feed/${token}.ics` };
  }

  async revoke(operator: RequestOperator, artistId: string) {
    await this.change(operator, artistId);
    return { active: false };
  }

  private async change(operator: RequestOperator, artistId: string, tokenHash?: string) {
    const operatorId = operator.id;
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const revoked = await tx.calendarFeedToken.updateManyAndReturn({
          where: { operatorId, artistId, revokedAt: null },
          data: { revokedAt: new Date() },
          select: { id: true }
        });
        const changes = revoked.map(({ id }) => ({ id, action: "calendar_feed.revoked" }));
        if (tokenHash) {
          const { id } = await tx.calendarFeedToken.create({
            data: { operatorId, artistId, tokenHash }, select: { id: true }
          });
          changes.push({ id, action: "calendar_feed.created" });
        }
        for (const { id, action } of changes) {
          await this.audit.log({
            artistId, aggregateType: "calendar_feed", aggregateId: id, action,
            actorOperatorId: operatorId, actorLabel: operator.email, metadata: {}
          }, tx);
        }
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error &&
        (error.code === "P2034" || error.code === "P2002")) {
        throw new ConflictException("The private link changed. Reload the calendar and try again.");
      }
      throw error;
    }
  }

  async read(token: string, now = new Date()) {
    if (token.length !== 43 || !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(token)) throw new NotFoundException();
    const client = this.prisma.client;
    const feed = await client.calendarFeedToken.findUnique({
      where: { tokenHash: hashOpaqueToken(token), revokedAt: null },
      select: { id: true, operatorId: true, artistId: true, lastUsedAt: true, artist: { select: { name: true } } }
    });
    if (!feed) throw new NotFoundException();
    const { id, operatorId, artistId } = feed;
    const active = { id, operatorId, artistId, revokedAt: null };
    const member = await client.artistMembership.findUnique({
      where: { operatorId_artistId: { operatorId, artistId } }, select: { id: true }
    });
    if (!member) {
      await client.calendarFeedToken.updateMany({ where: active, data: { revokedAt: now } });
      throw new NotFoundException();
    }

    const from = new Date(+now - 30 * day);
    const until = new Date(+now + 365 * day);
    const [events, settings] = await Promise.all([client.bandEvent.findMany({
      where: { artistId, startsAt: { gte: from, lte: until } },
      select: {
        id: true, title: true, type: true, status: true, startsAt: true, endsAt: true, timezone: true, updatedAt: true,
        opportunity: { where: { artistId }, select: { targetDate: true } },
        locationName: true, address: true, loadInAt: true, doorsAt: true, setAt: true, curfewAt: true,
        venue: { where: { artistId }, select: publicVenueSelect }
      },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }]
    }), client.managerSettings.findUnique({ where: { artistId }, select: { timezone: true } })]);
    const bookingDates = await client.bookingOpportunity.findMany({
      where: {
        artistId,
        targetDate: { gte: new Date(dateOnly(from)), lt: new Date(+new Date(dateOnly(until)) + day) },
        AND: [
          { OR: [{ stage: "confirmed" }, activeHoldWhere(now, settings?.timezone)] },
          { event: { isNot: { artistId, startsAt: { not: null } } } }
        ]
      },
      select: { id: true, title: true, stage: true, targetDate: true, updatedAt: true,
        venue: { where: { artistId }, select: publicVenueSelect }
      },
      orderBy: [{ targetDate: "asc" }, { id: "asc" }]
    });
    const datedBookings: CalendarFeedEvent[] = bookingDates.map((booking) => ({
      id: `booking-${booking.id}`, title: booking.title, type: "gig" as const,
      status: booking.stage === "hold" ? "hold" as const : "confirmed" as const,
      allDay: true, startsAt: booking.targetDate, endsAt: null, timezone: null, updatedAt: booking.updatedAt,
      locationName: null, address: null, loadInAt: null, doorsAt: null, setAt: null, curfewAt: null,
      venue: publicVenue(booking.venue)
    }));
    const cutoff = new Date(+now - hour);
    if (!feed.lastUsedAt || feed.lastUsedAt <= cutoff) {
      await client.calendarFeedToken.updateMany({
        where: { ...active, OR: [{ lastUsedAt: null }, { lastUsedAt: { lte: cutoff } }] },
        data: { lastUsedAt: now }
      });
    }
    const timedEvents: CalendarFeedEvent[] = events.map((event) => ({
      id: event.id, title: event.title, type: event.type, status: event.status,
      startsAt: event.startsAt, endsAt: event.endsAt, timezone: event.timezone, updatedAt: event.updatedAt,
      locationName: event.locationName, address: event.address,
      loadInAt: event.loadInAt, doorsAt: event.doorsAt, setAt: event.setAt, curfewAt: event.curfewAt,
      venue: publicVenue(event.venue),
      allDay: isDateOnlyShow(event)
    }));
    return renderCalendar(feed.artist.name, [...timedEvents, ...datedBookings]);
  }
}
