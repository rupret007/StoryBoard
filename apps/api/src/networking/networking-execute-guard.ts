import { ConflictException } from "@nestjs/common";
import {
  networkingExecuteGuard,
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

function recipientEmail(payload: unknown) {
  return payloadEmails(payload)[0] ?? "";
}

/**
 * Re-check a networking approval before it is claimed. A refusal writes an audit
 * row and throws, so the approval stays approved and unexecuted.
 * Other action types and source keys return without reading.
 */
export async function assertNetworkDraftStillSendable(
  db: Db,
  artistId: string,
  approval: { id: string; sourceKey: string | null; actionType: string; payload: unknown },
  actorLabel: string,
  actorOperatorId: string | null,
  now: Date,
  /** Where the refusal audit row goes. Pass the base client when `db` is a transaction that the throw rolls back. */
  auditDb: Db = db
) {
  const parsed = parseNetworkSourceKey(approval.sourceKey);
  if (!parsed) return;
  if (approval.actionType !== "outbound_email_batch" && approval.actionType !== "outbound_email_send_batch") return;

  const refuse = async (code: string, message: string): Promise<never> => {
    await auditDb.auditEvent.create({
      data: {
        artistId, aggregateType: "ApprovalRequest", aggregateId: approval.id, action: "network.execution_refused",
        actorLabel, actorOperatorId, metadata: { code, connectionId: parsed.connectionId, touchId: parsed.touchId }
      }
    });
    throw new ConflictException(message);
  };

  const touch = await db.networkTouch.findFirst({
    where: { id: parsed.touchId, artistId, connectionId: parsed.connectionId },
    select: { id: true, occurredAt: true, createdAt: true, connectionId: true }
  });
  if (!touch) return refuse("missing", "This networking draft is no longer available. Nothing was sent.");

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
    recipientEmail: recipientEmail(approval.payload),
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
}
