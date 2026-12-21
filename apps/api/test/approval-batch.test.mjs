import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { approveApprovalBatch, APPROVAL_BATCH_MAX_ITEMS } = require("../dist/approvals/approval-batch.js");
const { ApprovalsController } = require("../dist/approvals/approvals.controller.js");
const { ForbiddenException, NotFoundException, BadRequestException } = require("@nestjs/common");

// Two bands. Rows carry their band so the scoped lookup can deny across bands.
function world() {
  const rows = new Map([
    ["a-pitch", { id: "a-pitch", artistId: "band-a", status: "pending", actionType: "outbound_email_batch" }],
    ["a-follow", { id: "a-follow", artistId: "band-a", status: "proposed", actionType: "outbound_email_batch" }],
    ["a-post", { id: "a-post", artistId: "band-a", status: "pending", actionType: "social_post_batch" }],
    ["a-done", { id: "a-done", artistId: "band-a", status: "approved", actionType: "outbound_email_batch" }],
    ["a-rejected", { id: "a-rejected", artistId: "band-a", status: "rejected", actionType: "outbound_email_batch" }],
    ["b-pitch", { id: "b-pitch", artistId: "band-b", status: "pending", actionType: "outbound_email_batch" }]
  ]);
  const audits = [];
  const approved = [];
  const deps = (artistId, { owner = true, boom = null } = {}) => ({
    artistId,
    load: async (id) => { const row = rows.get(id); return row && row.artistId === artistId ? { ...row } : null; },
    approveOne: async (id, batchKey) => {
      const row = rows.get(id);
      if (row.actionType === "social_post_batch" && !owner) throw new ForbiddenException("Social approval and execution require an owner.");
      if (boom === id) throw new Error("database unavailable");
      row.status = "approved";
      approved.push(id);
      audits.push({ artistId, approvalId: id, action: "approval.approved", metadata: { batchKey } });
    },
    audit: async (entry) => { audits.push({ artistId, ...entry }); }
  });
  return { rows, audits, approved, deps };
}

test("batch approves each item separately and writes one audit record per item", async () => {
  const w = world();
  const result = await approveApprovalBatch(["a-pitch", "a-follow"], "batch-0001", w.deps("band-a"));
  assert.deepEqual(w.approved, ["a-pitch", "a-follow"]);
  assert.equal(result.approved, 2);
  assert.equal(result.complete, true);
  assert.deepEqual(w.audits.map((entry) => [entry.approvalId, entry.action]), [["a-pitch", "approval.approved"], ["a-follow", "approval.approved"]]);
  assert.ok(w.audits.every((entry) => entry.metadata.batchKey === "batch-0001"));
});

test("an approval from another band is denied as not found and never approved", async () => {
  const w = world();
  const result = await approveApprovalBatch(["b-pitch", "a-pitch"], "batch-0002", w.deps("band-a"));
  assert.equal(w.rows.get("b-pitch").status, "pending");
  assert.deepEqual(w.approved, ["a-pitch"]);
  assert.deepEqual(result.results.map((item) => item.outcome), ["not_found", "approved"]);
  assert.equal(result.complete, false);
  const denied = w.audits.find((entry) => entry.approvalId === "b-pitch");
  assert.equal(denied.artistId, "band-a");
  assert.equal(denied.severity, "warning");
  assert.equal(denied.action, "approval.batch_item_not_found");
  // The message must not reveal that the row exists elsewhere.
  assert.equal(result.results[0].message, "Approval not found for this band.");
});

test("running the same batch twice is idempotent", async () => {
  const w = world();
  await approveApprovalBatch(["a-pitch", "a-done"], "batch-0003", w.deps("band-a"));
  const again = await approveApprovalBatch(["a-pitch", "a-done"], "batch-0003", w.deps("band-a"));
  assert.deepEqual(w.approved, ["a-pitch"]);
  assert.deepEqual(again.results.map((item) => item.outcome), ["already_approved", "already_approved"]);
  assert.equal(again.complete, true);
  assert.equal(again.alreadyApproved, 2);
});

test("duplicate ids in one request are approved once", async () => {
  const w = world();
  const result = await approveApprovalBatch(["a-pitch", "a-pitch"], "batch-0004", w.deps("band-a"));
  assert.equal(result.requested, 1);
  assert.deepEqual(w.approved, ["a-pitch"]);
});

