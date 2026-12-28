import { cancelStoppedDrafts, manualFollowUpPrefix, SCHEDULED_ACTOR, SCHEDULED_SOURCE_PREFIX } from "./scheduled-follow-ups";
import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import {
  BOOKING_FINAL_FOLLOW_UP_TEMPLATE,
  BOOKING_FOLLOW_UP_BATCH_LIMIT,
  bookingFollowUpCadencePatchSchema,
  bookingReminderLine,
  dateTimeLocalToIso,
  defaultBookingAgentSettings,
  followUpDecision,
  instantToDateTimeLocal,
  parseBookingFollowUpCadence,
  isBookingOptedOut,
  outboundEmailBatchPayloadSchema,
  renderBookingPitchText,
  scheduledCampaignFollowUpDueAt,
  splitPitchTemplate,
  starterPitchTemplates,
  type BookingFollowUpCadence,
  type FollowUpStopReason
} from "@storyboard/shared";
import {
  ApprovalStatus,
  BookingCampaignDeliveryMode,
  BookingCampaignDeliveryStatus,
  BookingCampaignRecipientStatus,
  BookingCampaignStatus
} from "../generated/prisma/enums";
import type { Prisma } from "../generated/prisma/client";
import { ApprovalsService, type ApprovalCreateSpec } from "../approvals/approvals.service";
import { PrismaService } from "../prisma/prisma.service";
import { currentReminder, noReminderDates, reminderDates, type ReminderDates } from "./follow-up-calendar";
import { campaignPitchDeliverySelect, currentStages, isFollowUpPayload, isUnconfirmedFollowUpDelivery, originalFollowUpTarget, originalTrackedPitch, UNCONFIRMED_DELIVERY_STATUSES } from "./follow-up-guard";
import { canFollowUpWithGmail, savedGmailReplyTracking, selectedGmailTracking } from "./gmail-reply-tracking";
import type { GmailReplyTracking } from "../integrations/adapters/adapter.types";
import { bookingSendEvidence, verifiedPitchForMetrics } from "./booking-send-evidence";
import { pitchFacts } from "./pitch-facts";
import { doNotContactRecipients } from "./venue-do-not-contact";
import type { CheckedCampaignPitch } from "./booking-replies.tokens";

/** Approval statuses that still block preparing another follow-up for a recipient. */
const OPEN_APPROVAL_STATUSES = [ApprovalStatus.proposed, ApprovalStatus.pending, ApprovalStatus.approved];

const recipientInclude = {
  campaign: { select: { id: true, name: true, artistId: true, deliveryMode: true, status: true, dateWindowStart: true, dateWindowEnd: true } },
  prospect: { select: { id: true, name: true, city: true, region: true, country: true, opportunityId: true } },
  contact: { select: { id: true, artistId: true, fullName: true, email: true } },
  opportunity: { select: { id: true, stage: true, title: true } },
  deliveries: {
    where: { status: { in: [BookingCampaignDeliveryStatus.sent, BookingCampaignDeliveryStatus.drafted, BookingCampaignDeliveryStatus.pending, ...UNCONFIRMED_DELIVERY_STATUSES] } },
    select: { ...campaignPitchDeliverySelect, approvalId: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  }
} satisfies Prisma.BookingCampaignRecipientInclude;

type FollowUpTarget = NonNullable<ReturnType<typeof originalFollowUpTarget>>;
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
  preview?: { to: string; subject: string; body: string; approvalId: string | null };
  dateCheck?: { issue: string; start: string | null; end: string | null; approvalId: string | null };
  reason: FollowUpStopReason | "check_dates" | "manual_send_reported" | "reply_tracking_unavailable" | "sender_mismatch" | null;
};

const ASK_LIMIT = 100;
const DELIVERY_LIMIT = 8;

