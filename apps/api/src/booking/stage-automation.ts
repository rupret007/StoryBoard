import { automaticStageFor, automaticStageSources, type BookingStageSignal } from "@storyboard/shared";
import { AuditSeverity, BookingStage } from "../generated/prisma/enums";
import type { Prisma } from "../generated/prisma/client";

export type StageSignalActor = { actorLabel: string | null; actorOperatorId: string | null };

/**
 * Move a band's opportunity forward for a recorded signal, inside the caller's
 * transaction. Forward only; never sets hold, confirmed or closed. Returns the
 * new stage, or null when the opportunity was left alone.
 */
export async function applyStageSignal(
  tx: Prisma.TransactionClient,
  artistId: string,
  opportunityId: string | null | undefined,
  signal: BookingStageSignal,
  actor: StageSignalActor,
  evidence: Record<string, string> = {}
) {
  if (!opportunityId) return null;
  const opportunity = await tx.bookingOpportunity.findFirst({
    where: { id: opportunityId, artistId },
    select: { id: true, stage: true }
  });
  if (!opportunity) return null;
  const next = automaticStageFor(opportunity.stage, signal);
  if (!next) return null;
  const changed = await tx.bookingOpportunity.updateMany({
    where: { id: opportunity.id, artistId, stage: { in: automaticStageSources(signal) as BookingStage[] } },
    data: { stage: next as BookingStage }
  });
  if (changed.count !== 1) return null;
  await tx.auditEvent.create({
    data: {
      artistId,
      severity: AuditSeverity.info,
      aggregateType: "BookingOpportunity",
      aggregateId: opportunity.id,
      action: "booking.stage_changed",
      actorLabel: actor.actorLabel,
      actorOperatorId: actor.actorOperatorId,
      metadata: { from: opportunity.stage, to: next, automatic: true, signal, ...evidence }
    }
  });
  return next;
}
