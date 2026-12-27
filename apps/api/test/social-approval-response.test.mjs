import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import * as receipts from "../../../packages/shared/src/social/receipt.ts";

// Exercise the HTTP projection before a Nest build. Only email responses need
// the compliance footer and its validation dependencies.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "../booking-agent/outbound-compliance") {
      return { shortCircuit: true, url: "data:text/javascript,export const optOutSentence='Test footer'" };
    }
    return next(specifier, context);
  }
});
const { presentApprovalResponse } = await import("../src/approvals/approval-response.ts");
hooks.deregister();

test("Carry out preserves the no-account receipt without exposing provider details", () => {
  const project = noConnectedAccount => presentApprovalResponse({
    actionType: "social_post_batch", status: "executed",
    payload: { executionResult: { noConnectedAccount, results: [], error: "private provider detail" } }
  });
  const approval = project(true);
  assert.deepEqual(approval.payload.executionResult, { noConnectedAccount: true, results: [] });
  assert.equal(receipts.socialApprovedWithoutAccount(approval), true);
  for (const flag of [undefined, false, "true"]) {
    assert.deepEqual(project(flag).payload.executionResult, { results: [] });
    assert.equal(receipts.socialApprovedWithoutAccount(project(flag)), false);
  }
  assert.equal(receipts.socialApprovedWithoutAccount({ ...approval, status: "failed" }), false);
  assert.equal(receipts.socialApprovedWithoutAccount({ ...approval, actionType: "outbound_email_batch" }), false);
});
