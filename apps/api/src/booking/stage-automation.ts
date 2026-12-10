import { ConflictException } from "@nestjs/common";
import { automaticStageFor, isBookingOptedOut, type BookingStageSignal } from "@storyboard/shared";
import { AuditSeverity, BookingCampaignRecipientStatus, BookingStage } from "../generated/prisma/enums";
import type { Prisma } from "../generated/prisma/client";
import { closeHoldTasks } from "./booking-holds.service";

export type StageSignalActor = { actorLabel: string | null; actorOperatorId: string | null };

type TrackedOffer = { receivedAt: Date; recipientId: string; fromEmail: string; contactEmail: string | null };

/** A later offer can revisit a rules-only pass while a person's closure and opt-outs are final. */
async function priorRulesDecline(tx: Prisma.TransactionClient, artistId: string, opportunityId: string, offer: TrackedOffer) {
  const transition = await tx.auditEvent.findFirst({
    where: { artistId, aggregateType: "BookingOpportunity", aggregateId: opportunityId, action: "booking.stage_changed" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { metadata: true }
  });
  const metadata = transition?.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
      metadata.to !== BookingStage.closed || metadata.automatic !== true || metadata.signal !== "decline_received" ||
      metadata.replyKind !== "not_booking" || typeof metadata.bookingReplyId !== "string") return null;
  const decline = await tx.bookingReply.findFirst({
    where: { artistId, opportunityId, id: metadata.bookingReplyId }, select: { id: true, receivedAt: true }
  });
  if (!decline || decline.receivedAt >= offer.receivedAt) return null;
  const optOuts = await tx.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } });
  if ([offer.fromEmail, offer.contactEmail].some((email) => email && isBookingOptedOut(email, optOuts))) return null;
  return decline.id;
}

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
  evidence: Record<string, string> = {},
  trackedOffer?: TrackedOffer
) {
  if (!opportunityId) return null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const opportunity = await tx.bookingOpportunity.findFirst({
      where: { id: opportunityId, artistId },
      select: { id: true, stage: true }
    });
    if (!opportunity) return null;
    const { id, stage } = opportunity;
    const reopenedFromReplyId = stage === BookingStage.closed && trackedOffer
      ? await priorRulesDecline(tx, artistId, id, trackedOffer) : null;
    const next = reopenedFromReplyId ? BookingStage.offer : automaticStageFor(stage, signal);
    if (!next) return null;
    const changed = await tx.bookingOpportunity.updateMany({
      where: { id, artistId, stage },
      data: { stage: next, ...(next === BookingStage.closed ? { holdExpiresOn: null } : {}) }
    });
    if (changed.count !== 1) continue;
    if (next === BookingStage.closed && stage === BookingStage.hold) {
      await closeHoldTasks(tx, artistId, id);
    }
    if (reopenedFromReplyId && trackedOffer) {
      await tx.bookingCampaignRecipient.updateMany({
        where: { id: trackedOffer.recipientId, campaign: { artistId }, status: BookingCampaignRecipientStatus.declined },
        data: { status: BookingCampaignRecipientStatus.replied }
      });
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
        metadata: { from: stage, to: next, automatic: true, ...evidence,
          signal: reopenedFromReplyId ? "offer_received" : signal, ...(reopenedFromReplyId && { reopenedFromReplyId }) }
      }
    });
    return next;
  }
  throw new ConflictException("The booking stage changed during this update. Try again.");
}
