import type { Prisma } from "../generated/prisma/client";
import { FOLLOW_UP_TIMING } from "./campaign-follow-up-history";
import { FOLLOW_UP_STOPPED } from "./cancel-follow-ups";

export function createLastFollowUpTask(
  tx: Prisma.TransactionClient, artistId: string,
  recipient: { opportunityId: string | null; prospect: { name: string } }, dueAt: Date
) {
  return tx.task.create({ data: {
    artistId, opportunityId: recipient.opportunityId, title: `Last follow-up with ${recipient.prospect.name}`,
    ownerLabel: "Booking campaign", dueAt
  } });
}

export async function pausedFollowUpDueAt(tx: Prisma.TransactionClient, artistId: string, recipientId: string) {
  const latest = await tx.auditEvent.findFirst({
    where: { artistId, aggregateType: "BookingCampaignRecipient", aggregateId: recipientId,
      action: { in: [FOLLOW_UP_TIMING, FOLLOW_UP_STOPPED] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { metadata: true }
  });
  const metadata = latest?.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || metadata.reason !== "paused" ||
      typeof metadata.dueAt !== "string") return null;
  const dueAt = new Date(metadata.dueAt);
  return Number.isFinite(dueAt.getTime()) ? dueAt : null;
}

/** A receipt can advance the step while the manager has scheduling paused.
 * Keep the original pause in history and carry its hold to the new date. */
export async function carryForwardPause(
  tx: Prisma.TransactionClient, artistId: string, recipient: { id: string; campaignId: string },
  nextDue: Date, actor: { actorLabel: string; actorOperatorId: string | null }
) {
  if (!await pausedFollowUpDueAt(tx, artistId, recipient.id)) return;
  await tx.auditEvent.create({ data: {
    artistId, aggregateType: "BookingCampaignRecipient", aggregateId: recipient.id, ...actor, action: FOLLOW_UP_TIMING,
    metadata: { campaignId: recipient.campaignId, reason: "paused", step: 2, dueAt: nextDue.toISOString() }
  } });
}
