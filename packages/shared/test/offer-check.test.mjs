import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_BAND_RULES, bookingCopyLintViolations, offerChecks } from "../dist/index.js";

const rules = (patch = {}) => ({ ...EMPTY_BAND_RULES, preferredNights: [], regions: [], playbook: [], ...patch });
const offer = (id, patch = {}) => ({ id, title: `${id} offer`, status: "proposed", feeMinor: 40000, currency: "USD", date: "2027-03-13", ...patch });

test("with no rules set, nothing passes or fails and no counter is invented", () => {
  const result = offerChecks([offer("a")], rules(), false, false);
  assert.deepEqual(result.a.unset, ["fee_floor", "night", "drive", "set_length"]);
  assert.equal(result.a.needsPerson, false);
  assert.equal(result.a.counter, null);
  assert.equal(result.a.rulesUnapproved, false, "no rules row means nothing to approve yet");
  assert.equal(result.a.highestForNight, null);
  assert.deepEqual(result.a.sameNight, []);
});

test("an offer below the floor needs a person and suggests countering at the floor", () => {
  const result = offerChecks([offer("a", { feeMinor: 25000 })], rules({ feeFloorMinor: 30000, preferredNights: [6] }), true);
  assert.equal(result.a.needsPerson, true);
  assert.deepEqual(result.a.counter, { feeMinor: 30000, reason: "fee_floor", message: "Counter at your floor of $300.00." });
  assert.equal(result.a.checks.find((check) => check.rule === "night").status, "ok", "March 13 2027 is a Saturday");
  assert.equal(result.a.rulesUnapproved, false);
});

test("at or above the floor there is no floor counter, and unapproved rules are flagged", () => {
  const result = offerChecks([offer("a", { feeMinor: 30000 })], rules({ feeFloorMinor: 30000 }), false);
  assert.equal(result.a.counter, null);
  assert.equal(result.a.rulesUnapproved, true);
});

test("open offers for the same night are compared; the lower one can ask to match", () => {
  const result = offerChecks([
    offer("a", { feeMinor: 35000 }),
    offer("b", { feeMinor: 50000 }),
    offer("c", { feeMinor: 60000, date: "2027-03-20" }),
    offer("d", { feeMinor: 90000, status: "declined" })
  ], rules({ feeFloorMinor: 40000 }), true);
  assert.deepEqual(Object.keys(result).sort(), ["a", "b", "c"], "closed deals are not checked");
  assert.deepEqual(result.a.sameNight.map((other) => other.id), ["b"]);
  assert.equal(result.a.highestForNight, false);
  assert.equal(result.b.highestForNight, true);
  assert.equal(result.c.highestForNight, null, "alone on its night");
  assert.deepEqual(result.a.counter, { feeMinor: 50000, reason: "same_night", message: "Another offer for that night is $500.00. You could ask this venue to match it." });
  assert.equal(result.b.counter, null);
});

test("the floor wins when it is higher than the other offer, and other currencies are never compared", () => {
  const result = offerChecks([
    offer("a", { feeMinor: 20000 }),
    offer("b", { feeMinor: 25000 }),
    offer("e", { feeMinor: 99000, currency: "CAD" })
  ], rules({ feeFloorMinor: 30000 }), true);
  assert.equal(result.a.counter.reason, "fee_floor");
  assert.equal(result.a.counter.feeMinor, 30000);
  assert.equal(result.b.highestForNight, true, "the CAD offer is listed but not compared");
  assert.equal(result.e.counter, null, "no floor counter across currencies");
  assert.equal(result.e.checks.find((check) => check.rule === "fee_floor").status, "warn");
});

test("an offer with no fee or no date is never guessed at", () => {
  const result = offerChecks([offer("a", { feeMinor: null }), offer("b", { date: null }), offer("c")], rules({ feeFloorMinor: 30000 }), true);
  assert.equal(result.a.counter, null);
  assert.equal(result.a.highestForNight, null);
  assert.deepEqual(result.b.sameNight, []);
});

test("suggestion copy stays neutral", () => {
  const result = offerChecks([offer("a", { feeMinor: 100 }), offer("b", { feeMinor: 200 })], rules({ feeFloorMinor: 300 }), true);
  for (const check of Object.values(result)) if (check.counter) assert.deepEqual(bookingCopyLintViolations(check.counter.message), []);
});
