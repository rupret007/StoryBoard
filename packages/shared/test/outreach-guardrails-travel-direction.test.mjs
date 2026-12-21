import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, codes, intent } from "./fixtures/outreach/evaluate.mjs";

test("an invitation home conflicts with a venue visit, a separate reciprocal offer to a band works", () => {
  const body = "We’re heading to OKC.\n\nWe can get you a show in Dallas.";
  assert.ok(codes({ body }, { homeCity: "Dallas" }).includes("swap_offer_to_non_band"));
  assert.equal(evaluate({ body, intent: { ...intent, recipientKind: "local_band", askKind: "show_swap" } },
    { recipientKind: "local_band", homeCity: "Dallas" }).verdict, "pass");
  assert.ok(codes({ body: "We’re a Denton band playing OKC and Dallas shows." }).includes("direction_ambiguous_sentence"));
  assert.ok(codes({ body: "Come play Denton." }).includes("contradictory_travel_claim"));
});
