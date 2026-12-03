import { Injectable } from "@nestjs/common";
import {
  BOOKING_LOOP_FOLLOW_UP_DAYS,
  BOOKING_LOOP_TARGET_LIMIT,
  buildBookingLoop,
  type BookingLoop
} from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { bookingPipelineActions } from "./booking-pipeline-actions";

@Injectable()
export class BookingLoopService {
  constructor(private readonly prisma: PrismaService) {}

  async get(artistId: string, now = new Date()): Promise<BookingLoop> {
    const db = this.prisma.client;
    const cutoff = new Date(now.getTime() - BOOKING_LOOP_FOLLOW_UP_DAYS * 86_400_000);
    const answered: Prisma.BookingCampaignRecipientWhereInput = {
      campaign: { artistId },
      OR: [
        { status: { in: ["replied", "declined", "booked"] } },
        { replies: { some: { artistId } } }
      ]
    };
    const pitchUnderway: Prisma.BookingCampaignRecipientWhereInput = {
      campaign: { artistId },
      OR: [
        { status: { in: ["approval_requested", "drafted", "sent"] } },
        answered
      ]
    };
    const sentDelivery = { artistId, status: "sent" } as const;
    const awaitingReply: Prisma.BookingOpportunityWhereInput = {
      artistId, stage: { in: ["target", "outreach"] }
    };
    const dueRecipient: Prisma.BookingCampaignRecipientWhereInput = {
      campaign: { artistId }, status: "sent",
      OR: [{ opportunityId: null }, { opportunity: awaitingReply }],
      deliveries: { some: { ...sentDelivery, sentAt: { lt: cutoff } } }
    };
    const dueProspect: Prisma.BookingProspectWhereInput = {
      artistId, status: { not: "disqualified" },
      OR: [{ opportunityId: null }, { opportunity: awaitingReply }],
      campaignRecipients: {
        some: dueRecipient,
        none: {
          campaign: { artistId },
          OR: [
            answered,
            { deliveries: { some: { ...sentDelivery, sentAt: { gte: cutoff } } } }
          ]
        }
      }
    };
    const pipelineFollowUps = this.pipelineFollowUps(artistId, cutoff, {
      campaign: { artistId }, prospect: { artistId },
      OR: [answered, { deliveries: { some: sentDelivery } }]
    });
    const [replyCount, campaignFollowUpCount, pipelineFollowUpIds, venues, prospects, template, readyProspect, pendingPitchCount, pipeline] =
      await Promise.all([
        db.bookingReply.count({
          where: {
            artistId, processingStatus: "unread",
            OR: [{ intent: null }, { intent: { notIn: ["decline", "out_of_office"] } }]
          }
        }),
        db.bookingProspect.count({ where: dueProspect }),
        pipelineFollowUps,
        db.venue.findMany({
          where: {
            artistId,
            opportunities: { none: { artistId, stage: { not: "target" } } },
            bookingProspects: { none: {
              artistId,
              OR: [
                { opportunity: { artistId, stage: { not: "target" } } },
                { campaignRecipients: { some: pitchUnderway } }
              ]
            } }
          },
          select: { id: true, name: true, city: true, fitScore: true },
          orderBy: [{ fitScore: { sort: "desc", nulls: "last" } }, { name: "asc" }, { id: "asc" }],
          take: BOOKING_LOOP_TARGET_LIMIT
        }),
        db.bookingProspect.findMany({
          where: {
            artistId, venueId: null, status: { in: ["discovered", "qualified", "converted"] },
            OR: [{ opportunityId: null }, { opportunity: { artistId, stage: "target", venueId: null } }],
            campaignRecipients: { none: pitchUnderway }
          },
          select: { id: true, name: true, city: true },
          orderBy: [{ name: "asc" }, { id: "asc" }],
          take: BOOKING_LOOP_TARGET_LIMIT
        }),
        db.documentTemplate.findFirst({
          where: { artistId, kind: "pitch_first" },
          orderBy: { version: "desc" },
          select: { id: true }
        }),
        db.bookingProspect.findFirst({
          where: {
            artistId, status: "qualified",
            contact: { artistId, email: { not: null } },
            OR: [{ opportunityId: null }, { opportunity: { artistId, stage: "target" } }],
            campaignRecipients: { none: pitchUnderway }
          },
          select: { id: true }
        }),
        db.approvalRequest.count({
          where: {
            artistId, status: { in: ["proposed", "pending"] }, actionType: "outbound_email_batch",
            OR: [{ bookingCampaign: { artistId } }, { campaignDeliveries: { some: { artistId } } }]
          }
        }),
        bookingPipelineActions(db, artistId, now, pipelineFollowUps, dueProspect, dueRecipient)
      ]);

    return buildBookingLoop({
      artistId, replyCount, campaignFollowUpCount, pipelineFollowUpCount: pipelineFollowUpIds.length, pendingPitchCount, pipeline,
      hasPitchTemplate: Boolean(template),
      hasReadyProspect: Boolean(readyProspect),
      targets: [
        ...venues.map((venue) => ({ ...venue, kind: "venue" as const })),
        ...prospects.map((prospect) => ({ ...prospect, kind: "prospect" as const, fitScore: null }))
      ]
    });
  }

  private async pipelineFollowUps(
    artistId: string,
    cutoff: Date,
    trackedRecipient: Prisma.BookingCampaignRecipientWhereInput
  ) {
    const db = this.prisma.client;
    const opportunities = await db.bookingOpportunity.findMany({
      where: {
        artistId, stage: "outreach",
        bookingReplies: { none: { artistId } },
        campaignRecipients: { none: trackedRecipient },
        bookingProspects: { none: { artistId, campaignRecipients: { some: trackedRecipient } } }
      },
      select: { id: true }
    });
    if (opportunities.length === 0) return [];

    // Use the recorded stage transition, so unrelated edits never reset the clock.
    const outreach = await db.auditEvent.findMany({
      where: {
        artistId, aggregateType: "BookingOpportunity",
        aggregateId: { in: opportunities.map(({ id }) => id) },
        OR: [
          { action: "booking.created", metadata: { path: ["stage"], equals: "outreach" } },
          { action: "booking.stage_changed", metadata: { path: ["to"], equals: "outreach" } }
        ]
      },
      select: { aggregateId: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      distinct: ["aggregateId"]
    });
    return outreach.filter((event) => event.createdAt < cutoff).map(({ aggregateId }) => aggregateId);
  }
}
