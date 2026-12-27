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

/** A receipt can advance the step while the manager has scheduling paused.
 * Keep the original pause in history and carry its hold to the new date. */
export async function carryForwardPause(
  tx: Prisma.TransactionClient, artistId: string, recipient: { id: string; campaignId: string },
  nextDue: Date, actor: { actorLabel: string; actorOperatorId: string | null }
) {
  const scope = { artistId, aggregateType: "BookingCampaignRecipient", aggregateId: recipient.id };
  const latest = await tx.auditEvent.findFirst({
    where: { ...scope, action: { in: [FOLLOW_UP_TIMING, FOLLOW_UP_STOPPED] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { metadata: true }
  });
  const metadata = latest?.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) || metadata.reason !== "paused") return;
  await tx.auditEvent.create({ data: {
    ...scope, ...actor, action: FOLLOW_UP_TIMING,
    metadata: { campaignId: recipient.campaignId, reason: "paused", step: 2, dueAt: nextDue.toISOString() }
  } });
}
