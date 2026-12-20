import type { ApprovalRequest } from "./types";

export function reviewedAction(row: Pick<ApprovalRequest, "revision" | "contentHash">, extra: Record<string, unknown> = {}) {
  return {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
    json: { ...extra, expectedRevision: row.revision, contentHash: row.contentHash }
  };
}
