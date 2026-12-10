import type { ApprovalsService } from "../approvals/approvals.service";
import type { Prisma } from "../generated/prisma/client";
import {
  EVENT_LOGISTICS_POLICY_VERSION,
  eventLogisticsCalendarInclude,
  planEventLogisticsApprovals,
  type EventLogisticsEvent
} from "./event-logistics";

/** Queue the first Calendar draft in the same transaction as the show write. */
export async function queueShowCalendarApproval(
  tx: Prisma.TransactionClient,
  approvals: Pick<ApprovalsService, "createMany">,
  artistId: string,
  event: EventLogisticsEvent,
  actor: { actorLabel: string | null; actorOperatorId: string | null }
) {
  if (event.type !== "gig" || event.status !== "confirmed" || !event.startsAt || !event.endsAt || !event.timezone || event.calendarEventId) return;
  const current = await tx.bandEvent.findFirst({
    where: { id: event.id, artistId },
    include: {
      ...eventLogisticsCalendarInclude,
      approvals: { where: { artistId, actionType: "calendar_hold_batch", sourceKey: { startsWith: `${EVENT_LOGISTICS_POLICY_VERSION}:` } } }
    }
  });
  // Existing approvals keep their original reviewed payload and replacement flow.
  if (!current || current.approvals.length) return;
  const spec = planEventLogisticsApprovals(current, []).specs.find(({ channel }) => channel === "calendar");
  if (spec) await approvals.createMany(artistId, [{ ...spec, proposedBy: actor.actorLabel, actorOperatorId: actor.actorOperatorId }], { tx });
}
