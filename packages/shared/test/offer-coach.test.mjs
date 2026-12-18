import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateOffer, readOfferTerms } from "../dist/index.js";

const floor = { amountMinor: 40000, currency: "USD", approved: true };
const basics = { floor, date: "2027-03-13", driveMinutes: 0, expensesMinor: 0 };
const money = (lowMinor, highMinor = lowMinor) => ({ lowMinor, highMinor });

function check(text, context = {}) {
  const terms = readOfferTerms({ text });
  assert.ok(terms, text);
  return evaluateOffer({ ...basics, ...context, terms });
}

test("flat offers can be strong, and advice does not book a show", () => {
  const result = check("We can do $600 flat.");
  assert.equal(result.verdict, "strong");
  assert.equal(result.nextStep.kind, "accept");
  assert.deepEqual(result.takeHome, money(60000));
});

test("an offer exactly at the floor is fair", () => {
  assert.equal(check("We can do $400.").verdict, "fair");
});

test("a short guaranteed offer can counter with the exact approved floor", () => {
  const result = check("We can do $350.");
  assert.equal(result.verdict, "below_floor");
  assert.deepEqual(result.nextStep, { kind: "counter", amountMinor: 40000 });
});

test("an offer netting below the floor after travel does not counter below the quoted fee", () => {
  const result = check("$450 guarantee", { driveMinutes: 60 });
  assert.equal(result.verdict, "below_floor");
  assert.deepEqual(result.takeHome, money(36600));
  assert.deepEqual(result.nextStep, { kind: "counter", amountMinor: null });
});

test("an unapproved floor is never put in a counter", () => {
  const result = check("$300 guarantee", { floor: { ...floor, approved: false } });
  assert.deepEqual(result.nextStep, { kind: "counter", amountMinor: null });
  assert.ok(result.risks.some((risk) => /approve/i.test(risk)));
});

test("door projection uses recorded draw, room capacity and ticket price", () => {
  const result = check("You get 80% of the door, $10 tickets.", { typicalDraw: 80, capacity: 90 });
  assert.deepEqual(result.payout, money(48000, 72000));
  assert.deepEqual(result.takeHome, money(48000, 72000));
  assert.match(result.assumptions.join(" "), /60–90 paid/);
  assert.match(result.risks.join(" "), /No guaranteed/);
  assert.equal(result.nextStep.kind, "clarify");
});

test("door split is after recorded house costs", () => {
  const result = check("You get 75% of the door after $100 in house costs. Tickets are $10.", { typicalDraw: 80, capacity: 100 });
  assert.deepEqual(result.payout, money(37500, 67500));
  assert.equal(result.verdict, "unclear", "the estimate crosses the floor");
});

test("unknown deductions are never treated as zero for a net-door deal", () => {
  const result = check("You get 75% of the door after costs. Tickets are $10.", { typicalDraw: 80, capacity: 100 });
  assert.equal(result.verdict, "unclear");
  assert.equal(result.takeHome, null);
  assert.equal(result.nextStep.question, "door_costs");
});

test("missing ticket price, room size or draw makes door income unclear", () => {
  assert.equal(check("You get 70% of the door.", { typicalDraw: 90, capacity: 100 }).nextStep.question, "ticket_price");
  assert.equal(check("You get 70% of the door. $10 tickets.", { typicalDraw: 90 }).takeHome, null);
  assert.equal(check("You get 70% of the door. $10 tickets.", { capacity: 100 }).nextStep.question, "draw");
});

test("a 70/30 split without the band's side asks which share is theirs", () => {
  assert.equal(check("70/30 door split, $12 tickets.", { typicalDraw: 80, capacity: 100 }).nextStep.question, "door_split");
});

test("versus pays the higher amount, while plus adds the amounts", () => {
  const context = { typicalDraw: 80, capacity: 100 };
  const versus = check("$500 guarantee vs 80% of the door. Tickets are $10.", context);
  const plus = check("$500 guarantee plus 80% of the door. Tickets are $10.", context);
  assert.deepEqual(versus.payout, money(50000, 80000));
  assert.deepEqual(plus.payout, money(98000, 130000));
});

