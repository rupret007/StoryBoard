import { cancelCampaignFollowUps } from "./cancel-follow-ups";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import {
  LOGGED_REPLY_CHANNEL_LABELS,
  LOGGED_REPLY_THREAD_PREFIX,
  bandToday,
  readLoggedReply,
  type LoggedReplyInput
} from "@storyboard/shared";
import { randomUUID } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { BookingCampaignRecipientStatus, BookingOptOutSource } from "../generated/prisma/enums";
import { PrismaService } from "../prisma/prisma.service";
import { venueTimeZone } from "../venues/venue-contact-history";
import { blockReplyAddress } from "./reply-address-block";
import { scheduleRepitch } from "./repitch";
import { applyStageSignal } from "./stage-automation";

const PITCHED = [BookingCampaignRecipientStatus.approval_requested, BookingCampaignRecipientStatus.drafted, BookingCampaignRecipientStatus.sent, BookingCampaignRecipientStatus.replied];
const noonUtc = (day: string) => new Date(`${day}T12:00:00.000Z`);

/**
 * Replies that came by phone, text, DM or someone's own email, logged by a
 * band member. They join the same inbox, triage and deal flow as Gmail
 * replies. Nothing here sends anything or changes a pending pitch.
 */
@Injectable()
export class LoggedRepliesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** Venues this band has pitched (or has a pitch waiting for), newest first. Names only. */
  async recipients(artistId: string) {
    const rows = await this.prisma.client.bookingCampaignRecipient.findMany({
      where: { campaign: { artistId }, status: { in: PITCHED } },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: 200,
      select: { id: true, status: true, prospect: { select: { name: true, city: true } }, campaign: { select: { name: true } } }
    });
    return rows.map((row) => ({ id: row.id, venueName: row.prospect.name, city: row.prospect.city, campaignName: row.campaign.name, status: row.status }));
  }

  private async today(artistId: string) {
    return bandToday(new Date(), await venueTimeZone(this.prisma.client, artistId));
  }

  private assertNotFuture(receivedOn: string | undefined, today: string) {
    if (receivedOn && receivedOn > today) throw new BadRequestException("That reply date is in the future. Use the day they answered.");
  }

  async preview(artistId: string, input: { text: string; receivedOn?: string | undefined }) {
    const today = await this.today(artistId);
    this.assertNotFuture(input.receivedOn, today);
    return readLoggedReply(input.text, input.receivedOn ?? today);
  }

  async log(artistId: string, input: LoggedReplyInput, actor: { actorLabel: string; actorOperatorId: string }) {
    const db = this.prisma.client;
    const recipient = await db.bookingCampaignRecipient.findFirst({
      where: { id: input.recipientId, campaign: { artistId }, status: { in: PITCHED } },
      select: {
        id: true, status: true, opportunityId: true,
        contact: { select: { fullName: true, email: true } },
        prospect: { select: { name: true, venueId: true } },
        deliveries: { where: { providerThreadId: { not: null } }, orderBy: { createdAt: "desc" }, take: 1, select: { id: true, providerThreadId: true } }
      }
    });
    if (!recipient) throw new NotFoundException("Pick a venue this band has pitched");
    const today = await this.today(artistId);
    this.assertNotFuture(input.receivedOn, today);
    const reading = readLoggedReply(input.text, input.receivedOn ?? today);
    const intent = input.intent ?? reading.intent;
    const reviewAction = intent === reading.intent ? reading.reviewAction : undefined;
    const proposedDate = input.proposedDate !== undefined ? input.proposedDate : reading.proposedDate;
    const proposedFeeMinor = input.proposedFee !== undefined ? (input.proposedFee === null ? null : input.proposedFee * 100) : reading.proposedFeeMinor;
    const delivery = recipient.deliveries[0] ?? null;
    const now = new Date();

    const reply = await db.$transaction(async (tx) => {
      const row = await tx.bookingReply.create({
        data: {
          artistId, recipientId: recipient.id, deliveryId: delivery?.id ?? null, opportunityId: recipient.opportunityId,
          providerMessageId: `${LOGGED_REPLY_THREAD_PREFIX}${randomUUID()}`,
          providerThreadId: delivery?.providerThreadId ?? `${LOGGED_REPLY_THREAD_PREFIX}${recipient.id}`,
          fromEmail: "", fromName: recipient.contact?.fullName ?? null,
          subject: `${LOGGED_REPLY_CHANNEL_LABELS[input.channel]} reply`,
          snippet: input.text.slice(0, 500), summary: input.text,
          receivedAt: input.receivedOn && input.receivedOn !== today ? noonUtc(input.receivedOn) : now,
          intent, proposedDate: proposedDate ? noonUtc(proposedDate) : null,
          proposedFeeMinor, proposedCurrency: proposedFeeMinor === null ? null : "USD",
          questions: reading.questions, evidence: { channel: input.channel, loggedBy: actor.actorOperatorId },
          ...(reviewAction ? { recommendedNextAction: reviewAction } : {}),
          analysisMode: "logged", analyzedAt: now
        },
        select: { id: true, intent: true, proposedDate: true, proposedFeeMinor: true, receivedAt: true, subject: true }
      });
      // Same rule as Gmail sync: a sent pitch becomes replied. A pitch still waiting in Approvals is left for the band to decide.
      await tx.bookingCampaignRecipient.updateMany({ where: { id: recipient.id, status: { in: [BookingCampaignRecipientStatus.drafted, BookingCampaignRecipientStatus.sent] } }, data: { status: BookingCampaignRecipientStatus.replied } });
      if (recipient.status !== BookingCampaignRecipientStatus.approval_requested) {
        await cancelCampaignFollowUps(tx, artistId, {
          recipientId: recipient.id, reason: intent !== "decline" ? "replied" : reading.optOut ? "opted_out" : "declined"
        }, actor);
      }
      // The booking moves like it does for a Gmail reply. "Try us again in the spring" parks it in nurture with a
      // re-pitch date instead of closing it. A pitch still waiting in Approvals never went out, so its booking stays put.
      const repitch = intent === "decline" && reading.repitch ? reading.repitch : null;
      const pitched = recipient.status !== BookingCampaignRecipientStatus.approval_requested;
      if (pitched && repitch) {
        await scheduleRepitch(tx, artistId, { opportunityId: recipient.opportunityId, venueId: recipient.prospect.venueId, repitch, bookingReplyId: row.id }, actor);
      } else if (pitched && !reviewAction && intent !== "out_of_office") {
        const signal = intent === "decline" ? "decline_received" : intent === "offer" ? "offer_received" : "reply_received";
        await applyStageSignal(tx, artistId, recipient.opportunityId, signal, actor, { bookingReplyId: row.id, replyKind: "logged" });
      }
      // Same opt-out write as a Gmail reply: the pitched contact's address is blocked. A corrected intent is not.
      if (reading.optOut && intent === "decline" && recipient.contact?.email) {
        await blockReplyAddress(tx, artistId, {
          email: recipient.contact.email, bookingReplyId: row.id, source: BookingOptOutSource.reply,
          actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId
        });
      }
      await this.audit.log({
        artistId, aggregateType: "BookingReply", aggregateId: row.id, action: "booking_reply.logged", actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
        metadata: { recipientId: recipient.id, channel: input.channel, intent, readIntent: reading.intent, corrected: intent !== reading.intent, hasDate: Boolean(proposedDate), hasFee: proposedFeeMinor !== null, repitchOn: repitch?.repitchOn ?? null }
      }, tx);
      return row;
    });
    return { reply, reading, venueName: recipient.prospect.name, pendingPitch: recipient.status === BookingCampaignRecipientStatus.approval_requested };
  }
}
