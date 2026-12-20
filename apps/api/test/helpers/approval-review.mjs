import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const { approvalContentHash, freezeApproval } = createRequire(import.meta.url)("../../dist/approvals/approval-content-hash.js");

export function review(row) {
  return { expectedRevision: row.revision, contentHash: approvalContentHash(row), idempotencyKey: randomUUID() };
}

export function boundFixture(row) {
  return { ...row, revision: 1, contentHash: approvalContentHash(row), executionState: "none", executionClaimId: null,
    approvedSnapshot: row.status === "approved" ? freezeApproval(row) : null };
}

export function decisionFixture(find) {
  return {
    $queryRaw: async (_, id, artistId) => [await find({ where: { id, artistId } })].filter(Boolean),
    $executeRaw: async () => 1,
    approvalDecision: { findUnique: async () => null, findFirst: async () => null, create: async ({ data }) => data }
  };
}

// Each invocation represents a fresh review in the older workflow scenarios.
// Race tests retain the original input instead.
export function reviewed(service, defaultOperatorId) {
  async function binding(artistId, id) {
    return review(await service.get(artistId, id));
  }
  return {
    async approve(artistId, id, email, operatorId, options) {
      return service.approve(artistId, id, email, operatorId ?? defaultOperatorId, { ...options, ...await binding(artistId, id) });
    },
    async reject(artistId, id, email, reason, operatorId) {
      return service.reject(artistId, id, email, reason, operatorId ?? defaultOperatorId, await binding(artistId, id));
    },
    async executeApproved(artistId, id, email, options) {
      return service.executeApproved(artistId, id, email, { actorOperatorId: defaultOperatorId, ...options, ...await binding(artistId, id) });
    }
  };
}
