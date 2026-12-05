import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  bandToday,
  outcomeVenueType,
  outcomeVenueTypeSignal,
  programmingWindow,
  rankVenueTargets,
  venueContactLaneTaskTitle,
  venueFit,
  venueFitScore,
  venueOutcomeSummary,
  type VenueRebookAnswer,
  type VenueTargetInput
} from "@storyboard/shared";
import type { PrismaClient } from "../generated/prisma/client";
import { AuditService } from "../audit/audit.service";
import { BandRulesService } from "../booking/band-rules.service";
import { crmWebsite } from "../booking-agent/venue-discovery-sources";
import { loadOutcomeLearning } from "../booking/outcome-learning";
import { PrismaService } from "../prisma/prisma.service";
import { venueContactHistory, venueTimeZone } from "./venue-contact-history";

type Actor = { actorLabel: string; actorOperatorId: string };
const VENUE_SCAN_LIMIT = 1000;
const LANE_PREFIX = "venue-contact-lane:";

/** The latest call or visit, as YYYY-MM-DD. Touches arrive newest first. */
function lastTouch(touches: readonly { kind: string; occurredOn: Date }[]) {
  return touches.find((touch) => touch.kind === "call" || touch.kind === "in_person")?.occurredOn.toISOString().slice(0, 10) ?? null;
}

function prismaErrorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : null;
}

/**
 * "Pitch these 10" and the call / web-form lane. Read-only ranking over this
 * band's venues; the only write is a task for a person to call or use a form.
 * Nothing here drafts, sends or contacts anyone.
 */
