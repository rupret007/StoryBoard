import type { ApprovalRequest } from "./types";

// Kept on globalThis so api.ts can retire a key after a known response without importing this file.
const reviewKeyStore = globalThis as { __bandduderApprovalReviewKeys?: Map<string, string> };
const requests = (reviewKeyStore.__bandduderApprovalReviewKeys ??= new Map<string, string>());

export function reviewKey(binding: unknown) {
  const fingerprint = JSON.stringify(binding);
  let key = requests.get(fingerprint);
  if (!key) {
    key = crypto.randomUUID();
    requests.set(fingerprint, key);
  }
  return key;
}

export function finishReview(key: string) {
  // forEach, not for..of: the web unit harness downlevels Map iteration to a no-op.
  requests.forEach((pending, binding) => {
    if (key === pending) requests.delete(binding);
  });
}

export function reviewedAction(row: Pick<ApprovalRequest, "id" | "revision" | "contentHash">,
  action: string, extra: Record<string, unknown> = {}) {
  return {
    method: "POST",
    headers: { "Idempotency-Key": reviewKey([row.id, row.revision, row.contentHash, action, extra]) },
    json: { ...extra, expectedRevision: row.revision, contentHash: row.contentHash }
  };
}