// Apply the same bounds and ownership checks when reopening a Duder proposal.
function askScope(artistId: string): Prisma.BookingCampaignRecipientWhereInput {
  const venue = { OR: [{ venueId: null }, { venue: { artistId } }] };
  const opportunity = { OR: [{ opportunityId: null }, { opportunity: { artistId, ...venue } }] };
  return {
    status: "sent", manualSendReportedAt: null, campaign: { artistId, status: "active" },
    contact: { artistId, ...venue }, prospect: { artistId, AND: [venue, opportunity] }, ...opportunity,
    deliveries: { every: { artistId, approval: { artistId } } }
  };
}

type AskOptions = { cutoff: Date } | { search: string; opportunities: string[] };

function replyCheck(db: Prisma.TransactionClient, artistId: string) {
  return db.artistBookingReplySettings.findUnique({
    where: { artistId }, select: { syncEnabled: true, lastSyncedAt: true, lastSyncError: true }
  });
}

type ReplyCheck = Awaited<ReturnType<typeof replyCheck>>;

function askReceipt(row: RecipientRow, sync: ReplyCheck, artistId: string, optOuts: Parameters<typeof isBookingOptedOut>[1], sender?: GmailReplyTracking) {
  if (row.deliveries.length > DELIVERY_LIMIT) return null;
  const sent = row.deliveries.filter(d => d.status === "sent");
  const originals = sent.filter(d => !isFollowUpPayload(d.approval.payload));
  const [original] = originals;
  if (originals.length !== 1 || !original?.sentAt || !verifiedPitchForMetrics(original, artistId, row.campaignId, row.id)) return null;
  const { address } = bookingSendEvidence(original, artistId, row.campaignId, row.id);
  if (!address || isBookingOptedOut(address, optOuts)) return null;

  let latest = original.sentAt;
  let sameThread = Boolean(original.providerThreadId?.trim()) && canFollowUpWithGmail(original.approval.payload, sender);
  let reminders = 0;
  for (const item of sent) {
    if (item === original) continue;
    const receipt = bookingSendEvidence(item, artistId, row.campaignId, row.id);
    if (receipt.receipt === "simulation") {
      sameThread = false;
      continue;
    }
    if (!item.sentAt || item.sentAt < original.sentAt || !verifiedPitchForMetrics(item, artistId, row.campaignId, row.id) ||
        receipt.address?.toLowerCase() !== address.toLowerCase()) return null;
    if (item.providerThreadId !== original.providerThreadId || !canFollowUpWithGmail(item.approval.payload, sender)) sameThread = false;
    if (item.sentAt > latest) latest = item.sentAt;
    reminders++;
  }
  // A changed address can never inherit an old thread. A draft or inconsistent
  // counter calls for checking the original mailbox before another attempt.
  const sameContact = row.contact?.email?.trim().toLowerCase() === address.toLowerCase();
  const canReview = sameContact && sameThread && sender?.kind === "band";
  const notice = !sameContact ? "Contact changed."
    : !canReview ? "Original thread not verified."
    : !sync?.syncEnabled ? "Reply sync is off."
    : sync.lastSyncError ? "Last sync was incomplete."
    : !sync.lastSyncedAt || sync.lastSyncedAt <= latest ? "No sync recorded since this pitch."
    : row.followUpDueAt && row.followUpDueAt <= latest ? "Check the follow-up date."
    : null;
  const canPrepare = !notice && row.campaign.deliveryMode === "draft_only" && row.followUpCount === reminders &&
    !!row.followUpDueAt && row.followUpDueAt > latest &&
    !row.deliveries.some(d => d.status === "drafted" || d.status === "unknown" || d.status === "sending");
  return { latest, canPrepare, canReview, notice };
}

