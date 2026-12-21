import { BadRequestException } from "@nestjs/common";
import { followUpDecision, isBookingOptedOut, outboundEmailBatchPayloadSchema, type FollowUpStopReason } from "@storyboard/shared";
import { z } from "zod";
import { BookingCampaignDeliveryStatus } from "../generated/prisma/enums";
import type { Prisma } from "../generated/prisma/client";
import { canFollowUpWithGmail, savedGmailReplyTracking } from "./gmail-reply-tracking";
import type { GmailReplyTracking } from "../integrations/adapters/adapter.types";
import { doNotContactRecipients } from "./venue-do-not-contact";

export function isFollowUpPayload(payload: unknown) {
  return Boolean(payload && typeof payload === "object" && !Array.isArray(payload) && "followUp" in payload);
}

export const campaignPitchDeliverySelect = {
  id: true, artistId: true, recipientId: true, status: true, providerThreadId: true, sentAt: true,
  approval: { select: { artistId: true, actionType: true, status: true, payload: true, executionAttemptedAt: true } }
} satisfies Prisma.BookingCampaignDeliverySelect;

type CampaignPitchDelivery = Prisma.BookingCampaignDeliveryGetPayload<{ select: typeof campaignPitchDeliverySelect }>;

/** Use the address that was reviewed and sent at the matching position in the original campaign approval. */
export function originalTrackedPitch(deliveries: CampaignPitchDelivery[], artistId: string, campaignId: string, recipientId: string) {
  const sent = deliveries.findLast((delivery) => delivery.artistId === artistId && delivery.recipientId === recipientId &&
    delivery.status === BookingCampaignDeliveryStatus.sent && delivery.sentAt && !isFollowUpPayload(delivery.approval.payload));
  if (savedGmailReplyTracking(sent?.approval.payload)?.kind === "manual") return null;
  if (!sent?.sentAt || !sent.providerThreadId || sent.approval.artistId !== artistId ||
      sent.approval.actionType !== "outbound_email_send_batch") return null;
  const parsed = outboundEmailBatchPayloadSchema.safeParse(sent.approval.payload);
  if (!parsed.success) return null;
  const { campaign, drafts } = parsed.data;
  if (campaign?.campaignId !== campaignId || campaign.recipients.length !== drafts.length) return null;
  const index = campaign.recipients.findIndex((entry) => entry.recipientId === recipientId);
  if (index < 0 || index !== campaign.recipients.findLastIndex((entry) => entry.recipientId === recipientId)) return null;
  const address = drafts[index]!.message.to.trim();
  if (!z.email().safeParse(address).success) return null;
  return { id: sent.id, sentAt: sent.sentAt, threadId: sent.providerThreadId, address };
}

/** Delivery states where the provider may or may not have acted. */
export const UNCONFIRMED_DELIVERY_STATUSES = [BookingCampaignDeliveryStatus.unknown, BookingCampaignDeliveryStatus.sending];

/**
 * A follow-up delivery whose outcome is not confirmed: the provider result was
 * unknown, a send was interrupted mid-way, or its approval was claimed for
 * execution but never finished (so a draft or send may have happened).
 */
export function isUnconfirmedFollowUpDelivery(delivery: {
  status: string;
  approval: { payload: unknown; executionAttemptedAt: Date | null; status: string };
}) {
  if (!isFollowUpPayload(delivery.approval.payload)) return false;
  if ((UNCONFIRMED_DELIVERY_STATUSES as string[]).includes(delivery.status)) return true;
  return delivery.status === BookingCampaignDeliveryStatus.pending &&
    delivery.approval.executionAttemptedAt !== null && delivery.approval.status !== "executed";
}

/**
 * The stage of the opportunity a recipient's follow-ups move, read now.
 * Mirrors where stage signals are applied: the recipient's opportunity, else the prospect's.
 */
