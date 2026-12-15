import { createHash } from "node:crypto";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { parseNetworkSourceKey } from "@storyboard/shared";
import { loadReplyVoice } from "../booking/reply-voice.service";
import type { ApprovalRequest, Prisma } from "../generated/prisma/client";

/** Only the display copy and a precondition leave the API. This is not a Gmail account. */
export async function loadNetworkIdentity(db: Prisma.TransactionClient, artistId: string) {
  const artist = await db.artist.findFirst({ where: { id: artistId }, select: { name: true } });
  const artistName = artist?.name?.trim().replace(/\s+/g, " ");
  if (!artistName) throw new NotFoundException("Band name unavailable.");
  const voice = await loadReplyVoice(db, artistId);
  const signerName = voice?.signerName.trim().replace(/\s+/g, " ") || null;
  const identityKey = createHash("sha256").update(JSON.stringify([
    artistId, artistName, voice?.signerOperatorId ?? null, signerName
  ])).digest("hex");
  return { artistName, signerName, identityKey };
}

export const SIGNER_CHANGED = "The band or signer changed. The outdated note was closed. Prepare a fresh note in Network.";

/** Commit the expiry and audit together. The caller reports the conflict after commit.
 * Legacy approvals lack a snapshot and retain their existing checks. */
export async function expireChangedNetworkIdentity(
  tx: Prisma.TransactionClient, artistId: string, approval: ApprovalRequest,
  actorLabel: string, actorOperatorId: string | null
) {
  if (approval.actionType !== "outbound_email_batch") return false;
  const link = parseNetworkSourceKey(approval.sourceKey);
  const payload = approval.payload;
  if (!link || !payload || typeof payload !== "object" || Array.isArray(payload) || !("networkIdentityKey" in payload)) return false;
  if (payload.networkIdentityKey === (await loadNetworkIdentity(tx, artistId)).identityKey) return false;
  const changed = await tx.approvalRequest.updateMany({
    where: {
      id: approval.id, artistId, sourceKey: approval.sourceKey, updatedAt: approval.updatedAt,
      status: { in: ["pending", "proposed", "approved"] }, executionAttemptedAt: null,
      networkTouch: { id: link.touchId, artistId, connectionId: link.connectionId, sentAt: null }
    },
    data: { status: "expired" }
  });
  if (changed.count !== 1) throw new ConflictException("The note changed. Refresh Approvals before continuing.");
  await tx.auditEvent.create({ data: {
    artistId, aggregateType: "ApprovalRequest", aggregateId: approval.id, action: "approval.expired",
    actorLabel, actorOperatorId, metadata: { reason: "network_signer_changed", ...link }
  } });
  return true;
}
