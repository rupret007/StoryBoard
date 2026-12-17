import { manualCampaignOverlap } from "./manual-campaign-overlap";
import { ConflictException } from "@nestjs/common";
import { z } from "zod";
import {
  NETWORK_BOOKING_OVERLAP_DAYS,
  NETWORK_SOURCE_KEY_PREFIX,
  isOutboundTouch,
  networkSourceKey,
  networkingExecuteGuard,
  outboundEmailBatchPayloadSchema,
  networkDraftCapInstant,
  normalizeMailbox,
  parseNetworkSourceKey,
  type NetworkTouchInput
} from "@storyboard/shared";
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { ApprovalStatus, BookingAgentActionStatus, BookingCampaignDeliveryStatus } from "../generated/prisma/enums";

type Db = PrismaClient | Prisma.TransactionClient;

const OPEN_OUTREACH = [ApprovalStatus.proposed, ApprovalStatus.pending, ApprovalStatus.approved] as const;
const PITCH_APPROVALS = [ApprovalStatus.pending, ApprovalStatus.approved, ApprovalStatus.executed] as const;
const RECENT_DELIVERY = [BookingCampaignDeliveryStatus.drafted, BookingCampaignDeliveryStatus.sent, BookingCampaignDeliveryStatus.sending, BookingCampaignDeliveryStatus.unknown] as const;
const RECENT_PITCH = [BookingAgentActionStatus.drafted, BookingAgentActionStatus.sent, BookingAgentActionStatus.approval_requested] as const;
const DAY_MS = 86_400_000;

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function payloadEmails(payload: unknown) {
  const drafts = asObject(payload).drafts;
  if (!Array.isArray(drafts)) return [];
  return drafts.flatMap((draft) => {
    const to = asObject(asObject(draft).message).to;
    return typeof to === "string" && to.trim() ? [to.trim()] : [];
  });
}

type NetworkApproval = { id: string; sourceKey: string | null; actionType: string; payload: unknown };
const singleAddress = z.email().max(254);

/** Shared by execution and manual confirmation. Execution metadata may be
 * present on a saved approval, but its intent must still be one new draft. */
export function networkDraftEnvelope(approval: NetworkApproval, connectionId: string, touchId: string) {
  if (approval.sourceKey !== networkSourceKey(connectionId, touchId) || approval.actionType !== "outbound_email_batch") return null;
  const parsed = outboundEmailBatchPayloadSchema.safeParse(approval.payload);
  if (!parsed.success) return null;
  const { drafts, campaign, followUp, bookingReplyId } = parsed.data;
  const draft = drafts[0];
  if (campaign || followUp || bookingReplyId !== undefined || drafts.length !== 1 || !draft ||
      draft.venueId !== undefined || draft.message.threadId !== undefined || draft.message.inReplyTo !== undefined) return null;
  const email = draft.message.to.trim();
  return singleAddress.safeParse(email).success ? { recipient: email, subject: draft.message.subject } : null;
}

/**
 * Re-check a networking approval before it is claimed. A refusal writes an audit
 * row and throws, so the approval stays approved and unexecuted.
 * Return the exact touch predicate for the atomic claim. Other source keys
 * bypass these reads and may only claim mail approvals without a network touch.
 */