test("unknown versus upside shows the guaranteed minimum after costs", () => {
  const result = check("$500 vs 80% of the door after costs.", { driveMinutes: 10 });
  assert.equal(result.verdict, "unclear");
  assert.equal(result.takeHome, null);
  assert.equal(result.minimumTakeHomeMinor, 48600);
});

test("attendance bonus appears only when its trigger can be reached", () => {
  const text = "$500 guarantee plus a $125 bonus if 80 tickets are sold.";
  assert.deepEqual(check(text, { typicalDraw: 80, capacity: 100 }).payout, money(50000, 62500));
  assert.deepEqual(check(text, { typicalDraw: 40, capacity: 100 }).payout, money(50000));
  assert.deepEqual(check(text, { typicalDraw: 130, capacity: 150 }).payout, money(62500));
});

test("a sold-out bonus uses room size; an unspecified bonus leaves the upside unclear", () => {
  assert.deepEqual(check("$500 guarantee plus a $100 bonus if it sells out.", { typicalDraw: 80, capacity: 90 }).payout, money(50000, 60000));
  const result = check("$500 plus a $100 bonus.");
  assert.equal(result.minimumTakeHomeMinor, 50000);
  assert.equal(result.nextStep.question, "bonus");
});

test("merch is flagged and stays out of guaranteed pay", () => {
  const result = check("$500 flat. Venue takes 20% of merch.", { merchCutPercent: 10 });
  assert.deepEqual(result.payout, money(50000));
  assert.match(result.risks.join(" "), /20%.*10%/);
  assert.equal(result.nextStep.question, "merch_split");
});

test("explicit hold priority and calendar conflicts prevent an acceptance recommendation", () => {
  const result = check("$600 guarantee. You're on second hold.", { conflicts: [{ kind: "show", label: "Example Show" }] });
  assert.equal(result.verdict, "strong");
  assert.match(result.risks.join(" "), /Second hold.*Example Show/);
  assert.equal(result.nextStep.question, "hold");
});

test("a booked date on the same night is a schedule conflict", () => {
  const booked = check("$600 guarantee.", { conflicts: [{ kind: "offer", label: "Example Room (Booked)" }] });
  assert.equal(booked.nextStep.question, "schedule");
  const otherOffer = check("$600 guarantee.", { conflicts: [{ kind: "offer", label: "Example Club (Offer)" }] });
  assert.equal(otherOffer.nextStep.kind, "accept");
});

test("a long weeknight drive is flagged against the recorded limit", () => {
  const result = check("$750 guarantee", { date: "2027-03-11", driveMinutes: 100, maxDriveMinutes: 90 });
  assert.match(result.risks.join(" "), /100 minutes.*weeknight/);
  assert.equal(result.nextStep.kind, "clarify");
});

test("a show time with no timezone is not called a weeknight", () => {
  const result = check("$750 guarantee", { date: "2027-03-11", driveMinutes: 100, maxDriveMinutes: 90, timezoneUncertain: true });
  assert.doesNotMatch(result.risks.join(" "), /weeknight/);
  assert.match(result.assumptions.join(" "), /no timezone/);
  assert.equal(result.nextStep.question, "schedule", "the drive limit still needs a look");
});

test("take-home deducts expenses and previous travel before applying recorded member splits", () => {
  const result = check("$720 guarantee", { driveMinutes: 60, pastTravelMinor: 5000, expensesMinor: 7000, members: [
    { name: "Example A", basisPoints: 6000 }, { name: "Example B", basisPoints: null }
  ] });
  assert.deepEqual(result.takeHome, money(60000));
  assert.deepEqual(result.members.map(({ name, lowMinor, highMinor }) => [name, lowMinor, highMinor]), [
    ["Example A", 36000, 36000], ["Example B", 24000, 24000]
  ]);
});