export async function currentStages(
  db: Pick<Prisma.TransactionClient, "bookingOpportunity">,
  artistId: string,
  rows: { id: string; opportunityId: string | null; prospect: { opportunityId: string | null } }[]
) {
  const ids = [...new Set(rows.flatMap((row) => row.opportunityId ?? row.prospect.opportunityId ?? []))];
  const stages = new Map(
    (ids.length ? await db.bookingOpportunity.findMany({ where: { artistId, id: { in: ids } }, select: { id: true, stage: true } }) : [])
      .map((opportunity) => [opportunity.id, opportunity.stage as string])
  );
  return new Map(rows.map((row) => [row.id, stages.get(row.opportunityId ?? row.prospect.opportunityId ?? "") ?? null]));
}

type ExecutionStopReason = FollowUpStopReason | "stale" | "missing" | "pitch_recipient_changed" | "reply_tracking_unavailable";

const REASON_TEXT: Record<ExecutionStopReason, string> = {
  replied: "a venue replied",
  closed_out: "a venue declined or was booked",
  not_pitched: "the pitch is no longer sent",
  pipeline_moved_on: "the booking moved past outreach",
  sequence_complete: "all follow-ups were already sent",
  no_email: "a venue has no contact email",
  opted_out: "a venue opted out",
  do_not_contact: "a venue is marked do not contact",
  delivery_unconfirmed: "an earlier follow-up may or may not have gone out",
  not_due: "a follow-up is not due",
  approval_pending: "another follow-up is pending",
  stale: "another follow-up came first",
  missing: "a venue is no longer in the campaign",
  reply_tracking_unavailable: "the sender does not match the original mailbox or requires a manual reply check",
  pitch_recipient_changed: "the original pitch recipient has changed"
};

/** Pin recipient links first, then their current addresses through claim commit.
 * Sorted locks avoid opposing batch orders. Never hold them during provider I/O. */
export async function lockBookingRecipients(tx: Prisma.TransactionClient, artistId: string, ids: string[]) {
  const recipients = await tx.$queryRaw<{ contactId: string | null }[]>`
    SELECT r."contactId" FROM "BookingCampaignRecipient" r
    JOIN "BookingCampaign" c ON c.id = r."campaignId"
    WHERE c."artistId" = ${artistId} AND r.id = ANY(${ids}::text[])
    ORDER BY r.id FOR UPDATE OF r`;
  const contacts = recipients.flatMap(r => r.contactId ? [r.contactId] : []);
  if (contacts.length) await tx.$queryRaw`
    SELECT id FROM "Contact" WHERE "artistId" = ${artistId} AND id = ANY(${contacts}::text[])
    ORDER BY id FOR SHARE`;
}

/**
 * Execute-time recheck of the whole stop list, read inside the caller's
 * transaction with the recipient rows locked so a reply or opt-out recorded at
 * the same moment cannot slip between this check and the claim. Throws before
 * any provider call, so the approval stays unclaimed and nothing is sent.
 */
