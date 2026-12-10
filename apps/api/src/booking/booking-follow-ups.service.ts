import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import {
  BOOKING_FINAL_FOLLOW_UP_TEMPLATE,
  BOOKING_FOLLOW_UP_BATCH_LIMIT,
  bookingFollowUpCadencePatchSchema,
  followUpDecision,
  parseBookingFollowUpCadence,
  isBookingOptedOut,
  renderBookingPitchText,
  splitPitchTemplate,
  starterPitchTemplates,
  type BookingFollowUpCadence,
  type FollowUpStopReason
} from "@storyboard/shared";
import {
  ApprovalStatus,
  BookingCampaignDeliveryMode,
  BookingCampaignDeliveryStatus,
  BookingCampaignRecipientStatus
} from "../generated/prisma/enums";
import type { Prisma } from "../generated/prisma/client";
import { ApprovalsService } from "../approvals/approvals.service";
import { PrismaService } from "../prisma/prisma.service";
import { profileOpenDates } from "./open-dates";
import { currentStages, isFollowUpPayload, isUnconfirmedFollowUpDelivery, UNCONFIRMED_DELIVERY_STATUSES } from "./follow-up-guard";
import { pitchFacts } from "./pitch-facts";
import { doNotContactRecipients } from "./venue-do-not-contact";

/** Approval statuses that still block preparing another follow-up for a recipient. */
const OPEN_APPROVAL_STATUSES = [ApprovalStatus.proposed, ApprovalStatus.pending, ApprovalStatus.approved];

const recipientInclude = {
  campaign: { select: { id: true, name: true, artistId: true, deliveryMode: true } },
  prospect: { select: { id: true, name: true, city: true, region: true, country: true, opportunityId: true } },
  contact: { select: { id: true, fullName: true, email: true } },
  opportunity: { select: { id: true, stage: true, title: true } },
  deliveries: {
    where: { status: { in: [BookingCampaignDeliveryStatus.sent, BookingCampaignDeliveryStatus.drafted, BookingCampaignDeliveryStatus.pending, ...UNCONFIRMED_DELIVERY_STATUSES] } },
    select: { id: true, status: true, providerThreadId: true, createdAt: true, approval: { select: { status: true, payload: true, executionAttemptedAt: true } } },
    orderBy: { createdAt: "desc" }
  }
} satisfies Prisma.BookingCampaignRecipientInclude;

type RecipientRow = Prisma.BookingCampaignRecipientGetPayload<{ include: typeof recipientInclude }>;

export type FollowUpRow = {
  recipientId: string;
  campaignId: string;
  campaignName: string;
  prospectName: string;
  opportunityId: string | null;
  followUpCount: number;
  followUpDueAt: string | null;
  due: boolean;
  step: number | null;
  reason: FollowUpStopReason | null;
};

