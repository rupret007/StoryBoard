import type { Prisma } from "../generated/prisma/client";
import { FOLLOW_UP_STOPPED, SCHEDULED_SOURCE_PREFIX } from "./cancel-follow-ups";

export const FOLLOW_UP_TIMING = "booking_campaign.follow_up_timing";

type HistoryItem = {
  kind: "prepared" | "drafted" | "rejected" | "paused" | "resumed" | "rescheduled" | "replied" | "declined" | "booked" | "opted_out";
  at: Date;
  step?: number;
  dueAt?: string;
  cancelled?: boolean;
};

/** Batch the campaign screen's history. Expose only dates, steps and outcomes,
 * never approval payloads, provider identifiers or raw audit metadata. */
export async function campaignFollowUpHistory(db: Prisma.TransactionClient, artistId: string, ids: string[]) {
  const history = new Map<string, HistoryItem[]>();
  if (!ids.length) return history;
  const [actions, deliveries] = await Promise.all([
    db.auditEvent.findMany({
      where: { artistId, aggregateType: "BookingCampaignRecipient", aggregateId: { in: ids },
        action: { in: [FOLLOW_UP_TIMING, FOLLOW_UP_STOPPED] } },
      select: { id: true, aggregateId: true, createdAt: true, metadata: true }
    }),
    db.bookingCampaignDelivery.findMany({
      where: { artistId, recipientId: { in: ids }, approval: { artistId, sourceKey: { startsWith: SCHEDULED_SOURCE_PREFIX } } },
      select: { id: true, recipientId: true, createdAt: true, updatedAt: true, status: true,
        approval: { select: { sourceKey: true, status: true, updatedAt: true } } }
    })
  ]);
  // Actions can share a timestamp. Use the same creation-order tie-breaker
  // across both sources, then discard the internal keys before projecting.
  const events: { id: string; recipientId: string; event: HistoryItem }[] = [];
  function add(id: string, recipientId: string, event: HistoryItem) {
    events.push({ id, recipientId, event });
  }
  for (const { id, aggregateId, createdAt: at, metadata } of actions) {
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue;
    const { reason, dueAt, cancelled } = metadata;
    if ((reason === "paused" || reason === "resumed" || reason === "rescheduled") && typeof dueAt === "string") {
      add(id, aggregateId, { kind: reason, at, dueAt, ...(metadata.step === 2 && { step: 2 }) });
    } else if (reason === "replied" || reason === "declined" || reason === "booked" || reason === "opted_out") {
      add(id, aggregateId, { kind: reason, at, cancelled: Array.isArray(cancelled) && cancelled.length > 0 });
    }
  }
  for (const { id, recipientId, createdAt, updatedAt, status, approval } of deliveries) {
    const prefix = SCHEDULED_SOURCE_PREFIX + recipientId + ":";
    const step = approval.sourceKey === prefix + "1" ? 1 : approval.sourceKey === prefix + "2" ? 2 : null;
    if (!step) continue;
    add(id, recipientId, { kind: "prepared", at: createdAt, step });
    if (status === "drafted") add(id, recipientId, { kind: "drafted", at: updatedAt, step });
    if (approval.status === "rejected") add(id, recipientId, { kind: "rejected", at: approval.updatedAt, step });
  }
  events.sort((a, b) => a.event.at.getTime() - b.event.at.getTime() || a.id.localeCompare(b.id));
  for (const { recipientId, event } of events) {
    const items = history.get(recipientId) ?? [];
    items.push(event);
    history.set(recipientId, items);
  }
  return history;
}