export async function assertFollowUpStillAllowed(
  tx: Prisma.TransactionClient,
  artistId: string,
  approvalId: string,
  followUp: { campaignId: string; step: number; scheduledPitchSentAt?: string | undefined; recipients: { recipientId: string }[] },
  messages: { to: string; threadId?: string | undefined }[],
  now: Date,
  tracking?: GmailReplyTracking,
  checkedMailboxId?: string
) {
  const ids = followUp.recipients.map((row) => row.recipientId);
  if (new Set(ids).size !== ids.length) throw new BadRequestException("Follow-up approval contains duplicate recipients");
  if (messages.length !== ids.length) throw new BadRequestException("Follow-up approval does not match its recipients");
  await lockBookingRecipients(tx, artistId, ids);
  const [rows, optOuts, ownDeliveries, unconfirmed, sentPitches] = await Promise.all([
    tx.bookingCampaignRecipient.findMany({
      where: { id: { in: ids }, campaignId: followUp.campaignId, campaign: { artistId }, prospect: { artistId } },
      include: {
        contact: { select: { artistId: true, email: true } }, prospect: { select: { opportunityId: true } },
        campaign: { select: { status: true } },
        replies: { where: { artistId }, take: 1, select: { id: true } }
      }
    }),
    tx.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } }),
    tx.bookingCampaignDelivery.findMany({ where: { artistId, approvalId, recipientId: { in: ids } }, select: { recipientId: true, status: true } }),
    tx.bookingCampaignDelivery.findMany({
      where: {
        artistId, recipientId: { in: ids }, approvalId: { not: approvalId },
        OR: [{ status: { in: UNCONFIRMED_DELIVERY_STATUSES } }, { status: BookingCampaignDeliveryStatus.pending, approval: { executionAttemptedAt: { not: null } } }]
      },
      select: { recipientId: true, status: true, approval: { select: { payload: true, executionAttemptedAt: true, status: true } } }
    }),
    tx.bookingCampaignDelivery.findMany({
      where: { artistId, recipientId: { in: ids }, status: { in: [BookingCampaignDeliveryStatus.sent, BookingCampaignDeliveryStatus.drafted] } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: campaignPitchDeliverySelect
    })
  ]);
  const stages = await currentStages(tx, artistId, rows);
  const doNotContact = await doNotContactRecipients(tx, artistId, ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const unconfirmedIds = new Set(unconfirmed.filter(isUnconfirmedFollowUpDelivery).map((row) => row.recipientId));
  const pending = new Set(ownDeliveries.filter((row) => row.status === BookingCampaignDeliveryStatus.pending).map((row) => row.recipientId));
  const blocked: string[] = [];
  ids.forEach((recipientId, index) => {
    const row = byId.get(recipientId);
    const to = messages[index]!.to;
    let reason: ExecutionStopReason | null = null;
    if (!row) reason = "missing";
    else if (row.manualSendReportedAt || row.followUpCount !== followUp.step - 1 || !pending.has(recipientId)) reason = "stale";
    else if (row.replies.length) reason = "replied";
    else {
      const original = sentPitches.findLast((pitch) => pitch.recipientId === recipientId && !isFollowUpPayload(pitch.approval.payload));
      if (original && !canFollowUpWithGmail(original.approval.payload, tracking, checkedMailboxId)) reason = "reply_tracking_unavailable";
    }
    if (reason) { blocked.push(REASON_TEXT[reason]); return; }
    if (!row) return;
    if (row.campaign.status === "closed") reason = "closed_out";
    else {
      // Both the address on file now and the address this approval would use.
      const decision = followUpDecision({
        status: row.status,
        followUpCount: row.followUpCount,
        followUpDueAt: row.followUpDueAt,
        contactEmail: row.contact?.email ?? null,
        optedOut: [row.contact?.email, to].some((email) => Boolean(email && isBookingOptedOut(email, optOuts))),
        doNotContact: doNotContact.has(recipientId),
        pendingFollowUpApproval: false,
        unconfirmedFollowUp: unconfirmedIds.has(recipientId),
        opportunityStage: stages.get(recipientId) ?? null
      }, now);
      if (!decision.due) reason = decision.reason;
      else if (row.contact?.artistId !== artistId || row.contact.email?.trim().toLowerCase() !== to.trim().toLowerCase())
        reason = "pitch_recipient_changed";
      else if (followUp.scheduledPitchSentAt) {
        const pitch = originalTrackedPitch(sentPitches, artistId, followUp.campaignId, recipientId);
        const address = pitch?.address.toLowerCase();
        if (!pitch || pitch.sentAt.getTime() !== Date.parse(followUp.scheduledPitchSentAt) || pitch.threadId !== messages[index]!.threadId ||
            address !== to.trim().toLowerCase()) reason = "pitch_recipient_changed";
      }
    }
    if (reason) blocked.push(REASON_TEXT[reason]);
  });
  if (blocked.length) {
    throw new BadRequestException(
      `These follow-ups are no longer allowed (${[...new Set(blocked)].join("; ")}). Nothing was sent.`
    );
  }
}
