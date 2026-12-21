import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { outboundEmailBatchPayloadSchema } from "@storyboard/shared";
const require = createRequire(import.meta.url);
const { cardSource, delivery } = require("../dist/approvals/approval-card.projector.js");
const { ApprovalsController } = require("../dist/approvals/approvals.controller.js");
const { ConflictException } = require("@nestjs/common");

test("single threaded card locks the recipient and excludes headers and credentials", () => {
  const message = { subject: "Subject", body: "Body", to: "buyer@example.test", threadId: "source", headers: { secret: "private" } };
  const row = { actionType: "outbound_email_batch", payload: { drafts: [{ message }] } };
  const source = cardSource(row, false);
  assert.equal(source.recipientLocked, true);
  assert.equal(source.threadId, "source");
  assert.doesNotMatch(JSON.stringify(source), /private/);
  row.payload.drafts.push({ message });
  assert.throws(() => cardSource(row, false), /full approval/);
});

test("only a real confirmed message receipt verifies sending", () => {
  const result = { gmailMode: "real", sent: [{ status: "sent", messageId: "receipt" }] };
  const row = { status: "executed", executionState: "confirmed", actionType: "outbound_email_send_batch", payload: { executionResult: result } };
  assert.equal(delivery(row), "sent");
  assert.equal(delivery({ ...row, executionState: "unknown" }), "uncertain");
  assert.equal(delivery({ ...row, executionState: "pending" }), "pending");
  assert.equal(delivery({ ...row, executionState: "failed" }), "failed");
  result.sent[0].messageId = "";
  assert.equal(delivery(row), "uncertain");
  result.gmailMode = "mock";
  assert.equal(delivery(row), "simulated");
});

test("an executed draft batch without a confirmed draft receipt reports uncertain, not drafted", () => {
  const row = { status: "executed", executionState: "confirmed", actionType: "outbound_email_batch",
    payload: { executionResult: { gmailMode: "real" } } };
  assert.equal(delivery(row), "uncertain");
  assert.equal(delivery({ ...row, payload: { executionResult: { gmailMode: "real", drafts: [] } } }), "uncertain");
  assert.equal(delivery({ ...row, payload: { executionResult: { gmailMode: "real", drafts: [{ preview: "Hello" }] } } }), "uncertain");
  const withReceipt = { ...row, payload: { executionResult: { gmailMode: "real", drafts: [{ draftId: "draft-1", preview: "Hello" }] } } };
  assert.equal(delivery(withReceipt), "drafted");
  const withIdOnly = { ...row, payload: { executionResult: { gmailMode: "real", drafts: [{ id: "draft-1" }] } } };
  assert.equal(delivery(withIdOnly), "drafted");
});

test("Ask only attaches a card for a payload that parses the same way GET /card does", () => {
  const draft = (overrides = {}) => ({ to: "buyer@example.test", subject: "Opening slot", body: "Hi, we would love to play.", ...overrides });
  const single = { drafts: [{ message: draft() }] };
  const multi = { drafts: [{ message: draft() }, { message: draft({ to: "other@example.test" }) }] };
  const malformed = { drafts: [{ message: draft({ subject: "" }) }] };
  assert.equal(outboundEmailBatchPayloadSchema.safeParse(single).success, true);
  // cardSource accepts the same single-draft payload that Ask's guard now parses.
  const source = cardSource({ actionType: "outbound_email_batch", payload: single }, false);
  assert.equal(source.message.to, "buyer@example.test");
  // A batch with more than one draft parses, but neither Ask nor GET /card opens it as a single card.
  const parsedMulti = outboundEmailBatchPayloadSchema.safeParse(multi);
  assert.equal(parsedMulti.success, true);
  assert.equal(parsedMulti.data.drafts.length, 2);
  assert.throws(() => cardSource({ actionType: "outbound_email_batch", payload: multi }, false), /full approval/);
  // A malformed draft (e.g. an empty subject) fails the shared schema exactly like cardSource's own parse gate.
  assert.equal(outboundEmailBatchPayloadSchema.safeParse(malformed).success, false);
  assert.throws(() => cardSource({ actionType: "outbound_email_batch", payload: malformed }, false), /full approval/);
});

test("card telemetry excludes contact and body sentinels and cannot change a conflict", async () => {
  const events = [];
  const controller = new ApprovalsController({ mutateCard: async () => { throw new ConflictException(); } },
    { resolveArtistId: async () => "band" }, { assertCanMutateWorkflow: async () => {} },
    { captureFor: (_operator, _band, event, props) => { events.push([event, props]); throw new Error("offline"); } });
  await assert.rejects(controller.updateCard("id", { expectedRevision: 1, contentHash: "a".repeat(64), decision: "edit",
    mailbox: "mock", idempotencyKey: "unique-review-key", to: "sentinel@example.test", subject: "SENTINEL", body: "BODY_SENTINEL" },
    { id: "actor" }, {}), error => error.getStatus() === 409);
  assert.equal(events.length, 2);
  assert.equal(events[1][1].outcome, "stale");
  assert.doesNotMatch(JSON.stringify(events), /sentinel/i);
});
