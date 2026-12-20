import { createHash } from "node:crypto";
import { ConflictException } from "@nestjs/common";
import { approvalContentCanonical, approvalEnvelope } from "@storyboard/shared";
import { Prisma, type ApprovalRequest } from "../generated/prisma/client";
import type { StoryboardAdapterRegistry } from "../integrations/adapters/adapter.types";

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
type Source = { id: string; actionType: string; payload: unknown; approvedSnapshot?: unknown };
export const gmailAction = (row: Source) => ["outbound_email_batch", "outbound_email_send_batch"].includes(row.actionType);
export const mailboxChanged = "The Gmail account for this band changed since this draft was approved. Review it again before sending. Nothing was sent.";

export function adapterMailbox(registry: StoryboardAdapterRegistry) {
  const tracking = registry.gmailReplyTracking;
  if (registry.gmail.mode === "mock") return "mock";
  if (tracking?.kind === "band") return tracking.mailboxId;
  if (registry.gmailMailboxId) return registry.gmailMailboxId;
  if (tracking?.kind === "manual" || tracking?.kind === "unverified_band") throw new ConflictException(mailboxChanged);
  return "env";
}

export function frozenMailbox(row: Source) {
  const id = (row.approvedSnapshot as { providerAccountId?: unknown } | null)?.providerAccountId;
  return typeof id === "string" ? id : undefined;
}

export function approvalContentHash(row: Source, mailbox = frozenMailbox(row)) {
  const envelope = approvalEnvelope(row);
  return sha256(approvalContentCanonical(gmailAction(row)
    ? { ...envelope, providerAccountId: mailbox ?? "mock" } : envelope));
}

export function freezeApproval(row: Source, mailbox = frozenMailbox(row) ?? "mock") {
  return { actionType: row.actionType, payload: row.payload,
    ...(gmailAction(row) && { providerAccountId: mailbox }) } as Prisma.InputJsonObject;
}

export function frozenSource(row: ApprovalRequest) {
  const snapshot = row.approvedSnapshot;
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  return typeof snapshot.actionType === "string" && "payload" in snapshot
    ? { ...row, actionType: snapshot.actionType, payload: snapshot.payload as Prisma.JsonValue } : null;
}

export function matchesBinding(row: ApprovalRequest) {
  const frozen = frozenSource(row);
  return row.contentHash === approvalContentHash(row) && (!frozen || row.contentHash === approvalContentHash(frozen));
}

// Initialize only missing bindings. Never legitimize an old writer's edit by
// silently replacing an existing hash. A failed CAS invalidates this read.
export async function bindApproval<T extends ApprovalRequest>(db: Pick<Prisma.TransactionClient, "approvalRequest">, row: T): Promise<T> {
  const contentHash = approvalContentHash(row);
  const snapshot = !row.approvedSnapshot && row.status === "approved" && !row.executionAttemptedAt && !row.executionClaimId;
  if (row.revision && (!row.contentHash || snapshot) && (!row.contentHash || row.contentHash === contentHash)) {
    const data = { contentHash, ...(snapshot ? { approvedSnapshot: freezeApproval(row) } : {}) };
    const changed = await db.approvalRequest.updateMany({
      where: { id: row.id, artistId: row.artistId, revision: row.revision, contentHash: row.contentHash,
        status: row.status, updatedAt: row.updatedAt, executionAttemptedAt: row.executionAttemptedAt,
        approvedSnapshot: { equals: row.approvedSnapshot as Prisma.InputJsonObject ?? Prisma.DbNull } },
      data: { ...data, updatedAt: row.updatedAt }
    });
    if (!changed.count) throw new ConflictException("This draft changed since you opened it.");
    Object.assign(row, data);
  }
  return row;
}
