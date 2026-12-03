import test from "node:test";
import assert from "node:assert/strict";
import { EMPTY_BAND_RULES, bandRuleChecks, bandRulesFacts, bandRulesPatchSchema, bookingCopyLintViolations, readPlaybook } from "../dist/index.js";

const rules = (patch) => ({ ...EMPTY_BAND_RULES, ...patch });
const offer = { feeMinor: 30000, currency: "USD", date: "2027-03-13", driveMinutes: 120, setLengthMinutes: 90 };

test("safe defaults: nothing is set and nothing is invented", () => {
  assert.deepEqual(EMPTY_BAND_RULES, {
    currency: "USD", feeFloorMinor: null, maxDriveMinutes: null, preferredNights: [], setLengthMinutes: null,
    backlineNotes: null, merchCutPercent: null, showsPerMonthGoal: null, regions: [], playbook: []
  });
  assert.deepEqual(bandRulesFacts(EMPTY_BAND_RULES), []);
  const { checks, needsPerson } = bandRuleChecks(offer, EMPTY_BAND_RULES);
  assert.deepEqual(checks.map((check) => [check.rule, check.status]), [["fee_floor", "unset"], ["night", "unset"], ["drive", "unset"], ["set_length", "unset"]]);
  assert.equal(needsPerson, false, "unset rules are reported, never treated as a fail");
});

test("an offer below the floor, on an off night, too far or too long needs a person", () => {
  const set = rules({ feeFloorMinor: 40000, preferredNights: [5, 6], maxDriveMinutes: 90, setLengthMinutes: 60 });
  const { checks, needsPerson } = bandRuleChecks({ ...offer, date: "2027-03-10" }, set);
  assert.equal(needsPerson, true);
  assert.deepEqual(checks.map((check) => [check.rule, check.status]), [["fee_floor", "warn"], ["night", "warn"], ["drive", "warn"], ["set_length", "warn"]]);
  assert.equal(checks[0].message, "$300.00 is below your floor of $400.00.");
  assert.equal(checks[1].message, "Wednesday is not one of your usual nights.");
  assert.equal(checks[2].message, "120 minutes away; your limit is 90.");
  assert.equal(checks[3].message, "They asked for 90 minutes; your usual set is 60.");
});

test("an offer inside the rules passes; missing offer details are unknown, not ok", () => {
  const set = rules({ feeFloorMinor: 30000, preferredNights: [6], maxDriveMinutes: 120, setLengthMinutes: 90 });
  const ok = bandRuleChecks(offer, set);
  assert.equal(ok.needsPerson, false);
  assert.deepEqual(ok.checks.map((check) => check.status), ["ok", "ok", "ok", "ok"]);
  assert.match(ok.checks[1].message, /Saturday is one of your nights/);
  const unknown = bandRuleChecks({ feeMinor: null, currency: null, date: null }, set);
  assert.deepEqual(unknown.checks.map((check) => check.status), ["unknown", "unknown", "unknown", "unknown"]);
  assert.equal(unknown.needsPerson, false);
  const otherCurrency = bandRuleChecks({ ...offer, feeMinor: 99999999, currency: "cad" }, set);
  assert.equal(otherCurrency.checks[0].status, "warn", "different currencies are never compared as if equal");
  assert.match(otherCurrency.checks[0].message, /in CAD; your floor is in USD/);
});

test("the patch schema is strict, bounded and normalized", () => {
  const parsed = bandRulesPatchSchema.parse({ currency: "usd", preferredNights: [6, 5], backlineNotes: "  ", feeFloorMinor: 40000 });
  assert.deepEqual(parsed, { currency: "USD", preferredNights: [5, 6], backlineNotes: null, feeFloorMinor: 40000 });
  for (const bad of [
    {}, { feeFloorMinor: -1 }, { feeFloorMinor: 1.5 }, { preferredNights: [7] }, { preferredNights: [5, 5] }, { merchCutPercent: 101 },
    { regions: ["North", "north"] }, { maxDriveMinutes: 5000 }, { currency: "US" }, { autoSend: true },
    { playbook: [{ topic: "Backline", answer: "" }] }, { playbook: [{ topic: "x", answer: "y", extra: 1 }] }
  ]) assert.equal(bandRulesPatchSchema.safeParse(bad).success, false, JSON.stringify(bad));
  assert.equal(bandRulesPatchSchema.safeParse({ feeFloorMinor: null }).success, true, "a rule can be cleared");
});

test("approved answers and backline notes must use neutral wording", () => {
  const flagged = bandRulesPatchSchema.safeParse({ playbook: [{ topic: "Set", answer: "We play all covers." }] });
  assert.equal(flagged.success, false);
  assert.match(JSON.stringify(flagged.error.issues), /neutral wording/);
  assert.equal(bandRulesPatchSchema.safeParse({ backlineNotes: "Mostly originals" }).success, false);
  assert.equal(bandRulesPatchSchema.safeParse({ playbook: [{ topic: "Backline", answer: "We bring our own amps; we need a kick drum." }] }).success, true);
});

test("facts list only what the band set; stored playbooks are read defensively", () => {
  const facts = bandRulesFacts(rules({ feeFloorMinor: 40000, preferredNights: [5, 6], regions: ["Example Region"], showsPerMonthGoal: 2 }));
  assert.deepEqual(facts, ["Fee floor: $400.00", "Preferred nights: Friday, Saturday", "Goal: 2 shows a month", "Regions: Example Region"]);
  for (const fact of facts) assert.deepEqual(bookingCopyLintViolations(fact), []);
  assert.deepEqual(readPlaybook([{ topic: "A", answer: "B" }, { topic: "", answer: "x" }, "junk", null]), [{ topic: "A", answer: "B" }]);
  assert.deepEqual(readPlaybook({ not: "a list" }), []);
});