export async function assertNetworkDraftStillSendable(
  db: Db,
  artistId: string,
  approval: NetworkApproval,
  actorLabel: string,
  actorOperatorId: string | null,
  now: Date,
  /** Where the refusal audit row goes. Pass the base client when `db` is a transaction that the throw rolls back. */
  auditDb: Db = db
) {
  if (!approval.sourceKey?.startsWith(NETWORK_SOURCE_KEY_PREFIX)) return null;
  const parsed = parseNetworkSourceKey(approval.sourceKey);

  const refuse = async (code: string, message: string): Promise<never> => {
    await auditDb.auditEvent.create({
      data: {
        artistId, aggregateType: "ApprovalRequest", aggregateId: approval.id, action: "network.execution_refused",
        actorLabel, actorOperatorId, metadata: { code, ...(parsed && { connectionId: parsed.connectionId, touchId: parsed.touchId }) }
      }
    });
    throw new ConflictException(message);
  };

  if (!parsed) return refuse("invalid_key", "The networking draft link is incomplete. Nothing was sent.");
  const recipientEmail = networkDraftEnvelope(approval, parsed.connectionId, parsed.touchId)?.recipient;
  if (!recipientEmail) return refuse("invalid_draft", "Networking requires one draft for one recipient. Nothing was sent.");

  const touch = await db.networkTouch.findFirst({
    where: { id: parsed.touchId, artistId, connectionId: parsed.connectionId },
    select: { id: true, createdAt: true, connectionId: true, kind: true, sentAt: true, approvalRequestId: true }
  });
  if (!touch) return refuse("missing", "This networking draft is no longer available. Nothing was sent.");

  if (touch.approvalRequestId !== approval.id || !isOutboundTouch(touch.kind) || touch.sentAt) {
    return refuse("invalid_link", "This approval no longer matches an unsent networking draft. Nothing was sent.");
  }

  const connection = await db.networkConnection.findFirst({
    where: { id: touch.connectionId, artistId },
    select: {
      id: true, status: true, kind: true, doNotContact: true,
      contact: { select: { email: true, artistId: true } },
      venues: { select: { relation: true, venue: { select: { artistId: true, doNotContact: true } } } }
    }
  });
  if (!connection) return refuse("missing", "This networking draft is no longer available. Nothing was sent.");

  const touches = await db.networkTouch.findMany({
    where: { artistId },
    select: {
      id: true, connectionId: true, kind: true, occurredAt: true, sentAt: true, createdAt: true,
      outcome: true, reopensSequence: true,
      approvalRequest: { select: { status: true } }
    }
  });
  const optOuts = await db.bookingOptOut.findMany({ where: { artistId }, select: { kind: true, value: true } });
  const openApprovals = await db.approvalRequest.findMany({
    where: {
      artistId, id: { not: approval.id },
      actionType: { in: ["outbound_email_batch", "outbound_email_send_batch"] },
      status: { in: [...OPEN_OUTREACH] }
    },
    select: { id: true, payload: true, status: true }
  });
  const deliveries = await db.bookingCampaignDelivery.findMany({
    where: { artistId, status: { in: [...RECENT_DELIVERY] } },
    select: {
      sentAt: true, attemptedAt: true,
      approval: { select: { status: true, payload: true } },
      recipient: { select: { contact: { select: { email: true, artistId: true } } } }
    }
  });
  const manualReports = await db.bookingCampaignRecipient.findMany({
    where: { manualSendReportedAt: { gte: new Date(now.getTime() - NETWORK_BOOKING_OVERLAP_DAYS * DAY_MS) }, campaign: { artistId }, prospect: { artistId } },
    select: {
      id: true, campaignId: true, manualSendReportedAt: true,
      contact: { select: { email: true, artistId: true } },
      deliveries: {
        where: { artistId, status: { in: ["drafted", "sent"] }, approval: { artistId, status: "executed", actionType: "outbound_email_batch" } }, orderBy: { createdAt: "asc" },
        select: { approval: { select: { payload: true } } }
      }
    }
  });
  const pitches = await db.bookingAgentAction.findMany({
    where: { artistId, kind: "first_pitch", status: { in: [...RECENT_PITCH] } },
    select: { targetEmail: true, updatedAt: true, status: true }
  });

  const contactEmail = connection.contact?.artistId === artistId ? connection.contact.email?.trim() || null : null;
  const mailbox = contactEmail ? normalizeMailbox(contactEmail) : "";
  const since = now.getTime() - 14 * DAY_MS;
  let latest: Date | null = null;
  const consider = (email: string, at: Date | null) => {
    if (!mailbox || !at || normalizeMailbox(email) !== mailbox || at.getTime() <= since) return;
    if (!latest || at > latest) latest = at;
  };
  let openOutreach = false;
  for (const row of openApprovals) {
    if (!(OPEN_OUTREACH as readonly string[]).includes(row.status)) continue;
    if (payloadEmails(row.payload).some((email) => mailbox && normalizeMailbox(email) === mailbox)) openOutreach = true;
  }
  for (const report of manualReports) {
    const manual = manualCampaignOverlap(artistId, report, report.deliveries.map((d) => d.approval.payload));
    if (manual) for (const email of manual.emails) consider(email, manual.at);
  }
  for (const delivery of deliveries) {
    if (!delivery.approval || !(PITCH_APPROVALS as readonly string[]).includes(delivery.approval.status)) continue;
    const at = delivery.sentAt ?? delivery.attemptedAt ?? null;
    for (const email of payloadEmails(delivery.approval.payload)) consider(email, at);
    const contact = delivery.recipient?.contact;
    if (contact?.artistId === artistId && contact.email) consider(contact.email, at);
  }
  for (const pitch of pitches) {
    if (!(RECENT_PITCH as readonly string[]).includes(pitch.status)) continue;
    consider(pitch.targetEmail, pitch.updatedAt);
  }

  const own = touches.filter((row) => row.connectionId === connection.id).map((row): NetworkTouchInput => ({
    id: row.id,
    kind: row.kind as NetworkTouchInput["kind"],
    occurredAt: row.occurredAt,
    sentAt: row.sentAt,
    createdAt: row.createdAt,
    outcome: row.outcome as NetworkTouchInput["outcome"],
    reopensSequence: row.reopensSequence,
    approvalStatus: row.approvalRequest?.status ?? null
  }));
  const recentDraftTimes = touches.flatMap((row) => {
    if (row.id === touch.id) return [];
    const at = networkDraftCapInstant({
      kind: row.kind as NetworkTouchInput["kind"],
      occurredAt: row.occurredAt,
      sentAt: row.sentAt,
      createdAt: row.createdAt
    });
    return at ? [at] : [];
  });
  const linkedVenueDoNotContact = connection.venues.some((link) => {
    if (!link.venue?.doNotContact || link.venue.artistId !== artistId) return false;
    return connection.kind === "venue_staff" || link.relation === "books" || link.relation === "works";
  });
  const decision = networkingExecuteGuard({
    status: connection.status as "suggested" | "active" | "archived",
    doNotContact: connection.doNotContact,
    linkedVenueDoNotContact,
    contactEmail,
    recipientEmail,
    optOuts,
    touches: own,
    approvalTouchId: touch.id,
    draftAt: touch.createdAt,
    recentDraftTimes,
    lastCampaignRecipientAt: latest,
    openOutreachToMailbox: openOutreach,
    now
  });
  if (!decision.ok) return refuse(decision.code, decision.message);
  return { id: touch.id, artistId, connectionId: touch.connectionId, kind: touch.kind, sentAt: null };
}
