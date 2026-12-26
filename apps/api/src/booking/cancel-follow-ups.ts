import { isBookingOptedOut, type BookingOptOut } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { bookingSendEvidence } from "./booking-send-evidence";

export const SCHEDULED_SOURCE_PREFIX = "campaign_follow_up_schedule:";

type Stop = { recipientId: string; reason: "replied" | "declined" | "booked" | "opted_out" } |
  { optOut: BookingOptOut; reason: "opted_out" };

/** Run inside the recording transaction. Only the scheduler's single-recipient
 * drafts can be retired here. Never change a claimed or completed approval. */
export async function cancelCampaignFollowUps(
  tx: Prisma.TransactionClient, artistId: string, stop: Stop,
  actor: { actorLabel: string | null; actorOperatorId: string | null }
) {
  const rows = await tx.bookingCampaignRecipient.findMany({
    where: {
      campaign: { artistId }, prospect: { artistId },
      ...("recipientId" in stop ? { id: stop.recipientId } : { status: { in: ["sent", "drafted"] } })
    },
    select: {
      id: true, campaignId: true,
      contact: { select: { artistId: true, email: true } },
      ...("optOut" in stop && { deliveries: {
        where: { artistId, approval: { artistId }, status: { in: ["sent", "drafted"] } },
        select: { status: true, sentAt: true, providerMessageId: true,
          approval: { select: { artistId: true, status: true, actionType: true, payload: true } } }
      } })
    }
  });
  // A changed contact must not hide the destination of the original pitch.
  const matches = rows.filter(row => {
    if (!("optOut" in stop)) return true;
    const blocked = (email?: string | null) => !!email && isBookingOptedOut(email, [stop.optOut]);
    return (row.contact?.artistId === artistId && blocked(row.contact.email)) ||
      row.deliveries.some(item => blocked(bookingSendEvidence(item, artistId, row.campaignId, row.id).address));
  });
  if (!matches.length) return;
  const ids = matches.map(row => row.id);
  // Lock the same recipients as the scheduler before checking for new drafts.
  await tx.bookingCampaignRecipient.updateMany({
    where: { id: { in: ids }, campaign: { artistId } }, data: { followUpDueAt: null }
  });
  const expired = await tx.approvalRequest.updateManyAndReturn({
    where: {
      artistId, sourceKey: { startsWith: SCHEDULED_SOURCE_PREFIX }, actionType: "outbound_email_batch",
      status: { in: ["pending", "proposed", "approved"] }, executionAttemptedAt: null, executionClaimId: null,
      campaignDeliveries: { some: { artistId, recipientId: { in: ids }, status: "pending" } }
    },
    data: { status: "expired" }, select: { id: true, sourceKey: true }
  });
  await tx.task.updateMany({
    where: { artistId, bookingCampaignFollowUpFor: { id: { in: ids } }, status: { not: "done" } },
    data: { status: "done" }
  });
  await tx.auditEvent.createMany({ data: matches.map(row => ({
    artistId, aggregateType: "BookingCampaignRecipient", aggregateId: row.id,
    action: "booking_campaign.follow_up_stopped", actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
    metadata: { campaignId: row.campaignId, reason: stop.reason,
      cancelled: expired.filter(item => item.sourceKey?.startsWith(SCHEDULED_SOURCE_PREFIX + row.id + ":")).map(item => item.id) }
  })) });
}
