import assert from "node:assert/strict";
import test from "node:test";
import { draftAnonymizedProof, proofContainsIdentity } from "../dist/monthly-proof.js";

test("anonymized proof uses counts only and stays an unpublished draft", () => {
  const forbidden = ["Rad Dad", "Stalemate", "The Blue Room", "pat@example.test", "Alex Rivera"];
  const draft = draftAnonymizedProof({
    month: "2026-12",
    pitchesSent: 4,
    repliesReceived: 2,
    showsBooked: 1,
    settlementNetMinor: 12500,
    payoutsMinor: 8000,
    currency: "USD"
  }, forbidden);

  assert.equal(draft.status, "draft");
  assert.equal(draft.pendingOwnerApproval, true);
  assert.equal(draft.published, false);
  assert.match(draft.snippet, /Pending owner approval/);
  assert.match(draft.snippet, /Not published/);
  assert.equal(proofContainsIdentity(draft.snippet, forbidden), false);
  for (const token of forbidden) {
    assert.equal(draft.snippet.toLowerCase().includes(token.toLowerCase()), false);
  }
});