@Injectable()
export class BookingFollowUpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService
  ) {}

  private async rows(db: Prisma.TransactionClient, artistId: string, where: Prisma.BookingCampaignRecipientWhereInput = {}, forAsk = false): Promise<RecipientRow[]> {
    const rows = await db.bookingCampaignRecipient.findMany({
      where: {
        AND: forAsk ? [where, askScope(artistId)] : [where],
        campaign: { artistId },
        prospect: { artistId },
        replies: { none: { artistId } },
        status: { in: [BookingCampaignRecipientStatus.drafted, BookingCampaignRecipientStatus.sent] }
      },
      include: forAsk ? {
        ...recipientInclude, deliveries: { ...recipientInclude.deliveries, take: DELIVERY_LIMIT + 1 }
      } : recipientInclude,
      ...(forAsk ? { take: ASK_LIMIT + 1 } : {}),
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

  private decide(row: RecipientRow, optOuts: Parameters<typeof isBookingOptedOut>[1], doNotContact: ReadonlyMap<string, string>, now: Date, sender?: GmailReplyTracking) {
    if (row.campaign.status === BookingCampaignStatus.closed) {
      return { due: false as const, reason: "closed_out" as const };
    }
    const email = row.contact?.email ?? null;
    const pendingFollowUpApproval = row.deliveries.some((delivery) =>
      delivery.status === BookingCampaignDeliveryStatus.pending &&
      OPEN_APPROVAL_STATUSES.includes(delivery.approval.status as (typeof OPEN_APPROVAL_STATUSES)[number]) &&
      isFollowUpPayload(delivery.approval.payload));
    const unconfirmedFollowUp = row.deliveries.some(isUnconfirmedFollowUpDelivery);
    const decision = followUpDecision({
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
    const original = row.deliveries.findLast((delivery) =>
      (delivery.status === BookingCampaignDeliveryStatus.sent || delivery.status === BookingCampaignDeliveryStatus.drafted) &&
      !isFollowUpPayload(delivery.approval.payload));
    // A member's report is not provider evidence. Check the original mailbox
    // manually before any further contact, even if a Gmail draft had a thread.
    if ((decision.due || decision.reason === "approval_pending") && row.manualSendReportedAt) {
      return { due: false as const, reason: "manual_send_reported" as const };
    }
    if (decision.due || decision.reason === "approval_pending") {
      const saved = savedGmailReplyTracking(original?.approval.payload);
      if (saved?.kind === "manual" || saved?.kind === "untracked") {
        return { due: false as const, reason: "reply_tracking_unavailable" as const };
      }
      if (sender && original && !saved) {
        return { due: false as const, reason: "reply_tracking_unavailable" as const };
      }
      if (sender && original && !canFollowUpWithGmail(original.approval.payload, sender)) {
        return { due: false as const, reason: "sender_mismatch" as const };
      }
      const pitch = originalFollowUpTarget(row.deliveries, row.campaign.artistId, row.campaignId, row.id, !sender);
      if (!pitch || row.contact?.artistId !== row.campaign.artistId ||
          pitch.address.toLowerCase() !== email?.trim().toLowerCase()) {
        return { due: false as const, reason: "reply_tracking_unavailable" as const };
      }
      return decision.due ? { ...decision, pitch } : { due: false as const, reason: decision.reason, pitch };
    }
    return { due: false as const, reason: decision.reason };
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

  // Read-only previews and the transactional preparation use the same band template and availability.
  private async draftRenderer(db: Prisma.TransactionClient, artistId: string, calendars: Map<string, ReminderDates>) {
    const [artist, profile, savedTemplate] = await Promise.all([
      db.artist.findUnique({ where: { id: artistId }, select: { name: true } }),
      db.artistBookingProfile.findUnique({ where: { artistId } }),
      db.documentTemplate.findFirst({ where: { artistId, kind: "pitch_followup" }, orderBy: { version: "desc" } })
    ]);
    if (!artist) throw new BadRequestException("Band not found");
    const facts = pitchFacts(profile);
    return (row: RecipientRow, step: number, pitch: FollowUpTarget) => {
      const { nights } = calendars.get(row.campaignId)!;
      const openDates = bookingReminderLine(nights.slice(0, 6));
      const template = step === 1
        ? savedTemplate?.bodyTemplate ?? starterPitchTemplates[1].bodyTemplate
        : BOOKING_FINAL_FOLLOW_UP_TEMPLATE;
      // Remove only a standalone heading and its empty template slot. Do
      // not strip dates or a person's own words from a prepared message.
      const withoutEmptySlot = openDates ? template : template.replace(
        /^[ \t]*(?:open dates we can offer|(?:a date|dates) to discuss)(?:[ \t]+in[ \t]+{{\s*market\s*}})?[ \t:.,?!–—-]*(?:\r?\n[ \t]*)*{{\s*openDates\s*}}[ \t]*(?=\r?$)/gim, "");
      const { subjectTemplate, bodyTemplate } = splitPitchTemplate("pitch_followup", withoutEmptySlot);
      const values = {
        artistName: artist.name,
        contactName: row.contact?.fullName ?? "",
        prospectName: row.prospect.name,
        market: [row.prospect.city, row.prospect.region, row.prospect.country].filter(Boolean).join(", "),
        bookingPitch: profile?.bookingPitch ?? "",
        pressKitUrl: profile?.pressKitUrl ?? "",
        ...facts, openDates
      };
      const { address, threadId } = pitch;
      return {
        to: address,
        subject: renderBookingPitchText(subjectTemplate, values),
        body: renderBookingPitchText(bodyTemplate, values),
        ...(threadId ? { threadId } : {})
      };
    };
  }

  private dateCheck(row: RecipientRow, artistId: string, calendars: Awaited<ReturnType<typeof reminderDates>>, pending: boolean) {
    const current = calendars.get(row.campaignId);
    const start = current?.start ?? null;
    const end = current?.end ?? null;
    if (!pending) return current?.issue ? { start, end, issue: current.issue, approvalId: null } : null;
    for (const delivery of row.deliveries) {
      const { approval } = delivery;
      if (delivery.artistId !== artistId || approval.artistId !== artistId || delivery.status !== "pending" ||
          !OPEN_APPROVAL_STATUSES.some(status => status === approval.status) || !isFollowUpPayload(approval.payload)) continue;
      const parsed = outboundEmailBatchPayloadSchema.safeParse(approval.payload);
      if (!parsed.success || parsed.data.followUp?.campaignId !== row.campaignId ||
          !parsed.data.followUp.recipients.some(item => item.recipientId === row.id)) continue;
      if (!currentReminder(parsed.data.followUp.calendar, current, parsed.data.drafts.map(d => d.message))) {
        return { start, end, issue: "The saved reminder needs a fresh date check.", approvalId: delivery.approvalId };
      }
    }
    return null;
  }

  private pendingPreview(row: RecipientRow, artistId: string, pitch: FollowUpTarget) {
    // A single-recipient button must never authorize other messages in a batch.
    for (const delivery of row.deliveries) {
      const { approval } = delivery;
      if (delivery.artistId !== artistId || approval.artistId !== artistId || delivery.status !== "pending" ||
          (approval.status !== "pending" && approval.status !== "proposed") ||
          (approval.actionType !== "outbound_email_batch" && approval.actionType !== "outbound_email_send_batch")) continue;
      const parsed = outboundEmailBatchPayloadSchema.safeParse(approval.payload);
      if (!parsed.success) continue;
      const { followUp, drafts } = parsed.data;
      if (followUp?.campaignId !== row.campaignId || drafts.length !== 1 ||
          followUp.recipients.length !== 1 || followUp.recipients[0]?.recipientId !== row.id) continue;
      const { to, subject, body, threadId } = drafts[0]!.message;
      if (to.trim().toLowerCase() !== pitch.address.toLowerCase() || threadId !== pitch.threadId) continue;
      return { to, subject, body, approvalId: delivery.approvalId };
    }
  }

  /** Read-only Duder history. A mailbox-wide timestamp cannot prove a thread was checked. */
  async askPitches(artistId: string, now: Date, operatorId: string, options: AskOptions) {
    const db = this.prisma.client as unknown as Prisma.TransactionClient;
    const filter: Prisma.BookingCampaignRecipientWhereInput = "cutoff" in options
      ? { deliveries: { some: { artistId, status: "sent", sentAt: { lte: options.cutoff } } } }
      : { OR: [
          { prospect: { name: { contains: options.search, mode: "insensitive" } } },
          { opportunityId: { in: options.opportunities } },
          { prospect: { opportunityId: { in: options.opportunities } } }
        ] };
    const [rows, optOuts, sender, sync] = await Promise.all([
      this.rows(db, artistId, filter, true),
      db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } }),
      selectedGmailTracking(db, artistId, operatorId), replyCheck(db, artistId)
    ]);
    const limited = rows.length > ASK_LIMIT || rows.some(row => row.deliveries.length > DELIVERY_LIMIT);
    const blocked = await doNotContactRecipients(db, artistId, rows.map(row => row.id));
    const page = rows.slice(0, ASK_LIMIT);
    const calendars = await reminderDates(db, artistId, now, page, page.some(row => row.deliveries.some(d => d.status === "pending")));
    const pitches = page.flatMap(row => {
      const opportunityId = row.opportunityId ?? row.prospect.opportunityId;
      if ("search" in options && row.prospect.name.trim().toLowerCase() !== options.search.toLowerCase() &&
          !(opportunityId && options.opportunities.includes(opportunityId))) return [];
      const decision = this.decide(row, optOuts, blocked, now, sender);
      if (!decision.due && !["not_due", "approval_pending", "reply_tracking_unavailable", "sender_mismatch"].includes(decision.reason)) return [];
      const receipt = askReceipt(row, sync, artistId, optOuts, sender);
      if (!receipt || receipt.latest > now || ("cutoff" in options && receipt.latest > options.cutoff)) return [];
      // Existing single-recipient work remains reviewable when new drafting
      // is blocked by a sync gap or the campaign's delivery mode.
      const reviewable = !decision.due && decision.reason === "approval_pending" && receipt.canReview;
      const dateIssue = (reviewable || (decision.due && receipt.canPrepare))
        ? this.dateCheck(row, artistId, calendars, reviewable)?.issue : undefined;
      const pending = reviewable && !dateIssue ? this.pendingPreview(row, artistId, decision.pitch) : null;
      return [{
        recipientId: row.id, campaignName: row.campaign.name, prospectName: row.prospect.name,
        sentAt: receipt.latest, notice: receipt.notice, dateIssue, due: decision.due && receipt.canPrepare && !limited && !noReminderDates(row.campaign, calendars),
        approvalId: pending && pending.to.trim().toLowerCase() === row.contact?.email?.trim().toLowerCase() ? pending.approvalId : null
      }];
    });
    return { pitches, limited };
  }

  /** Every pitched recipient with its follow-up state; nothing is written. */
  async list(artistId: string, now = new Date(), operatorId?: string | null, previews = false): Promise<FollowUpRow[]> {
    const db = this.prisma.client as unknown as Prisma.TransactionClient;
    const [rows, optOuts, sender] = await Promise.all([
      this.rows(db, artistId, previews ? { contact: { artistId } } : {}),
      this.prisma.client.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } }),
      selectedGmailTracking(this.prisma.client, artistId, operatorId)
    ]);
    const doNotContact = await doNotContactRecipients(db, artistId, rows.map((row) => row.id));
    const decisions = rows.map((row) => ({ row, decision: this.decide(row, optOuts, doNotContact, now, sender) }));
    const eligible = decisions.filter(({ decision }) => decision.due || decision.reason === "approval_pending");
    const calendars = await reminderDates(db, artistId, now, eligible.map(item => item.row),
      previews || eligible.some(item => !item.decision.due));
    const render = previews && eligible.some(item => item.decision.due)
      ? await this.draftRenderer(db, artistId, calendars) : null;
    return decisions.map(({ row, decision: initial }) => {
      const dateCheck = initial.due || initial.reason === "approval_pending"
        ? this.dateCheck(row, artistId, calendars, !initial.due) : null;
      const decision = dateCheck ? { due: false as const, reason: "check_dates" as const } : initial;
      const preview = decision.due && render
        ? { ...render(row, decision.step, decision.pitch), approvalId: null }
        : previews && !decision.due && decision.reason === "approval_pending" ? this.pendingPreview(row, artistId, decision.pitch) : undefined;
      return {
        ...(dateCheck && { dateCheck }),
        ...(preview ? { preview } : {}),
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

  private async recordApproval(
    tx: Prisma.TransactionClient, artistId: string, spec: ApprovalCreateSpec,
    campaignId: string, step: number, recipientIds: string[], collectCreatedIds?: string[]
  ) {
    const [approval] = await this.approvals.createMany(artistId, [spec], {
      tx, ...(collectCreatedIds ? { collectCreatedIds } : {})
    });
    if (!approval) throw new ConflictException("Follow-up approval could not be prepared");
    await tx.bookingCampaignDelivery.createMany({
      data: recipientIds.map((recipientId) => ({ artistId, approvalId: approval.id, recipientId, status: BookingCampaignDeliveryStatus.pending }))
    });
    await tx.auditEvent.create({
      data: {
        artistId, aggregateType: "BookingCampaign", aggregateId: campaignId, action: "booking_campaign.follow_up_prepared",
        actorLabel: spec.proposedBy ?? null, actorOperatorId: spec.actorOperatorId ?? null,
        metadata: { approvalId: approval.id, step, recipientCount: recipientIds.length }
      }
    });
    return { approval, step, recipientIds };
  }

  private async remainingScheduledDrafts(tx: Prisma.TransactionClient, artistId: string, now: Date) {
    const settings = await tx.bookingAgentSettings.findUnique({
      where: { artistId }, select: { timeZone: true, quietHoursStart: true, quietHoursEnd: true, dailySendCap: true }
    }) ?? defaultBookingAgentSettings;
    const local = instantToDateTimeLocal(now, settings.timeZone);
    if (!local.ok) return 0;
    const hour = Number(local.value.slice(11, 13));
    if (hour < settings.quietHoursStart || hour >= settings.quietHoursEnd || settings.dailySendCap === 0) return 0;
    const midnight = dateTimeLocalToIso(`${local.value.slice(0, 10)}T00:00`, settings.timeZone);
    if (!midnight.ok) return 0;
    const startOfDay = new Date(midnight.value);
    const [drafts, sent] = await Promise.all([
      tx.approvalRequest.count({ where: { artistId, sourceKey: { startsWith: SCHEDULED_SOURCE_PREFIX }, createdAt: { gte: startOfDay } } }),
      tx.bookingCampaignDelivery.count({ where: { artistId, status: BookingCampaignDeliveryStatus.sent, sentAt: { gte: startOfDay } } })
    ]);
    return Math.max(0, settings.dailySendCap - drafts - sent);
  }

  /** Queue drafts only, using sent pitches that the reply worker just checked. */
  async prepareScheduled(artistId: string, checked: readonly CheckedCampaignPitch[], now = new Date()) {
    const checkedById = new Map(checked.map((pitch) => [pitch.deliveryId, pitch]));
    return this.prisma.client.$transaction(async (tx) => {
      // A reply can remove the last checked thread. Stops also apply outside drafting hours.
      const optOuts = await tx.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } });
      await cancelStoppedDrafts(tx, artistId, { scan: optOuts });
      if (!checked.length) return { approvals: [], prepared: 0 };
      const limit = await this.remainingScheduledDrafts(tx, artistId, now);
      if (!limit) return { approvals: [], prepared: 0 };
      const [artist, rows] = await Promise.all([
        tx.artist.findUniqueOrThrow({ where: { id: artistId }, select: { name: true, followUpFirstDays: true, followUpSecondDays: true } }),
        this.rows(tx, artistId, {
          status: BookingCampaignRecipientStatus.sent, manualSendReportedAt: null, followUpDueAt: { lte: now },
          campaign: { status: { not: BookingCampaignStatus.closed } },
          contact: { artistId },
          deliveries: { some: { artistId, id: { in: [...checkedById.keys()] }, status: BookingCampaignDeliveryStatus.sent } }
        })
      ]);
      const cadence = parseBookingFollowUpCadence({ firstDays: artist.followUpFirstDays, secondDays: artist.followUpSecondDays });
      const doNotContact = await doNotContactRecipients(tx, artistId, rows.map((row) => row.id));
      const candidates = rows.flatMap((row) => {
        const decision = this.decide(row, optOuts, doNotContact, now);
        if (!decision.due) return [];
        const firstPitch = originalTrackedPitch(row.deliveries, artistId, row.campaign.id, row.id);
        if (!firstPitch || firstPitch.address.toLowerCase() !== row.contact?.email?.trim().toLowerCase()) return [];
        const pitch = checkedById.get(firstPitch.id);
        if (!pitch || scheduledCampaignFollowUpDueAt(decision.step, firstPitch.sentAt, cadence) > now) return [];
        return [{
          row, step: decision.step, pitch, address: firstPitch.address, threadId: firstPitch.threadId, sentAt: firstPitch.sentAt,
          sourceKey: `${SCHEDULED_SOURCE_PREFIX}${row.id}:${decision.step}`
        }];
      });
      if (!candidates.length) return { approvals: [], prepared: 0 };
      const existing = await tx.approvalRequest.findMany({
        where: { artistId, sourceKey: { in: candidates.map(({ sourceKey }) => sourceKey) } }, select: { sourceKey: true }
      });
      const used = new Set(existing.map(({ sourceKey }) => sourceKey));
      const available = candidates.filter(item => !used.has(item.sourceKey));
      const calendars = await reminderDates(tx, artistId, now, available.map(item => item.row));
      const eligible = available.filter(item => !noReminderDates(item.row.campaign, calendars));
      const approvals = [];
      for (const { row, step, pitch, address, threadId, sentAt, sourceKey } of eligible.slice(0, limit)) {
        const { campaign, prospect, contact } = row;
        const subject = /^re:/i.test(pitch.subject.trim()) ? pitch.subject.trim() : `Re: ${pitch.subject.trim()}`;
        const greeting = contact?.fullName.trim() ? `Hi ${contact.fullName.trim()},` : "Hi,";
        const copy = step === 1
          ? `Just checking whether ${artist.name} might fit an upcoming night at ${prospect.name}. Happy to send dates if helpful.`
          : "One last note about our booking inquiry. If the timing is off, no need to reply.";
        const recipientIds = [row.id];
        approvals.push(await this.recordApproval(tx, artistId, {
          title: `Draft follow-up ${step} to ${prospect.name}`,
          actionType: "outbound_email_batch",
          payload: {
            drafts: [{ message: { to: address, subject, body: `${greeting}\n\n${copy}\n\nThanks,\n${artist.name}`, threadId, inReplyTo: pitch.inReplyTo } }],
            followUp: {
              campaignId: campaign.id, step, deliveryMode: BookingCampaignDeliveryMode.draft_only,
              ...(calendars.has(campaign.id) && { calendar: { ...calendars.get(campaign.id)!, nights: [] } }),
              scheduledPitchSentAt: sentAt.toISOString(), ...(pitch.mailboxId ? { scheduledMailboxId: pitch.mailboxId } : {}),
              recipients: [{ recipientId: row.id }]
            }
          },
          sourceKey, proposedBy: SCHEDULED_ACTOR, status: ApprovalStatus.pending
        }, campaign.id, step, recipientIds));
      }
      // The Approval Center is the destination. A background draft does not
      // enqueue external approval notifications.
      return { approvals, prepared: approvals.length };
    }, { isolationLevel: "Serializable" });
  }

  /**
   * Keep drafts independent per venue. Send batches still require review as a whole.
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
      const [rows, optOuts, sender, sync] = await Promise.all([
        this.rows(tx, artistId, where, Boolean(input.draftOnly)),
        tx.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } }),
        actorOperatorId ? selectedGmailTracking(tx, artistId, actorOperatorId) : undefined,
        input.draftOnly ? replyCheck(tx, artistId) : null
      ]);
      if (input.draftOnly && rows.length > ASK_LIMIT) throw new BadRequestException("Choose specific follow-ups to review.");
      const doNotContact = await doNotContactRecipients(tx, artistId, rows.map((row) => row.id));
      const candidates = rows.flatMap((row) => {
        if (input.draftOnly && !askReceipt(row, sync, artistId, optOuts, sender)?.canPrepare) return [];
        const decision = this.decide(row, optOuts, doNotContact, now, sender);
        return decision.due ? [{ row, step: decision.step, pitch: decision.pitch }] : [];
      });
      const calendars = await reminderDates(tx, artistId, now, candidates.map(item => item.row), true);
      const due = candidates.filter(item => !noReminderDates(item.row.campaign, calendars));
      if (input.recipientIds && due.length !== candidates.length) {
        throw new BadRequestException("Check campaign dates and the band calendar before preparing a follow-up.");
      }
      if (input.recipientIds && due.length !== new Set(input.recipientIds).size) {
        throw new BadRequestException("Choose recipients whose follow-up is due");
      }
      if (!due.length) return { approvals: [], prepared: 0 };

      const render = await this.draftRenderer(tx, artistId, calendars);
      const groups = new Map<string, { row: RecipientRow; step: number; pitch: FollowUpTarget }[]>();
      for (const item of due) {
        const key = `${item.row.campaignId}:${item.step}`;
        groups.set(key, [...(groups.get(key) ?? []), item]);
      }

      const approvals = [];
      for (const items of groups.values()) {
        const sendOnExecution = items[0]!.row.campaign.deliveryMode === BookingCampaignDeliveryMode.send_on_execution;
        const batchSize = sendOnExecution ? BOOKING_FOLLOW_UP_BATCH_LIMIT : 1;
        for (let start = 0; start < items.length; start += batchSize) {
          const batch = items.slice(start, start + batchSize);
          const { campaign } = batch[0]!.row;
          const step = batch[0]!.step;
          const drafts = batch.map(({ row, pitch }) => ({ message: render(row, step, pitch) }));
          const { start: windowStart, end, nights } = calendars.get(campaign.id)!;
          const calendar = { start: windowStart, end, nights: nights.slice(0, 6) };
          const line = bookingReminderLine(calendar.nights);
          const listsDates = line && drafts.some(({ message }) => message.subject.includes(line) || message.body.includes(line));
          const actionType = sendOnExecution ? "outbound_email_send_batch" : "outbound_email_batch";
          const payload = {
            drafts,
            followUp: {
              campaignId: campaign.id,
              step,
              deliveryMode: campaign.deliveryMode,
              calendar: listsDates ? calendar : { ...calendar, nights: [] },
              recipients: batch.map(({ row }) => ({ recipientId: row.id }))
            }
          };
          // A manual retry after rejection or expiry needs a fresh review.
          // Scheduled requests retain their once-per-recipient, once-per-step key.
          const retiredIds = new Set(batch.flatMap(({ row }) => row.deliveries
            .filter(d => d.artistId === artistId && d.approval.artistId === artistId &&
              (d.approval.status === ApprovalStatus.rejected || d.approval.status === ApprovalStatus.expired) &&
              isFollowUpPayload(d.approval.payload))
            .map(d => d.approvalId)));
          // Preserve the existing fingerprint field for previously rejected approvals.
          const identity = { actionType, payload, ...(retiredIds.size && { rejected: [...retiredIds].sort() }) };
          const fingerprint = createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 32);
          approvals.push(await this.recordApproval(tx, artistId, {
            title: sendOnExecution ? `Send follow-up ${step} to ${batch.length} venue(s) - ${campaign.name}`
              : `Draft follow-up ${step} to ${batch[0]!.row.prospect.name}`,
            actionType,
            payload,
            sourceKey: `${manualFollowUpPrefix(campaign.id, step)}${fingerprint}`,
            proposedBy: actorLabel,
            status: ApprovalStatus.pending,
            actorOperatorId
          }, campaign.id, step, batch.map(({ row }) => row.id), createdApprovalIds));
        }
      }
      return { approvals, prepared: due.length };
    }, { isolationLevel: "Serializable" });
    this.approvals.notifyCreatedApprovals(artistId, createdApprovalIds);
    return result;
  }
}