test("partial failure is reported per item and does not stop later items", async () => {
  const w = world();
  const result = await approveApprovalBatch(["a-pitch", "a-post", "a-follow", "a-rejected"], "batch-0005", w.deps("band-a", { owner: false, boom: "a-pitch" }));
  assert.deepEqual(result.results.map((item) => [item.approvalId, item.outcome]), [
    ["a-pitch", "failed"], ["a-post", "forbidden"], ["a-follow", "approved"], ["a-rejected", "not_pending"]
  ]);
  assert.equal(result.approved, 1);
  assert.equal(result.failed, 3);
  assert.doesNotMatch(JSON.stringify([result, w.audits]), /database unavailable/);
  assert.equal(result.complete, false);
  assert.equal(w.rows.get("a-post").status, "pending");
});

test("a failed attempt audit cannot interrupt later independent decisions", async () => {
  const w = world();
  const deps = { ...w.deps("band-a"), audit: async () => { throw new Error("audit down"); } };
  const result = await approveApprovalBatch(["a-rejected", "a-pitch"], "batch-0006", deps);
  assert.equal(result.approved, 1);
});

test("a not found error from the single approval path is reported, not thrown", async () => {
  const w = world();
  const deps = { ...w.deps("band-a"), approveOne: async () => { throw new NotFoundException("Approval not found"); } };
  const result = await approveApprovalBatch(["a-pitch"], "batch-0007", deps);
  assert.equal(result.results[0].outcome, "not_found");
});

function controllerFixture({ canMutate = true } = {}) {
  const calls = [];
  const approvals = { auditRefusal: async () => {}, approveBatch: async (...args) => { calls.push(args); return { batchKey: args[2], requested: args[1].length, approved: args[1].length, alreadyApproved: 0, failed: 0, complete: true, results: [] }; } };
  const membership = { resolveArtistId: async (_op, _session, header) => header };
  const roles = { assertCanMutateWorkflow: async () => { if (!canMutate) throw new ForbiddenException("read only"); }, getRole: async () => "owner" };
  return { calls, controller: new ApprovalsController(approvals, membership, roles) };
}
const operator = { id: "op-1", email: "owner@example.test" };

const items = ["a-pitch", "a-follow"].map(id => ({ id, expectedRevision: 1, contentHash: "a".repeat(64) }));

test("batch route resolves the band from membership and passes the actor", async () => {
  const f = controllerFixture();
  await f.controller.batchApprove({ items, batchKey: "client-key-12345678" }, operator, {}, "band-a");
  assert.deepEqual(f.calls[0].slice(0, 2), ["band-a", items]);
  assert.equal(f.calls[0][2], "client-key-12345678");
  assert.deepEqual(f.calls[0].slice(3), ["owner@example.test", "op-1"]);
});

test("batch route requires a batch key and rejects viewers, empty, oversized, and unknown bodies", async () => {
  const f = controllerFixture();
  await assert.rejects(f.controller.batchApprove({ items }, operator, {}, "band-a"), BadRequestException);
  await assert.rejects(controllerFixture({ canMutate: false }).controller.batchApprove({ approvalIds: ["x"] }, operator, {}, "band-a"), ForbiddenException);
  for (const body of [{ approvalIds: [] }, { approvalIds: Array.from({ length: APPROVAL_BATCH_MAX_ITEMS + 1 }, (_, i) => `id${i}`) }, { approvalIds: ["x"], send: true }, {}]) {
    await assert.rejects(f.controller.batchApprove(body, operator, {}, "band-a"), BadRequestException);
  }
});

test("batch approval source records one audit per item and never sends", async () => {
  const { readFileSync } = await import("node:fs");
  const service = readFileSync(new URL("../src/approvals/approvals.service.ts", import.meta.url), "utf8");
  const batch = readFileSync(new URL("../src/approvals/approval-batch.ts", import.meta.url), "utf8");
  assert.match(service, /approveOne: \(id, key\) => this\.approve\(artistId, id, actorLabel, actorOperatorId, \{ .*send: false, batchKey: key \}\)/);
  assert.match(service, /"approval.approved"/);
  assert.match(batch, /if \(outcome === "approved"\) return;/);
  assert.doesNotMatch(service, /approveBatch[\s\S]{0,400}send: true/);
});

test("a concurrent approval is reported as already approved without a second decision", async () => {
  const w = world();
  const deps = w.deps("band-a");
  deps.approveOne = async (id) => {
    w.rows.get(id).status = "approved";
    throw new BadRequestException("Approval is not pending");
  };
  const result = await approveApprovalBatch(["a-pitch"], "batch-race", deps);
  assert.equal(result.alreadyApproved, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(w.approved, []);
});
