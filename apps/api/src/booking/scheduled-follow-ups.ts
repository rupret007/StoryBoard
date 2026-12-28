import { hasMovedPastOutreach, isBookingOptedOut, outboundEmailBatchPayloadSchema, type BookingOptOut } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { currentStages } from "./follow-up-guard";
import type { StageSignalActor } from "./stage-automation";
import { doNotContactRecipients } from "./venue-do-not-contact";

export const SCHEDULED_SOURCE_PREFIX = "campaign_follow_up_schedule:";
export const SCHEDULED_ACTOR = "campaign follow-up scheduler";

const MANUAL_SOURCE_PREFIX = "booking_follow_up_v1:";

export function manualFollowUpPrefix(campaignId: string, step: number) {
  return `${MANUAL_SOURCE_PREFIX}${encodeURIComponent(campaignId)}:${step}:`;
}

export function followUpDraftWhere(artistId: string) {
  return {
    artistId, actionType: "outbound_email_batch",
    OR: [
      { proposedBy: SCHEDULED_ACTOR, sourceKey: { startsWith: SCHEDULED_SOURCE_PREFIX } },
      { sourceKey: { startsWith: MANUAL_SOURCE_PREFIX } }
    ]
  } satisfies Prisma.ApprovalRequestWhereInput;
}

/** Retire only unclaimed follow-up drafts. Retain their source keys and delivery links for retries and history. */
export async function cancelStoppedDrafts(
  tx: Prisma.TransactionClient, artistId: string,
  stop: { recipientIds: string[] } | { optOut: BookingOptOut } | { scan: readonly BookingOptOut[] },
  actor?: StageSignalActor
) {
  const optOuts = "scan" in stop ? stop.scan : "optOut" in stop ? [stop.optOut] : [];
  const open = {
    ...followUpDraftWhere(artistId), status: { in: ["pending", "approved"] },
    executionAttemptedAt: null, executionClaimId: null, executionState: "none"
  } satisfies Prisma.ApprovalRequestWhereInput;
  const waiting = { artistId, status: "pending", approval: open } satisfies Prisma.BookingCampaignDeliveryWhereInput;
  const rows = await tx.bookingCampaignRecipient.findMany({
    where: {
      campaign: { artistId }, prospect: { artistId },
      ...("recipientIds" in stop && { id: { in: stop.recipientIds } }),
      OR: [
        { deliveries: { some: waiting } },
        // At recording time the first reminder may still be days away.
        ...("scan" in stop ? [] : [{
          ...("optOut" in stop && { status: { in: ["sent" as const, "drafted" as const] } }),
          OR: [{ followUpDueAt: { not: null } }, { followUpTask: { artistId, status: { not: "done" as const } } }]
        }])
      ]
    },
    orderBy: { id: "asc" }, // Match the recipient lock order in finalizeFollowUps.
    select: {
      id: true, campaignId: true, status: true, opportunityId: true,
      prospect: { select: { opportunityId: true } },
      replies: { where: { artistId }, take: 1, select: { id: true } },
      contact: { where: { artistId }, select: { email: true } },
      deliveries: { where: waiting, select: { approval: { select: { id: true, sourceKey: true, payload: true } } } }
    }
  });
  // The worker also catches changes made outside the campaign, using the
  // same opportunity and venue links checked when a draft is claimed.
  const stages = "scan" in stop ? await currentStages(tx, artistId, rows) : null;
  const blocked = "scan" in stop ? await doNotContactRecipients(tx, artistId, rows.map(row => row.id)) : null;
  for (const row of rows) {
    const email = row.contact?.email;
    const reason = email && isBookingOptedOut(email, optOuts) ? "opted_out"
      : row.status === "declined" || row.status === "booked" ? row.status
      : row.status === "replied" || row.replies.length ? "replied"
      : blocked?.has(row.id) ? "do_not_contact"
      : hasMovedPastOutreach(stages?.get(row.id)) ? "pipeline_moved_on" : null;
    let stopped = Boolean(reason);
    for (const { approval } of row.deliveries) {
      const parsed = outboundEmailBatchPayloadSchema.safeParse(approval.payload);
      if (!parsed.success) continue;
      const { followUp, drafts } = parsed.data;
      if (followUp?.deliveryMode !== "draft_only" || followUp.campaignId !== row.campaignId ||
          followUp.recipients.length !== drafts.length) continue;
      const index = followUp.recipients.findIndex(item => item.recipientId === row.id);
      if (index < 0) continue;
      // Older manual approvals can contain multiple venues. Never change a
      // reviewed payload in place. Expire it and let unaffected venues re-prepare.
      const manual = approval.sourceKey?.startsWith(manualFollowUpPrefix(row.campaignId, followUp.step));
      if (!manual && (!followUp.scheduledPitchSentAt || drafts.length !== 1 ||
          approval.sourceKey !== `${SCHEDULED_SOURCE_PREFIX}${row.id}:${followUp.step}`)) continue;
      const draftReason = isBookingOptedOut(drafts[index]!.message.to, optOuts) ? "opted_out" : reason;
      if (!draftReason) continue;
      const expired = await tx.approvalRequest.updateMany({
        where: { ...open, id: approval.id, sourceKey: approval.sourceKey }, data: { status: "expired" }
      });
      if (!expired.count) continue;
      stopped = true;
      await tx.auditEvent.create({ data: {
        artistId, aggregateType: "BookingCampaignRecipient", aggregateId: row.id,
        action: "booking_campaign.follow_up_cancelled",
        actorLabel: actor?.actorLabel ?? SCHEDULED_ACTOR, actorOperatorId: actor?.actorOperatorId ?? null,
        metadata: { approvalId: approval.id, step: followUp.step, reason: draftReason }
      } });
    }
    if (!stopped) continue;
    // Finalization can replace the reminder after the scan. Read its current
    // link under the same recipient lock and hold it through both updates.
    const [current] = await tx.$queryRaw<{ followUpTaskId: string | null }[]>`
      SELECT r."followUpTaskId" FROM "BookingCampaignRecipient" r
      JOIN "BookingCampaign" c ON c.id = r."campaignId"
      WHERE r.id = ${row.id} AND c."artistId" = ${artistId}
      FOR UPDATE OF r`;
    if (!current) continue;
    await tx.bookingCampaignRecipient.updateMany({
      where: { id: row.id, campaign: { artistId }, followUpDueAt: { not: null } },
      data: { followUpDueAt: null }
    });
    if (current.followUpTaskId) await tx.task.updateMany({
      where: { id: current.followUpTaskId, artistId, status: { not: "done" } }, data: { status: "done" }
    });
  }
}
