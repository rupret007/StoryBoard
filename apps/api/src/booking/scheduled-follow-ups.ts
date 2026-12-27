import { isBookingOptedOut, outboundEmailBatchPayloadSchema, type BookingOptOut } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

export const SCHEDULED_SOURCE_PREFIX = "campaign_follow_up_schedule:";
export const SCHEDULED_ACTOR = "campaign follow-up scheduler";

/** Retire only unclaimed scheduler drafts. Retain their source keys and delivery links for retries and history. */
export async function cancelStoppedDrafts(
  tx: Prisma.TransactionClient, artistId: string, optOuts: readonly BookingOptOut[], recipientId?: string
) {
  const open = {
    artistId, actionType: "outbound_email_batch", proposedBy: SCHEDULED_ACTOR,
    sourceKey: { startsWith: SCHEDULED_SOURCE_PREFIX }, status: { in: ["pending", "approved"] },
    executionAttemptedAt: null, executionClaimId: null, executionState: "none"
  } satisfies Prisma.ApprovalRequestWhereInput;
  const waiting = { artistId, status: "pending", approval: open } satisfies Prisma.BookingCampaignDeliveryWhereInput;
  const rows = await tx.bookingCampaignRecipient.findMany({
    where: {
      ...(recipientId && { id: recipientId }), campaign: { artistId }, prospect: { artistId },
      deliveries: { some: waiting }
    },
    select: {
      id: true, campaignId: true, status: true, followUpTaskId: true,
      replies: { where: { artistId }, take: 1, select: { id: true } },
      contact: { where: { artistId }, select: { email: true } },
      deliveries: { where: waiting, select: { approval: { select: { id: true, sourceKey: true, payload: true } } } }
    }
  });
  for (const row of rows) {
    for (const { approval } of row.deliveries) {
      const parsed = outboundEmailBatchPayloadSchema.safeParse(approval.payload);
      if (!parsed.success) continue;
      const { followUp, drafts } = parsed.data;
      if (!followUp?.scheduledPitchSentAt || followUp.campaignId !== row.campaignId ||
          followUp.recipients.length !== 1 || followUp.recipients[0]?.recipientId !== row.id || drafts.length !== 1 ||
          approval.sourceKey !== `${SCHEDULED_SOURCE_PREFIX}${row.id}:${followUp.step}`) continue;
      const reason = [drafts[0]!.message.to, row.contact?.email].some(email => email && isBookingOptedOut(email, optOuts))
        ? "opted_out" : row.status === "declined" ? "declined"
        : row.status === "replied" || row.replies.length ? "replied" : null;
      if (!reason) continue;
      const expired = await tx.approvalRequest.updateMany({
        where: { ...open, id: approval.id, sourceKey: approval.sourceKey }, data: { status: "expired" }
      });
      if (!expired.count) continue;
      await tx.bookingCampaignRecipient.updateMany({
        where: { id: row.id, campaign: { artistId }, followUpCount: followUp.step - 1 },
        data: { followUpDueAt: null }
      });
      if (row.followUpTaskId) await tx.task.updateMany({
        where: { id: row.followUpTaskId, artistId, status: { not: "done" } }, data: { status: "done" }
      });
      await tx.auditEvent.create({ data: {
        artistId, aggregateType: "BookingCampaignRecipient", aggregateId: row.id,
        action: "booking_campaign.follow_up_cancelled", actorLabel: SCHEDULED_ACTOR,
        metadata: { approvalId: approval.id, step: followUp.step, reason }
      } });
    }
  }
}
