import { normalizeBookingAddress, outboundEmailBatchPayloadSchema } from "@storyboard/shared";
import { z } from "zod";
import { savedGmailReplyTracking } from "./gmail-reply-tracking";

export const BOUNCE_HOLD_REASONS = ["missing", "foreign", "stale", "malformed", "ambiguous"] as const;
export type BounceHoldReason = (typeof BOUNCE_HOLD_REASONS)[number];

export type BounceDestinationDelivery = {
  id: string;
  artistId: string;
  recipientId: string;
  status: string;
  providerThreadId: string | null;
  providerMessageId: string | null;
  sentAt: Date | string | null;
  approval: {
    artistId: string;
    actionType: string;
    status: string;
    payload: unknown;
  } | null;
  recipient: {
    id: string;
    campaignId: string;
    campaign?: { artistId: string } | null;
  };
};

export type BounceDestinationResult =
  | { address: string; reason?: undefined }
  | { address?: undefined; reason: BounceHoldReason };

const CARRIED_OUT_APPROVAL = new Set(["executed", "failed"]);

function uniqueSlotAddress(
  recipientIds: string[],
  drafts: { message: { to: string; threadId?: string | undefined } }[],
  recipientId: string,
  threadId: string
): BounceDestinationResult {
  if (recipientIds.length !== drafts.length) return { reason: "malformed" };
  const index = recipientIds.findIndex((id) => id === recipientId);
  if (index < 0) return { reason: "missing" };
  if (index !== recipientIds.findLastIndex((id) => id === recipientId)) return { reason: "ambiguous" };
  const draft = drafts[index]!;
  if (draft.message.threadId && draft.message.threadId !== threadId) return { reason: "stale" };
  const address = draft.message.to.trim();
  if (!z.email().safeParse(address).success) return { reason: "malformed" };
  return { address };
}

/**
 * Read the destination that was reviewed and carried out for this delivery.
 * Uses the persisted approval payload slot, never the live contact, DSN body, or postmaster.
 */
export function provenDeliveryDestination(artistId: string, threadId: string, delivery: BounceDestinationDelivery): BounceDestinationResult {
  if (!delivery.approval) return { reason: "missing" };
  if (delivery.artistId !== artistId || delivery.approval.artistId !== artistId) return { reason: "foreign" };
  if (delivery.recipient.campaign?.artistId !== artistId) return { reason: "foreign" };
  if (delivery.recipient.id !== delivery.recipientId) return { reason: "malformed" };
  if (!delivery.providerThreadId || delivery.providerThreadId !== threadId) return { reason: "stale" };
  // A saved draft can be edited or discarded in Gmail. Only a completed send
  // with its own receipt proves that the approved slot left this mailbox.
  if (delivery.status !== "sent" || !delivery.sentAt || !delivery.providerMessageId?.trim() ||
      !CARRIED_OUT_APPROVAL.has(delivery.approval.status) ||
      delivery.approval.actionType !== "outbound_email_send_batch") return { reason: "stale" };
  if (savedGmailReplyTracking(delivery.approval.payload)?.kind === "manual") return { reason: "stale" };
  const parsed = outboundEmailBatchPayloadSchema.safeParse(delivery.approval.payload);
  if (!parsed.success) return { reason: delivery.approval.payload == null ? "missing" : "malformed" };
  if (parsed.data.campaign?.deliveryMode === "draft_only" || parsed.data.followUp?.deliveryMode === "draft_only") {
    return { reason: "stale" };
  }
  if (parsed.data.campaign) {
    if (parsed.data.campaign.campaignId !== delivery.recipient.campaignId) return { reason: "stale" };
    return uniqueSlotAddress(
      parsed.data.campaign.recipients.map((entry) => entry.recipientId),
      parsed.data.drafts,
      delivery.recipientId,
      threadId
    );
  }
  if (parsed.data.followUp) {
    if (parsed.data.followUp.campaignId !== delivery.recipient.campaignId) return { reason: "stale" };
    return uniqueSlotAddress(
      parsed.data.followUp.recipients.map((entry) => entry.recipientId),
      parsed.data.drafts,
      delivery.recipientId,
      threadId
    );
  }
  return { reason: "missing" };
}

/**
 * A hard bounce may suppress only one proven destination on this tracked thread.
 * Conflicting deliveries or unverified drafts leave the address unblocked.
 */
export function provenHardBounceDestination(
  artistId: string,
  threadId: string,
  deliveries: BounceDestinationDelivery[]
): BounceDestinationResult {
  const onThread = deliveries.filter((delivery) => delivery.providerThreadId === threadId);
  if (!onThread.length) return { reason: "missing" };
  const relevant = onThread.filter((delivery) => delivery.status === "sent" || delivery.status === "drafted");
  if (!relevant.length) return { reason: "stale" };
  const addresses: string[] = [];
  let hold: BounceHoldReason | null = null;
  for (const delivery of relevant) {
    const result = provenDeliveryDestination(artistId, threadId, delivery);
    if (result.reason) {
      hold ??= result.reason;
      continue;
    }
    const normalized = normalizeBookingAddress(result.address);
    if (normalized) addresses.push(normalized);
    else hold ??= "malformed";
  }
  const unique = [...new Set(addresses)];
  if (unique.length > 1) return { reason: "ambiguous" };
  if (hold) return { reason: unique.length ? "ambiguous" : hold };
  if (unique.length !== 1) return { reason: "missing" };
  return { address: unique[0]! };
}
