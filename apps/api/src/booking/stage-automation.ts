import { ConflictException } from "@nestjs/common";
import { automaticStageFor, type BookingStageSignal } from "@storyboard/shared";
import { AuditSeverity, BookingStage } from "../generated/prisma/enums";
import type { Prisma } from "../generated/prisma/client";
import { closeHoldTasks } from "./booking-holds.service";

export type StageSignalActor = { actorLabel: string | null; actorOperatorId: string | null };

/**
 * Move a band's opportunity forward for a recorded signal, inside the caller's
 * transaction. Closing an open hold also completes its expiry reminders.
 * Returns the new stage, or null when the opportunity was left alone.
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
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const opportunity = await tx.bookingOpportunity.findFirst({
      where: { id: opportunityId, artistId },
      select: { id: true, stage: true }
    });
    if (!opportunity) return null;
    const { id, stage } = opportunity;
    const next = automaticStageFor(stage, signal);
    if (!next) return null;
    const changed = await tx.bookingOpportunity.updateMany({
      where: { id, artistId, stage },
      data: { stage: next, ...(next === BookingStage.closed ? { holdExpiresOn: null } : {}) }
    });
    if (changed.count !== 1) continue;
    if (next === BookingStage.closed && stage === BookingStage.hold) {
      await closeHoldTasks(tx, artistId, id);
    }
    await tx.auditEvent.create({
      data: {
        artistId,
        severity: AuditSeverity.info,
        aggregateType: "BookingOpportunity",
        aggregateId: id,
        action: "booking.stage_changed",
        actorLabel: actor.actorLabel,
        actorOperatorId: actor.actorOperatorId,
        metadata: { from: stage, to: next, automatic: true, signal, ...evidence }
      }
    });
    return next;
  }
  throw new ConflictException("The booking stage changed during this update. Try again.");
}