@Injectable()
export class BookingFollowUpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService
  ) {}

  private async rows(db: Prisma.TransactionClient, artistId: string, where: Prisma.BookingCampaignRecipientWhereInput = {}): Promise<RecipientRow[]> {
    const rows = await db.bookingCampaignRecipient.findMany({
      where: {
        ...where,
        campaign: { artistId },
        prospect: { artistId },
        status: { in: [BookingCampaignRecipientStatus.drafted, BookingCampaignRecipientStatus.sent] }
      },
      include: recipientInclude,
      orderBy: [{ followUpDueAt: "asc" }, { id: "asc" }]
    });
    // Stage signals land on the recipient's opportunity, else the prospect's: read the same one.
    const stages = await currentStages(db, artistId, rows);
    return rows.map((row) => {
      const stage = stages.get(row.id);
      const opportunityId = row.opportunityId ?? row.prospect.opportunityId;
      return stage && opportunityId ? { ...row, opportunity: { id: opportunityId, stage: stage as NonNullable<RecipientRow["opportunity"]>["stage"], title: row.opportunity?.title ?? "" } } : row;
    });
  }

  private decide(row: RecipientRow, optOuts: Parameters<typeof isBookingOptedOut>[1], doNotContact: ReadonlyMap<string, string>, now: Date) {
    const email = row.contact?.email ?? null;
    const pendingFollowUpApproval = row.deliveries.some((delivery) =>
      delivery.status === BookingCampaignDeliveryStatus.pending &&
      OPEN_APPROVAL_STATUSES.includes(delivery.approval.status as (typeof OPEN_APPROVAL_STATUSES)[number]) &&
      isFollowUpPayload(delivery.approval.payload));
    const unconfirmedFollowUp = row.deliveries.some(isUnconfirmedFollowUpDelivery);
    return followUpDecision({
      status: row.status,
      followUpCount: row.followUpCount,
      followUpDueAt: row.followUpDueAt,
      contactEmail: email,
      optedOut: Boolean(email && isBookingOptedOut(email, optOuts)),
      doNotContact: doNotContact.has(row.id),
      pendingFollowUpApproval,
      unconfirmedFollowUp,
      opportunityStage: row.opportunity?.stage ?? null
    }, now);
  }

  async cadence(artistId: string): Promise<BookingFollowUpCadence> {
    const artist = await this.prisma.client.artist.findUnique({
      where: { id: artistId },
      select: { followUpFirstDays: true, followUpSecondDays: true }
    });
    return parseBookingFollowUpCadence({
      firstDays: artist?.followUpFirstDays,
      secondDays: artist?.followUpSecondDays
    });
  }

  /** Owner-only. Changes spacing for later follow-ups; already stored due dates stay put. Nothing is sent. */
  async updateCadence(
    artistId: string,
    patch: BookingFollowUpCadence,
    actor: { actorLabel: string; actorOperatorId: string }
  ): Promise<BookingFollowUpCadence> {
    const parsed = bookingFollowUpCadencePatchSchema.parse(patch);
    return this.prisma.client.$transaction(async (tx) => {
      const current = await tx.artist.findUnique({
        where: { id: artistId },
        select: { id: true, followUpFirstDays: true, followUpSecondDays: true }
      });
      if (!current) throw new BadRequestException("Band not found");
      const before = parseBookingFollowUpCadence({
        firstDays: current.followUpFirstDays,
        secondDays: current.followUpSecondDays
      });
      const saved = await tx.artist.update({
        where: { id: artistId },
        data: { followUpFirstDays: parsed.firstDays, followUpSecondDays: parsed.secondDays },
        select: { followUpFirstDays: true, followUpSecondDays: true }
      });
      const after = parseBookingFollowUpCadence({
        firstDays: saved.followUpFirstDays,
        secondDays: saved.followUpSecondDays
      });
      await tx.auditEvent.create({
        data: {
          artistId,
          aggregateType: "Artist",
          aggregateId: artistId,
          action: "booking_campaign.follow_up_cadence_changed",
          actorLabel: actor.actorLabel,
          actorOperatorId: actor.actorOperatorId,
          metadata: { before, after }
        }
      });
      return after;
    });
  }

  /** Every pitched recipient with its follow-up state; nothing is written. */
  async list(artistId: string, now = new Date()): Promise<FollowUpRow[]> {
    const db = this.prisma.client as unknown as Prisma.TransactionClient;
    const [rows, optOuts] = await Promise.all([
      this.rows(db, artistId),
      this.prisma.client.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } })
    ]);
    const doNotContact = await doNotContactRecipients(db, artistId, rows.map((row) => row.id));
    return rows.map((row) => {
      const decision = this.decide(row, optOuts, doNotContact, now);
      return {
        recipientId: row.id,
        campaignId: row.campaignId,
        campaignName: row.campaign.name,
        prospectName: row.prospect.name,
        opportunityId: row.opportunityId ?? row.prospect.opportunityId ?? null,
        followUpCount: row.followUpCount,
        followUpDueAt: row.followUpDueAt?.toISOString() ?? null,
        due: decision.due,
        step: decision.due ? decision.step : null,
        reason: decision.due ? null : decision.reason
      };
    });
  }

  /**
   * Prepare one approval per campaign and follow-up step for due recipients.
   * The approval holds the exact messages; a person approves and executes it.
   */
  async prepare(
    artistId: string,
    input: { campaignId?: string | undefined; recipientIds?: string[] | undefined; draftOnly?: true | undefined },
    actorLabel: string,
    actorOperatorId: string | null,
    now = new Date()
  ) {
    const createdApprovalIds: string[] = [];
    const result = await this.prisma.client.$transaction(async (tx) => {
      const where: Prisma.BookingCampaignRecipientWhereInput = {
        ...(input.campaignId ? { campaignId: input.campaignId } : {}),
        ...(input.recipientIds ? { id: { in: input.recipientIds } } : {}),
        ...(input.draftOnly ? { contact: { artistId }, replies: { none: { artistId } } } : {})
      };
      const [rows, optOuts, artist, profile, savedTemplate] = await Promise.all([
        this.rows(tx, artistId, where),
        tx.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } }),
        tx.artist.findUnique({ where: { id: artistId }, select: { name: true } }),
        tx.artistBookingProfile.findUnique({ where: { artistId } }),
        tx.documentTemplate.findFirst({ where: { artistId, kind: "pitch_followup" }, orderBy: { version: "desc" } })
      ]);
      if (!artist) throw new BadRequestException("Band not found");
      const doNotContact = await doNotContactRecipients(tx, artistId, rows.map((row) => row.id));
      const due = rows.flatMap((row) => {
        if (input.draftOnly && row.campaign.deliveryMode !== BookingCampaignDeliveryMode.draft_only) return [];
        const decision = this.decide(row, optOuts, doNotContact, now);
        return decision.due ? [{ row, step: decision.step }] : [];
      });
      if (input.recipientIds && due.length !== new Set(input.recipientIds).size) {
        throw new BadRequestException("Choose recipients whose follow-up is due");
      }
      if (!due.length) return { approvals: [], prepared: 0 };

      const { dates } = await profileOpenDates(tx, artistId, profile?.preferredShowDays ?? [], now);
      const facts = pitchFacts(profile, dates);
      const groups = new Map<string, { row: RecipientRow; step: number }[]>();
      for (const item of due) {
        const key = `${item.row.campaignId}:${item.step}`;
        groups.set(key, [...(groups.get(key) ?? []), item]);
      }

      const approvals = [];
      for (const items of groups.values()) {
        for (let start = 0; start < items.length; start += BOOKING_FOLLOW_UP_BATCH_LIMIT) {
          const batch = items.slice(start, start + BOOKING_FOLLOW_UP_BATCH_LIMIT);
          const { campaign } = batch[0]!.row;
          const step = batch[0]!.step;
          const template = step === 1
            ? savedTemplate?.bodyTemplate ?? starterPitchTemplates[1].bodyTemplate
            : BOOKING_FINAL_FOLLOW_UP_TEMPLATE;
          const { subjectTemplate, bodyTemplate } = splitPitchTemplate("pitch_followup", template);
          const drafts = batch.map(({ row }) => {
            const values = {
              artistName: artist.name,
              contactName: row.contact?.fullName ?? "",
              prospectName: row.prospect.name,
              market: [row.prospect.city, row.prospect.region, row.prospect.country].filter(Boolean).join(", "),
              bookingPitch: profile?.bookingPitch ?? "",
              pressKitUrl: profile?.pressKitUrl ?? "",
              ...facts
            };
            const threadId = row.deliveries.find((delivery) =>
              delivery.providerThreadId && delivery.status !== BookingCampaignDeliveryStatus.pending)?.providerThreadId;
            return {
              message: {
                to: row.contact!.email!,
                subject: renderBookingPitchText(subjectTemplate, values),
                body: renderBookingPitchText(bodyTemplate, values),
                ...(threadId ? { threadId } : {})
              }
            };
          });
          const sendOnExecution = campaign.deliveryMode === BookingCampaignDeliveryMode.send_on_execution;
          const actionType = sendOnExecution ? "outbound_email_send_batch" : "outbound_email_batch";
          const payload = {
            drafts,
            followUp: {
              campaignId: campaign.id,
              step,
              deliveryMode: campaign.deliveryMode,
              recipients: batch.map(({ row }) => ({ recipientId: row.id }))
            }
          };
          const fingerprint = createHash("sha256").update(JSON.stringify({ actionType, payload })).digest("hex").slice(0, 32);
          const [approval] = await this.approvals.createMany(artistId, [{
            title: `${sendOnExecution ? "Send" : "Draft"} follow-up ${step} to ${batch.length} venue(s) — ${campaign.name}`,
            actionType,
            payload,
            sourceKey: `booking_follow_up_v1:${encodeURIComponent(campaign.id)}:${step}:${fingerprint}`,
            proposedBy: actorLabel,
            status: ApprovalStatus.pending,
            actorOperatorId
          }], { tx, collectCreatedIds: createdApprovalIds });
          if (!approval) throw new ConflictException("Follow-up approval could not be prepared");
          await tx.bookingCampaignDelivery.createMany({
            data: batch.map(({ row }) => ({
              artistId, approvalId: approval.id, recipientId: row.id, status: BookingCampaignDeliveryStatus.pending
            }))
          });
          await tx.auditEvent.create({
            data: {
              artistId,
              aggregateType: "BookingCampaign",
              aggregateId: campaign.id,
              action: "booking_campaign.follow_up_prepared",
              actorLabel,
              actorOperatorId,
              metadata: { approvalId: approval.id, step, recipientCount: batch.length }
            }
          });
          approvals.push({ approval, step, recipientIds: batch.map(({ row }) => row.id) });
        }
      }
      return { approvals, prepared: due.length };
    }, { isolationLevel: "Serializable" });
    this.approvals.notifyCreatedApprovals(artistId, createdApprovalIds);
    return result;
  }
}
