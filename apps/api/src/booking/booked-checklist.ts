// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
import { GROKBOT_RESULT_REVIEW_ACTION, HOLD_TASK_PREFIX, venueDayMs } from "@storyboard/shared";
import type { AuditService } from "../audit/audit.service";
import type { Prisma } from "../generated/prisma/client";
import { cancelStoppedDrafts } from "./scheduled-follow-ups";

const checklistPrefix = "booked-checklist:";
const checklist = [
  ["advance", "Send confirmation + advance sheet", -14],
  ["soundcheck", "Confirm load-in and soundcheck", -7],
  ["setlist", "Share setlist and stage plot", -5],
  ["promotion", "Promote the show", -14],
  ["day-of", "Day-of contact and settlement terms", -1],
  ["settlement", "Collect settlement + record payout", 1]
] as const;

export const bookedDetails = (artistId: string) => ({
  event: { where: { artistId }, select: { id: true, status: true } },
  approvals: {
    where: { artistId, actionType: GROKBOT_RESULT_REVIEW_ACTION, status: "pending" },
    select: { id: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 1
  },
  tasks: {
    where: { artistId, sourceKey: { startsWith: checklistPrefix } },
    select: { id: true, title: true, dueAt: true, sourceKey: true },
    orderBy: [{ dueAt: "asc" }, { sourceKey: "asc" }]
  }
} satisfies Prisma.BookingOpportunityInclude);

export async function finishBooking(
  tx: Prisma.TransactionClient, audit: AuditService,
  { artistId, id, venueId }: { artistId: string; id: string; venueId: string | null },
  event: { id: string; startsAt: Date; termsHash: string }, actor: { actorLabel: string; actorOperatorId: string },
  acknowledgedConflicts: string[] = [], recipientId?: string
) {
  const showDay = Date.parse(event.startsAt.toISOString().slice(0, 10));
  await tx.task.createMany({
    data: checklist.map(([key, title, offset]) => ({
      artistId, opportunityId: id, eventId: event.id, title,
      sourceKey: `${checklistPrefix}${id}:${key}`, dueAt: new Date(showDay + offset * venueDayMs)
    })),
    skipDuplicates: true
  });
  if (venueId) await tx.venue.updateMany({ where: { artistId, id: venueId }, data: { nextContactAt: null } });
  // A confirmed show ends any tentative hold on it.
  await tx.bookingOpportunity.updateMany({ where: { artistId, id }, data: { holdExpiresOn: null } });
  await tx.task.updateMany({
    where: { artistId, sourceKey: { startsWith: `${HOLD_TASK_PREFIX}${id}:` }, status: { not: "done" } },
    data: { status: "done" }
  });

  // Use the existing terminal recipient outcome that stops campaign and agent follow-ups.
  const booked = await tx.bookingCampaignRecipient.updateManyAndReturn({
    where: {
      ...(recipientId && { id: recipientId }),
      campaign: { artistId }, status: { in: ["sent", "replied", "drafted"] },
      prospect: { artistId },
      OR: [{ opportunityId: id }, { prospect: { artistId, opportunityId: id } },
        ...(venueId ? [{ prospect: { artistId, venueId } }, { opportunity: { artistId, venueId } }] : [])]
    },
    data: { status: "booked", followUpDueAt: null },
    select: { id: true }
  });
  if (booked.length) await cancelStoppedDrafts(tx, artistId, { recipientIds: booked.map(row => row.id) }, actor);

  const prospects = await tx.bookingProspect.updateManyAndReturn({
    where: { artistId, opportunityId: id, status: { not: "converted" } },
    data: { status: "converted", convertedAt: new Date() }, select: { id: true }
  });
  for (const prospect of prospects) await audit.log({
    artistId, ...actor, aggregateType: "BookingProspect", aggregateId: prospect.id,
    action: "booking_prospect.converted", metadata: { opportunityId: id, venueId }
  }, tx);
  await audit.log({
    artistId, ...actor, aggregateType: "BookingOpportunity", aggregateId: id,
    action: "booking.booked",
    metadata: { eventId: event.id, termsHash: event.termsHash, ...(acknowledgedConflicts.length && { acknowledgedConflicts }) }
  }, tx);
}
