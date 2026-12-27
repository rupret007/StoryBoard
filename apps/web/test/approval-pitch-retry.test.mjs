import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { campaignRetryHref } = loadWebModule("../src/app/(app)/approvals/approvals-client.tsx", {
  imports: {
    "@storyboard/ui": {},
    "lucide-react": {},
    "next/navigation": {},
    "@/components/grok-bot-review-details": {},
    "@/lib/api": {},
    "./approval-email-preview": {},
    "./pitch-sends": {}
  }
});

const approval = {
  actionType: "outbound_email_send_batch",
  campaignId: "test-campaign",
  lifecycleStage: "failed_needs_reconciliation",
  executionAttemptedAt: "2026-12-06T08:00:00.000Z",
  deliverySummary: { total: 2, sent: 1, failed: 1, pending: 0, sending: 0, drafted: 0, unknown: 0 }
};

test("only a campaign with fully recorded send outcomes offers a new approval for the rejected emails", () => {
  assert.equal(campaignRetryHref(approval), "/booking?tab=campaigns#campaign-test-campaign");
  assert.equal(campaignRetryHref({ ...approval, campaignId: null }), null);
  assert.equal(campaignRetryHref({ ...approval, lifecycleStage: "reconciled_external_effect" }), null);
  assert.equal(campaignRetryHref({ ...approval, executionAttemptedAt: null }), null);
  assert.equal(campaignRetryHref({
    ...approval, deliverySummary: { ...approval.deliverySummary, total: 3, unknown: 1 }
  }), null);
});
