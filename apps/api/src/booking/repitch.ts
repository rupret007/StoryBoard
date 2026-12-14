import type { RepitchLater } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";
import { AuditSeverity } from "../generated/prisma/enums";
import { applyStageSignal, type StageSignalActor } from "./stage-automation";
import { optedOutVenueIds } from "./venue-opt-out";

/**
 * A "try us again later" reply: the booking moves to nurture and the venue gets
 * a re-pitch date. Do-not-contact venues and venues on the opt-out list are
 * left alone, using the same `isBookingOptedOut` match as the send gate.
 * Nothing is drafted or sent; the re-pitch is a reminder for a person.
 */
export async function scheduleRepitch(
  tx: Prisma.TransactionClient,
  artistId: string,
  input: { opportunityId: string | null; venueId?: string | null; repitch: RepitchLater; bookingReplyId: string },
  actor: StageSignalActor
) {
  const opportunity = input.opportunityId
    ? await tx.bookingOpportunity.findFirst({ where: { id: input.opportunityId, artistId }, select: { id: true, venueId: true } })
    : null;
  const venueId = opportunity?.venueId ?? input.venueId ?? null;
  const venue = venueId ? await tx.venue.findFirst({ where: { id: venueId, artistId }, select: { id: true, doNotContact: true } }) : null;
  if (venue?.doNotContact || (venue && (await optedOutVenueIds(tx, artistId)).has(venue.id))) return { stage: null, venueId: null };

  const stage = await applyStageSignal(tx, artistId, opportunity?.id, "later_received", actor,
    { bookingReplyId: input.bookingReplyId, repitchOn: input.repitch.repitchOn });
  if (!venue) return { stage, venueId: null };
  // Stored at noon UTC so the re-pitch day reads the same in every US zone.
  await tx.venue.updateMany({
    where: { id: venue.id, artistId, doNotContact: false },
    data: { nextContactAt: new Date(`${input.repitch.repitchOn}T12:00:00.000Z`), nextContactNote: `They said to try again later (“${input.repitch.phrase}”).` }
  });
  await tx.auditEvent.create({
    data: {
      artistId, severity: AuditSeverity.info, aggregateType: "Venue", aggregateId: venue.id, action: "venue.repitch_scheduled",
      actorLabel: actor.actorLabel, actorOperatorId: actor.actorOperatorId,
      metadata: { bookingReplyId: input.bookingReplyId, opportunityId: opportunity?.id ?? null, repitchOn: input.repitch.repitchOn, stage }
    }
  });
  return { stage, venueId: venue.id };
}
