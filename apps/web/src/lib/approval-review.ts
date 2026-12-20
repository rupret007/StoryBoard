import type { ApprovalRequest } from "./types";

const requests = new Map<string, string>();

export function reviewKey(binding: unknown) {
  const fingerprint = JSON.stringify(binding);
  let key = requests.get(fingerprint);
  if (!key) {
    key = crypto.randomUUID();
    requests.set(fingerprint, key);
  }
  return key;
}

export function reviewedAction(row: Pick<ApprovalRequest, "id" | "revision" | "contentHash">,
  action: string, extra: Record<string, unknown> = {}) {
  return {
    method: "POST",
    headers: { "Idempotency-Key": reviewKey([row.id, row.revision, row.contentHash, action, extra]) },
    json: { ...extra, expectedRevision: row.revision, contentHash: row.contentHash }
  };
}
