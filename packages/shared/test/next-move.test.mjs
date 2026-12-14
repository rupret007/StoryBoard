import assert from "node:assert/strict";
import test from "node:test";
import {
  NEXT_MOVE_POLICY_VERSION, OFFER_MOVE_ACTIONS, bookingHealthLabel, counterOffers, evaluateOffer, offerMove, offerMoves, recommendedCounter
} from "../dist/index.js";

const evaluation = (over = {}) => ({
  verdict: "strong", nextStep: { kind: "accept" }, currency: "USD", date: "2026-12-18",
  takeHome: { lowMinor: 60000, highMinor: 60000 }, minimumTakeHomeMinor: null, ...over
});
const offer = (id, over = {}, extra = {}) => ({ id, title: `Offer ${id}`, evaluation: evaluation(over), ...extra });

test("the move follows the Offer Check verdict, one move per offer", () => {
  assert.equal(NEXT_MOVE_POLICY_VERSION, "next_move_v1");
  assert.deepEqual([...OFFER_MOVE_ACTIONS], ["accept", "counter", "ask", "compare", "wait"]);
  const strong = offerMove(offer("a"));
  assert.equal(strong.action, "accept");
  assert.equal(strong.verdictLabel, "Strong");
  assert.equal(strong.policy, "next_move_v1");
  assert.match(strong.reason, /clears your fee floor by at least 20%/);
  assert.equal(offerMove(offer("b", { verdict: "fair" })).action, "accept");
  assert.equal(offerMove(offer("c", { verdict: "unclear", nextStep: { kind: "clarify", question: "guarantee" } })).action, "ask");
  const below = offerMove(offer("d", { verdict: "below_floor", nextStep: { kind: "counter", amountMinor: 50000 } }));
  assert.equal(below.action, "counter");
  assert.deepEqual(below.counter, { tier: null, amountMinor: 50000, currency: "USD", basis: "Your saved fee floor." });
  assert.match(below.reason, /Counter at \$500\.00/);
});

test("a strong offer is never told to counter; a richer same-night offer makes it compare", () => {
  const moves = offerMoves([
    offer("rusty", { takeHome: { lowMinor: 60000, highMinor: 60000 } }),
    offer("other", { takeHome: { lowMinor: 80000, highMinor: 80000 } }),
    offer("elsewhere", { date: "2026-12-19", takeHome: { lowMinor: 90000, highMinor: 90000 } })
  ]);
  assert.equal(moves.rusty.action, "compare");
  assert.deepEqual(moves.rusty.rival, { id: "other", title: "Offer other", payMinor: 80000, currency: "USD" });
  assert.equal(moves.other.action, "accept", "the higher offer is not pointed at the lower one");
  assert.equal(moves.elsewhere.action, "accept", "a different night is no rival");
  assert.notEqual(moves.rusty.action, "counter");
});

test("a waiting draft means wait, whatever the verdict", () => {
  assert.equal(offerMove(offer("a", {}, { draftWaiting: true })).action, "wait");
  assert.equal(offerMove(offer("b", { verdict: "below_floor", nextStep: { kind: "counter", amountMinor: null } }, { draftWaiting: true })).action, "wait");
});

test("same inputs give the same move", () => {
  const inputs = [offer("x"), offer("y", { takeHome: { lowMinor: 70000, highMinor: 70000 } })];
  assert.deepEqual(offerMoves(inputs), offerMoves(inputs.slice().reverse()));
});

test("the recommended counter comes from the counter options, with its own basis line", () => {
  const input = { terms: { kind: "guarantee", guaranteeMinor: 30000, currency: "USD" }, floor: { amountMinor: 50000, currency: "USD", approved: true }, driveMinutes: 0, date: "2027-03-13" };
  const evaluated = evaluateOffer(input);
  const counters = counterOffers(input, evaluated);
  assert.equal(counters.status, "ready");
  const target = counters.options.find((row) => row.tier === "target");
  const safe = counters.options.find((row) => row.tier === "safe");
  assert.match(target.basis, new RegExp(`above the \\$${(safe.amountMinor / 100).toFixed(2)} safe ask`), "the 15% line names the safe amount it steps from");
  assert.match(counters.options.find((row) => row.tier === "stretch").basis, new RegExp(`above the \\$${(target.amountMinor / 100).toFixed(2)} target`));
  const recommended = recommendedCounter(evaluated, counters);
  assert.equal(recommended.tier, counters.recommended);
  assert.equal(recommended.basis, counters.options.find((row) => row.tier === counters.recommended).basis);
  assert.deepEqual(offerMove({ id: "o", title: "O", evaluation: evaluated, counters }).counter, recommended);
});

test("booking health is never Healthy while Urgent items exist", () => {
  assert.equal(bookingHealthLabel(95, 0), "Healthy");
  assert.equal(bookingHealthLabel(95, 2), "Attention");
  assert.equal(bookingHealthLabel(60, 1), "Attention");
  assert.equal(bookingHealthLabel(40, 0), "At risk");
});
