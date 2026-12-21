import { randomUUID } from "node:crypto";

export function reviewApproval(row: { revision: number; contentHash: string }) {
  return { expectedRevision: row.revision, contentHash: row.contentHash, idempotencyKey: randomUUID() };
}