test("comparable past pay and draw are band-specific inputs", () => {
  const result = check("$475 flat", { history: { scope: "venue", source: "settlements", grossMinors: [40000, 50000, 60000] } });
  assert.deepEqual(result.history, { scope: "venue", source: "settlements", count: 3, medianMinor: 50000, position: "below" });
  assert.deepEqual(check("You get 100% of the door. $10 tickets.", {
    capacity: 100, typicalDraw: 15, pastAttendance: [50, 90]
  }).payout, money(50000, 90000));
});

test("missing floor or currency mismatch makes the verdict unclear", () => {
  assert.equal(check("$500 flat", { floor: null }).verdict, "unclear");
  assert.equal(check("CAD 500 flat").verdict, "unclear");
});

test("ambiguous, conditional and non-performance numbers cannot turn into a flat fee", () => {
  for (const text of ["We can do $400 or $500.", "$400–$500 for the night", "up to $500 flat", "No guarantee, $100 for sound", "Our $500 deposit", "We can do $500 per hour", "We can do $5000.125", "We can do $500 if the bar reaches its sales target"]) {
    const terms = readOfferTerms({ text, indicatedOffer: true, recordedFeeMinor: 50000 });
    assert.equal(evaluateOffer({ ...basics, terms }).verdict, "unclear", text);
  }
  assert.equal(readOfferTerms({ text: "Can you send a link?\n> We can do $500." }), null);
  assert.equal(readOfferTerms({ text: "Can you do $500?" }), null);
});

test("negated terms and unsupported revenue cannot masquerade as a guarantee", () => {
  for (const text of ["We can't do $500 flat.", "We can do $500 flat, actually no guarantee.", "We can do 60% of bar sales after costs."]) {
    const terms = readOfferTerms({ text, indicatedOffer: true });
    assert.equal(evaluateOffer({ ...basics, terms }).verdict, "unclear", text);
  }
});

test("a named fee with a distinct deposit counts only the fee", () => {
  assert.deepEqual(check("A $650 flat fee with a $100 deposit.").payout, money(65000));
});

test("a flat fee can include a named calendar date and decimal cents", () => {
  assert.deepEqual(check("We can do $500.50 flat on 2027-03-13.").payout, money(50050));
});

test("a recalled offer cannot fall back to a recorded amount", () => {
  const terms = readOfferTerms({ text: "We can do $500 flat. Just kidding.", indicatedOffer: true, recordedFeeMinor: 50000, recordedCurrency: "USD" });
  assert.equal(evaluateOffer({ ...basics, terms }).payout, null);
});

test("the venue's share is distinguished from the band's share", () => {
  const result = check("We keep 20% of the door. Tickets are $10.", { typicalDraw: 80, capacity: 90 });
  assert.deepEqual(result.payout, money(48000, 72000));
});

test("a split with an unspecified revenue base requires confirmation", () => {
  assert.equal(check("We can do 70% after costs.").nextStep.question, "terms");
});

test("a preferred-night or weekend drive-limit conflict is visible alongside the money verdict", () => {
  const result = check("$900 guarantee", { date: "2027-03-13", maxDriveMinutes: 90, driveMinutes: 110, preferredNights: [5] });
  assert.equal(result.verdict, "strong");
  assert.match(result.risks.join(" "), /110 minutes.*limit.*Saturday.*preferred nights/);
  assert.equal(result.nextStep.question, "schedule");
});

test("an attendance condition attached to the base fee cannot be counted as a guarantee", () => {
  const result = check("We can do $500 if it sells out, plus a $100 bonus.", { typicalDraw: 100, capacity: 100 });
  assert.equal(result.verdict, "unclear");
  assert.equal(result.minimumTakeHomeMinor, null);
});

test("a reply that rules out a guarantee discloses that risk even if its payout is unclear", () => {
  const result = check("No guarantee. We can do a door deal.");
  assert.equal(result.verdict, "unclear");
  assert.match(result.risks.join(" "), /No guaranteed performance fee/);
});