@Injectable()
export class VenueTargetsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly rules: BandRulesService) {}

  private get db() {
    return this.prisma.client as unknown as PrismaClient;
  }

  async list(artistId: string, now = new Date()) {
    const db = this.db;
    const [profile, zone, rulesView, venues] = await Promise.all([
      db.artistBookingProfile.findUnique({
        where: { artistId },
        select: {
          homeCity: true, homeRegion: true, homeCountry: true, targetCapacityMin: true, targetCapacityMax: true,
          typicalDraw: true, genres: true
        }
      }),
      venueTimeZone(db, artistId),
      this.rules.get(artistId),
      db.venue.findMany({
        where: { artistId },
        orderBy: { id: "asc" },
        take: VENUE_SCAN_LIMIT,
        select: {
          id: true, name: true, city: true, region: true, country: true, capacity: true, fitScore: true, notes: true,
          driveMinutesFromBase: true, programmingMonths: true, relationshipTier: true, doNotContact: true, genres: true,
          contacts: { where: { artistId, email: { not: null } }, take: 1, select: { id: true } },
          bookingProspects: { where: { artistId }, orderBy: { id: "asc" }, take: 5, select: { websiteUrl: true, kind: true } },
          events: { where: { artistId, status: { not: "cancelled" }, startsAt: { lt: now } }, select: { id: true } },
          opportunities: {
            where: { artistId, stage: { notIn: ["closed"] } },
            orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 1, select: { stage: true }
          },
          touches: {
            where: { artistId, kind: { in: ["call", "in_person", "show_outcome"] } },
            orderBy: [{ occurredOn: "desc" }, { id: "asc" }], take: 50,
            select: { kind: true, occurredOn: true, paidAsAgreed: true, wouldRebook: true }
          }
        }
      })
    ]);
    // Past pitch outcomes nudge the ranking only where a difference is clear.
    const learning = venues.length ? await loadOutcomeLearning(db, artistId, zone) : null;
    const history = venues.length ? await venueContactHistory(db, artistId, venues.map((venue) => venue.id)) : new Map<string, Date>();
    const today = bandToday(now, zone);

    const inputs: VenueTargetInput[] = venues.map((venue) => {
      const sent = history.get(venue.id) ?? null;
      const dates = [sent ? bandToday(sent, zone) : null, lastTouch(venue.touches)]
        .filter((value): value is string => Boolean(value)).sort();
      const hasEmail = venue.contacts.length > 0;
      const hasWebsite = Boolean(crmWebsite(venue.notes)) || venue.bookingProspects.some((prospect) => prospect.websiteUrl !== null);
      const kind = venue.bookingProspects.find((prospect) => prospect.kind !== "venue")?.kind ?? "venue";
      const fit = venueFit(venue, profile, {
        venueId: venue.id, hasBookingEmail: hasEmail, hasWebsite,
        playedBefore: venue.events.length > 0, activeStage: venue.opportunities[0]?.stage ?? null,
        lastPitchedAt: sent, hasReply: false
      });
      const stage = venue.opportunities[0]?.stage ?? null;
      const outcome = venueOutcomeSummary(venue.events.length, venue.touches.filter((row) => row.kind === "show_outcome").map((row) => ({
        paidAsAgreed: row.paidAsAgreed, wouldRebook: row.wouldRebook, occurredOn: row.occurredOn.toISOString().slice(0, 10)
      })));
      const computedFit = venueFitScore({
        capacity: venue.capacity,
        targetCapacityMin: profile?.targetCapacityMin ?? null,
        targetCapacityMax: profile?.targetCapacityMax ?? null,
        typicalDraw: profile?.typicalDraw ?? null,
        driveMinutes: venue.driveMinutesFromBase,
        maxDriveMinutes: rulesView.rules.maxDriveMinutes,
        bandGenres: profile?.genres ?? [],
        venueGenres: venue.genres,
        showsPlayed: outcome.showsPlayed,
        paidAsAgreed: outcome.paidAsAgreed,
        notPaidAsAgreed: outcome.notPaidAsAgreed,
        latestRebook: outcome.latestRebook as VenueRebookAnswer | null,
        tier: venue.relationshipTier,
        learned: learning ? outcomeVenueTypeSignal(learning, outcomeVenueType(kind, venue.capacity)) : null
      });
      return {
        venueId: venue.id, name: venue.name, city: venue.city, region: venue.region,
        fitLevel: fit.level, fitScore: venue.fitScore, tier: venue.relationshipTier, doNotContact: venue.doNotContact,
        hasEmail, hasWebsite, lastContactedOn: dates.at(-1) ?? null,
        activeStage: stage && stage !== "target" ? stage : null,
        season: programmingWindow(venue.programmingMonths, now, zone).state,
        driveMinutes: venue.driveMinutesFromBase,
        learned: learning ? outcomeVenueTypeSignal(learning, outcomeVenueType(kind, venue.capacity)) : null,
        computedFit
      };
    });

    const { rules, configured, approved } = rulesView;
    return {
      today,
      rules: { configured, approved, maxDriveMinutes: rules.maxDriveMinutes, regions: rules.regions },
      truncated: venues.length === VENUE_SCAN_LIMIT,
      ...rankVenueTargets(inputs, { maxDriveMinutes: rules.maxDriveMinutes, regions: rules.regions }, today)
    };
  }

  /** A task for a person to call the venue or use its web form. Idempotent per venue. */
  async createContactTask(artistId: string, venueId: string, actor: Actor) {
    const db = this.db;
    const venue = await db.venue.findFirst({
      where: { id: venueId, artistId },
      select: {
        id: true, name: true, notes: true, doNotContact: true,
        contacts: { where: { artistId, email: { not: null } }, take: 1, select: { id: true } },
        bookingProspects: { where: { artistId, websiteUrl: { not: null } }, take: 1, select: { id: true } }
      }
    });
    if (!venue) throw new NotFoundException("Venue not found");
    if (venue.doNotContact) throw new BadRequestException(`${venue.name} is marked do not contact. Nothing was created.`);
    if (venue.contacts.length) throw new BadRequestException(`${venue.name} has a booking email. Pitch it from the list instead.`);
    const path = crmWebsite(venue.notes) || venue.bookingProspects.length ? "web_form" : "call";
    const sourceKey = `${LANE_PREFIX}${venue.id}`;
    const title = venueContactLaneTaskTitle(venue.name, path);

    let created = true;
    let task;
    try {
      task = await db.task.create({ data: { artistId, title, sourceKey }, select: { id: true, title: true, status: true } });
    } catch (error) {
      if (prismaErrorCode(error) !== "P2002") throw error;
      created = false;
      task = await db.task.findUniqueOrThrow({ where: { artistId_sourceKey: { artistId, sourceKey } }, select: { id: true, title: true, status: true } });
    }
    if (created) {
      await this.audit.log({
        artistId, aggregateType: "Venue", aggregateId: venue.id, action: "venue.contact_task_created",
        actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId, metadata: { taskId: task.id, path }
      });
    }
    return { taskId: task.id, title: task.title, status: task.status, path, created };
  }
}
