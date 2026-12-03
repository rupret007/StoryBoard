import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { bandToday, venueOutcomeSummary, type VenueRelationshipPatch, type VenueTouchCreateInput } from "@storyboard/shared";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";
import { venueContactHistory, venueTimeZone } from "./venue-contact-history";

type Db = Prisma.TransactionClient;
type Actor = { actorLabel: string; actorOperatorId: string };
export type VenueTimelineItem = { on: string; kind: string; text: string; eventId?: string };

const TIMELINE_LIMIT = 60;
const day = (date: Date) => date.toISOString().slice(0, 10);
const REPLY_LABELS: Record<string, string> = {
  interested: "They replied: interested", offer: "They replied with an offer", needs_info: "They replied with a question",
  decline: "They replied: not this time", out_of_office: "Out-of-office reply", unknown: "They replied"
};

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

/**
 * One band's relationship with one venue: tier, our person there, and the
 * history of pitches, replies, shows and notes. Everything is scoped to the
 * band; another band's history with the same room is never read here.
 */
@Injectable()
export class VenueRelationshipService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private get db() {
    return this.prisma.client as unknown as PrismaClient;
  }

  private async venueOrThrow(db: Db | PrismaClient, artistId: string, venueId: string) {
    const venue = await db.venue.findFirst({
      where: { id: venueId, artistId },
      select: { id: true, name: true, relationshipTier: true, primaryContactId: true }
    });
    if (!venue) throw new NotFoundException("Venue not found");
    return venue;
  }

  async detail(artistId: string, venueId: string, now = new Date()) {
    const db = this.db;
    const venue = await this.venueOrThrow(db, artistId, venueId);
    const venueRecipient = { OR: [{ prospect: { artistId, venueId } }, { opportunity: { artistId, venueId } }] };
    const [contacts, touches, deliveries, replies, shows, history] = await Promise.all([
      db.contact.findMany({ where: { artistId, venueId }, select: { id: true, fullName: true, role: true }, orderBy: { fullName: "asc" } }),
      db.venueTouch.findMany({ where: { artistId, venueId }, orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }], take: TIMELINE_LIMIT }),
      db.bookingCampaignDelivery.findMany({
        where: { artistId, status: "sent", sentAt: { not: null }, recipient: { campaign: { artistId }, ...venueRecipient } },
        select: { sentAt: true, recipient: { select: { campaign: { select: { name: true } } } } },
        orderBy: { sentAt: "desc" }, take: TIMELINE_LIMIT
      }),
      db.bookingReply.findMany({
        where: { artistId, recipient: { campaign: { artistId }, ...venueRecipient } },
        select: { receivedAt: true, intent: true }, orderBy: { receivedAt: "desc" }, take: TIMELINE_LIMIT
      }),
      db.bandEvent.findMany({
        where: { artistId, venueId, startsAt: { not: null }, status: { not: "cancelled" } },
        select: { id: true, title: true, startsAt: true, relationshipOutcome: true }, orderBy: { startsAt: "desc" }, take: TIMELINE_LIMIT
      }),
      venueContactHistory(db, artistId, [venueId])
    ]);
    const timeline: VenueTimelineItem[] = [
      ...touches.map((touch) => ({
        on: day(touch.occurredOn), kind: touch.kind, text: touch.summary, ...(touch.eventId ? { eventId: touch.eventId } : {})
      })),
      ...deliveries.map((delivery) => ({ on: day(delivery.sentAt!), kind: "pitch_sent", text: `Email sent from ${delivery.recipient.campaign.name}` })),
      ...replies.map((reply) => ({ on: day(reply.receivedAt), kind: "reply", text: REPLY_LABELS[reply.intent ?? "unknown"] ?? "They replied" })),
      ...shows.map((show) => ({
        on: day(show.startsAt!), kind: show.startsAt! > now ? "upcoming_show" : "show", eventId: show.id,
        text: show.relationshipOutcome ? `${show.title}: ${show.relationshipOutcome}` : show.title
      }))
    ].sort((a, b) => b.on.localeCompare(a.on)).slice(0, TIMELINE_LIMIT);

    const contactDates = [
      history.get(venueId) ?? null,
      ...touches.filter((touch) => touch.kind === "call" || touch.kind === "in_person").map((touch) => touch.occurredOn),
      ...replies.map((reply) => reply.receivedAt)
    ].filter((date): date is Date => date instanceof Date);
    const lastContactedOn = contactDates.length ? day(new Date(Math.max(...contactDates.map((date) => date.getTime())))) : null;

    const pastShows = shows.filter((show) => show.startsAt! <= now);
    const outcomes = touches.filter((touch) => touch.kind === "show_outcome");
    const recorded = new Set(outcomes.map((touch) => touch.eventId));
    return {
      venue,
      contacts,
      lastContactedOn,
      summary: venueOutcomeSummary(pastShows.length, outcomes.map((touch) => ({
        paidAsAgreed: touch.paidAsAgreed, wouldRebook: touch.wouldRebook, occurredOn: day(touch.occurredOn)
      }))),
      showsNeedingOutcome: pastShows.filter((show) => !recorded.has(show.id)).map((show) => ({ id: show.id, title: show.title, on: day(show.startsAt!) })),
      timeline
    };
  }

  async update(artistId: string, venueId: string, input: VenueRelationshipPatch, actor: Actor) {
    const before = await this.venueOrThrow(this.db, artistId, venueId);
    const data: Prisma.VenueUncheckedUpdateInput = {};
    if (input.tier !== undefined) data.relationshipTier = input.tier ?? null;
    if (input.primaryContactId !== undefined) {
      if (input.primaryContactId !== null) {
        const contact = await this.db.contact.findFirst({ where: { id: input.primaryContactId, artistId, venueId }, select: { id: true } });
        if (!contact) throw new BadRequestException("Choose one of this venue's contacts.");
      }
      data.primaryContactId = input.primaryContactId;
    }
    await this.db.venue.update({ where: { id: before.id }, data });
    await this.audit.log({
      artistId, aggregateType: "Venue", aggregateId: venueId, action: "venue.relationship_updated",
      actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
      metadata: {
        ...(input.tier !== undefined ? { tierFrom: before.relationshipTier, tierTo: input.tier } : {}),
        ...(input.primaryContactId !== undefined ? { primaryContactChanged: before.primaryContactId !== input.primaryContactId } : {})
      }
    });
    return this.detail(artistId, venueId);
  }

  async addTouch(artistId: string, venueId: string, input: VenueTouchCreateInput, actor: Actor, now = new Date()) {
    const db = this.db;
    await this.venueOrThrow(db, artistId, venueId);
    const today = bandToday(now, await venueTimeZone(db, artistId));
    if (input.occurredOn > today) throw new BadRequestException("That date has not happened yet.");
    if (input.kind === "show_outcome") {
      const event = await db.bandEvent.findFirst({ where: { id: input.eventId!, artistId, venueId }, select: { startsAt: true, status: true } });
      if (!event || !event.startsAt || event.status === "cancelled") throw new BadRequestException("Choose a show this band played at this venue.");
      if (event.startsAt > now) throw new BadRequestException("Record how the show went after it happens.");
    }
    let touch;
    try {
      touch = await db.venueTouch.create({
        data: {
          artistId, venueId, kind: input.kind, occurredOn: new Date(`${input.occurredOn}T00:00:00.000Z`), summary: input.summary,
          eventId: input.eventId ?? null, paidAsAgreed: input.paidAsAgreed ?? null, wouldRebook: input.wouldRebook ?? null,
          createdByOperatorId: actor.actorOperatorId
        }
      });
    } catch (error) {
      if (prismaErrorCode(error) === "P2002") throw new ConflictException("How this show went is already recorded.");
      throw error;
    }
    await this.audit.log({
      artistId, aggregateType: "Venue", aggregateId: venueId, action: "venue.touch_added",
      actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
      metadata: { touchId: touch.id, kind: input.kind, occurredOn: input.occurredOn, ...(input.eventId ? { eventId: input.eventId } : {}) }
    });
    return this.detail(artistId, venueId, now);
  }
}
