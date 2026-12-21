import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import controllers from "../dist/approvals/approvals.controller.js";
import services from "../dist/approvals/approvals.service.js";
import { boundFixture, decisionFixture, review } from "./helpers/approval-review.mjs";

const actor = { id: "op", email: "op@example.test" };
const row = boundFixture({ artistId: "band", id: "draft", actionType: "drive_ensure_folder", payload: { folderName: "Files" }, status: "pending" });
const input = review(row);
const roles = { assertCanMutateWorkflow: async () => {}, getRole: async () => "owner" };
const calls = [];
const controller = new controllers.ApprovalsController({
  approve: async (...args) => { calls.push(["approve", args.at(-1)]); return row; },
  executeApproved: async (...args) => { calls.push(["execute", args.at(-1)]); return row; }
}, { resolveArtistId: async () => "band" }, roles);

test("legacy routes never manufacture missing review data or keys", async () => {
  for (const key of Object.keys(input)) {
    const body = { ...input };
    delete body[key];
    for (const invoke of [
      () => controller.approve(row.id, actor, {}, "band", body),
      () => controller.reject(row.id, body, actor, {}, "band"),
      () => controller.execute(row.id, body, actor, {}, "band")
    ]) await assert.rejects(invoke, e => e.getStatus() === 409 && e.getResponse().code === "revision_required");
  }
  assert.deepEqual(calls, []);
});

test("approve and execute are separate and accept reviewed headers", async () => {
  const req = { headers: { "idempotency-key": input.idempotencyKey, "x-expected-revision": "1", "if-match": input.contentHash } };
  await controller.approve(row.id, actor, req, "band");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].idempotencyKey, input.idempotencyKey);
  await controller.execute(row.id, review(row), actor, {}, "band");
  assert.deepEqual(calls.map(([action]) => action), ["approve", "execute"]);
});

test("viewers leave only an audit, and a conflicting key never changes the request", async () => {
  const audit = [];
  let role = "viewer";
  const client = { ...decisionFixture(async () => row), $transaction: fn => fn(client),
    artistMembership: { findUnique: async () => ({ role }) },
    auditEvent: { create: ({ data }) => audit.push(data) } };
  client.approvalDecision.create = () => assert.fail("unexpected decision");
  const service = new services.ApprovalsService({ client });
  const decide = () => service.decisions.decide("band", row.id, actor, { ...input, decision: "approve", surface: "web_approvals" });
  assert.equal((await decide()).outcome, "forbidden");
  assert.equal(audit[0].metadata.outcome, "forbidden");
  role = "owner";
  client.approvalDecision.findUnique = () => ({ requestFingerprint: "different" });
  assert.equal((await decide()).outcome, "idempotency_conflict");
});

test("web entry points determine audit surface and viewer refusals are audited", async () => {
  const surfaces = [], refusals = [];
  const routes = new controllers.ApprovalsController({
    decisions: { decide: async (_band, _id, _actor, request) => {
      surfaces.push(request.surface);
      return { outcome: "applied", approval: row };
    } },
    auditRefusal: async (...args) => refusals.push(args)
  }, { resolveArtistId: async () => "band" }, { ...roles });
  await routes.decide(row.id, { ...input, decision: "approve", surface: "automation" }, actor, {});
  await routes.quick(row.id, "approve", input, actor, {});
  assert.deepEqual(surfaces, ["web_approvals", "web_quick"]);
  routes.roles.assertCanMutateWorkflow = async () => { throw new Error("viewer"); };
  await assert.rejects(routes.approve(row.id, actor, {}, "band", input), /viewer/);
  assert.deepEqual(refusals, [["band", row.id, actor, "approve"]]);
});
