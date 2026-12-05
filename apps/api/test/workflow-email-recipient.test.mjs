import test from "node:test";
import assert from "node:assert/strict";
import mod from "../dist/workflow-automation/workflow-email.service.js";

const { WorkflowEmailService } = mod;

function harness() {
  const drafts = [];
  const audits = [];
  const prisma = { client: { operator: { findUnique: async () => ({ workflowEmailEnabled: true }) } } };
  const registry = {
    resolveForArtist: async () => ({
      gmail: {
        mode: "real",
        draftMessage: async (message) => {
          // Mirrors Gmail: a To header without a real domain is rejected.
          if (!/@[^@]+\.[a-z]{2,}$/i.test(message.to)) throw new Error("Invalid To header");
          drafts.push(message);
          return { draftId: `d${drafts.length}` };
        }
      }
    })
  };
  const audit = { log: async (row) => { audits.push(row); } };
  return { service: new WorkflowEmailService(prisma, registry, audit), drafts, audits };
}

const input = (email) => ({
  artistId: "band-1", recipient: { operatorId: "op-1", email }, subject: "Integration connection updated",
  body: "The google connection for this artist was updated.", auditAction: "workflow.email.integration_changed", auditMetadata: { provider: "google" }
});

test("a Dev-login @localhost operator is skipped, not sent to Gmail, and the skip is audited", async () => {
  const { service, drafts, audits } = harness();
  const result = await service.draftForOperatorIfEnabled(input("dev@localhost"));
  assert.deepEqual(result, { mode: "skipped", skipped: "undeliverable_recipient" });
  assert.equal(drafts.length, 0, "Gmail is never asked to draft to a local identity");
  assert.deepEqual(audits.map((row) => row.action), ["workflow.email.integration_changed.skipped"]);
  assert.equal(audits[0].metadata.reason, "malformed");
  assert.equal(JSON.stringify(audits).includes("dev@localhost"), false, "the address itself is not written to the audit");
});

test("a real mailbox still gets the draft (never a send)", async () => {
  const { service, drafts, audits } = harness();
  const result = await service.draftForOperatorIfEnabled(input("owner@band.com"));
  assert.deepEqual(result, { mode: "real", draftId: "d1" });
  assert.equal(drafts.length, 1);
  assert.deepEqual(audits.map((row) => row.action), ["workflow.email.integration_changed"]);
});

test("a genuine Gmail failure is still surfaced and audited as failed", async () => {
  const { service, audits } = harness();
  service["registry"] = { resolveForArtist: async () => ({ gmail: { mode: "real", draftMessage: async () => { throw new Error("quota"); } } }) };
  await assert.rejects(service.draftForOperatorIfEnabled(input("owner@band.com")), /quota/);
  assert.deepEqual(audits.map((row) => row.action), ["workflow.email.integration_changed.failed"]);
});
