import { createHash } from "node:crypto";
import { approvalContentCanonical, approvalEnvelope } from "@storyboard/shared";
import type { ApprovalRequest, Prisma } from "../generated/prisma/client";

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
type Source = { id: string; actionType: string; payload: unknown };
export function approvalContentHash(row: Source) {
  return sha256(approvalContentCanonical(approvalEnvelope(row)));
}

export function freezeApproval(row: Source) {
  return { actionType: row.actionType, payload: row.payload } as Prisma.InputJsonObject;
}

export function frozenSource(row: ApprovalRequest) {
  const snapshot = row.approvedSnapshot;
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  return typeof snapshot.actionType === "string" && "payload" in snapshot
    ? { ...row, actionType: snapshot.actionType, payload: snapshot.payload as Prisma.JsonValue } : null;
}

// Upgrade the SQL seed (or a newly inserted null) without overwriting an
// intervening edit or changing updatedAt, which other workflows compare.
export async function bindApproval<T extends ApprovalRequest>(db: Pick<Prisma.TransactionClient, "approvalRequest">, row: T): Promise<T> {
  const frozen = frozenSource(row);
  const source = frozen ?? row;
  const contentHash = approvalContentHash(source);
  const snapshot = !frozen && row.status === "approved" && !row.executionAttemptedAt && !row.contentHash;
  if (row.revision && (row.contentHash !== contentHash || snapshot)) {
    const data = { contentHash, ...(snapshot ? { approvedSnapshot: freezeApproval(row) } : {}) };
    await db.approvalRequest.updateMany({
      where: { id: row.id, artistId: row.artistId, revision: row.revision, contentHash: row.contentHash,
        status: row.status, updatedAt: row.updatedAt },
      data: { ...data, updatedAt: row.updatedAt }
    });
    Object.assign(row, data);
  }
  if (frozen && row.status === "approved" && !row.executionAttemptedAt) {
    row.actionType = frozen.actionType;
    const live = row.payload;
    const preview = live && typeof live === "object" && !Array.isArray(live) && live.dryRunPreview;
    row.payload = preview ? { ...(frozen.payload as object), dryRunPreview: preview } : frozen.payload;
  }
  return row;
}
