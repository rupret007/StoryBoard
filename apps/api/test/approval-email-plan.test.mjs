import test from "node:test";
import assert from "node:assert/strict";
import mod from "../dist/workflow-automation/approval-email-plan.js";

const { APPROVAL_CREATED_EMAIL_WINDOW_MS, approvalEmailPlan, decideApprovalEmail } = mod;

const copy = { title: "New approval: Pitch to Example Hall", body: "An approval was created." };
const deps = (over = {}) => ({ recentCreatedDraft: async () => false, pendingCount: async () => 1, ...over });

test("only a new approval or a failed execution can earn an email draft", () => {
  assert.equal(approvalEmailPlan("failed"), "send");
  assert.equal(approvalEmailPlan("created"), "once_per_burst");
  assert.equal(approvalEmailPlan("something_new"), "once_per_burst");
  for (const event of ["approved", "rejected", "executed"]) assert.equal(approvalEmailPlan(event), "none", event);
});

test("approve, reject and execute never ask for a draft or touch the database", async () => {
  for (const event of ["approved", "rejected", "executed"]) {
    const result = await decideApprovalEmail(event, copy, {
      recentCreatedDraft: async () => { throw new Error("should not look"); },
      pendingCount: async () => { throw new Error("should not look"); }
    });
    assert.deepEqual(result, { send: false, reason: "event_not_emailed" });
  }
});

test("a failure always gets its own draft with its own words", async () => {
  const failed = { title: "Approval execution failed: Pitch", body: "Execution failed." };
  const result = await decideApprovalEmail("failed", failed, deps({ recentCreatedDraft: async () => true }));
  assert.deepEqual(result, { send: true, subject: failed.title, body: failed.body });
});

test("one new approval keeps its own draft", async () => {
  assert.deepEqual(await decideApprovalEmail("created", copy, deps()), { send: true, subject: copy.title, body: copy.body });
});

test("a burst of approvals gets one draft that says how many are waiting", async () => {
  const result = await decideApprovalEmail("created", copy, deps({ pendingCount: async () => 28 }));
  assert.equal(result.send, true);
  assert.equal(result.subject, "28 approvals are waiting for your decision");
  assert.match(result.body, /newest is: Pitch to Example Hall/);
});

test("the rest of the burst is skipped", async () => {
  assert.deepEqual(await decideApprovalEmail("created", copy, deps({ recentCreatedDraft: async () => true, pendingCount: async () => 28 })), { send: false, reason: "already_drafted_this_burst" });
});

test("the burst window is half an hour", () => {
  assert.equal(APPROVAL_CREATED_EMAIL_WINDOW_MS, 30 * 60_000);
});
