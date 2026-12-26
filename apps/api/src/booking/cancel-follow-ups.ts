import { isBookingOptedOut, type BookingOptOut } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { bookingSendEvidence } from "./booking-send-evidence";

export const SCHEDULED_SOURCE_PREFIX = "campaign_follow_up_schedule:";

export const FOLLOW_UP_STOPPED = "booking_campaign.follow_up_stopped";

type Actor = { actorLabel: string | null; actorOperatorId: string | null };
type Stop = { recipientId: string; reason: "replied" | "declined" | "booked" | "opted_out" } |
  { optOut: BookingOptOut; reason: "opted_out" };

/** Run inside the recording transaction. Only the scheduler's single-recipient
 * drafts can be retired here. Never change a claimed or completed approval. */
export async function cancelCampaignFollowUps(
  tx: Prisma.TransactionClient, artistId: string, stop: Stop,
  actor: Actor
) {
  const scope = { campaign: { artistId }, prospect: { artistId } };
  const matches = "recipientId" in stop
    ? await tx.bookingCampaignRecipient.findMany({
        where: { ...scope, id: stop.recipientId }, select: { id: true, campaignId: true }
      })
    : await optedOutPitches(tx, artistId, stop.optOut);
  if (!matches.length) return;
  const ids = matches.map(row => row.id);
  // Lock the same recipients as the scheduler before checking for new drafts.
  await tx.bookingCampaignRecipient.updateMany({
    where: { id: { in: ids }, campaign: { artistId } }, data: { followUpDueAt: null }
  });
  await retireCampaignFollowUps(tx, artistId, matches, stop.reason, actor);
}

/** The caller has locked these recipients and cleared their due dates in this transaction. */
export async function retireCampaignFollowUps(
  tx: Prisma.TransactionClient, artistId: string, matches: { id: string; campaignId: string }[],
  reason: Stop["reason"], actor: Actor
) {
  if (!matches.length) return;
  const ids = matches.map(row => row.id);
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
    action: FOLLOW_UP_STOPPED, actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
    metadata: { campaignId: row.campaignId, reason,
      cancelled: expired.filter(item => item.sourceKey?.startsWith(SCHEDULED_SOURCE_PREFIX + row.id + ":")).map(item => item.id) }
  })) });
}

// A changed contact must not hide the destination of the original pitch.
async function optedOutPitches(tx: Prisma.TransactionClient, artistId: string, optOut: BookingOptOut) {
  const rows = await tx.bookingCampaignRecipient.findMany({
    where: { campaign: { artistId }, prospect: { artistId }, status: { in: ["sent", "drafted"] } },
    select: {
      id: true, campaignId: true, contact: { select: { artistId: true, email: true } },
      deliveries: {
        where: { artistId, approval: { artistId }, status: { in: ["sent", "drafted"] } },
        select: { status: true, sentAt: true, providerMessageId: true,
          approval: { select: { artistId: true, status: true, actionType: true, payload: true } } }
      }
    }
  });
  const blocked = (email?: string | null) => !!email && isBookingOptedOut(email, [optOut]);
  return rows.filter(row => (row.contact?.artistId === artistId && blocked(row.contact.email)) ||
    row.deliveries.some(item => blocked(bookingSendEvidence(item, artistId, row.campaignId, row.id).address)));
}
