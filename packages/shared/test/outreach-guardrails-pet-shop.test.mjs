import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, codes, intent } from "./fixtures/outreach/evaluate.mjs";
import original from "./fixtures/outreach/pet-shop-2026-12-19.json" with { type: "json" };

test("the reconstructed pitch has exactly five findings and the corrected pitch passes", () => {
  assert.equal(original.reconstructed, true);
  assert.equal(evaluate(original).verdict, "block");
  assert.deepEqual(codes(original), ["target_city_missing", "travel_direction_missing", "ask_kind_ambiguous",
    "unconfirmed_entity_named", "unconfirmed_entity_named"]);
  assert.equal(evaluate().verdict, "pass");
  assert.equal(evaluate({ body: "Hello", intent: null }).verdict, "pass");
});
