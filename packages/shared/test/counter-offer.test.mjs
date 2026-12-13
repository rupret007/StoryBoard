import test from "node:test";
import assert from "node:assert/strict";
import {
  COUNTER_MEDIAN_MIN_COMPARABLES, COUNTER_TIERS, OFFER_COUNTER_ROUND_MINOR, SHOW_FORECAST_SMALL_SAMPLE, counterOffers, evaluateOffer, offerNet, offerTakeHome
} from "../dist/index.js";

const lineup = [{ name: "Example Singer", basisPoints: 5000 }, { name: "Example Drummer", basisPoints: null }, { name: "Example Bassist", basisPoints: null }];
const offer = (patch = {}) => ({
  terms: { kind: "guarantee", guaranteeMinor: 30000, currency: "USD" },
  floor: { amountMinor: 50000, currency: "USD", approved: true },
  driveMinutes: 60, expensesMinor: 4000, members: lineup, date: "2027-03-13", ...patch
});
const counters = (input, forecast = null) => counterOffers(input, evaluateOffer(input), forecast);
const amounts = (result) => result.options.map(({ amountMinor }) => amountMinor);
const forecastNet = (likely, high, n = SHOW_FORECAST_SMALL_SAMPLE) => ({
  policy: "show_forecast_internal_v1", status: "ready", method: "fixture", currency: "USD", draw: null,
  bandNet: { low: 1000, likely, high, n }, comparables: []
});

test("safe, target and stretch rise in order and every one keeps take-home at or above the floor after costs", () => {
  const result = counters(offer());
  assert.equal(result.status, "ready");
  assert.deepEqual(result.options.map(({ tier }) => tier), [...COUNTER_TIERS]);
  // $500 floor + $84 drive estimate + $40 expenses = $624, rounded up to the next $25.
  assert.equal(result.costsMinor, 12400);
  assert.deepEqual(amounts(result), [62500, 72500, 85000]);
  for (const option of result.options) {
    assert.ok(option.amountMinor >= 50000);
    assert.ok(option.takeHomeMinor >= 50000, `${option.tier} take-home ${option.takeHomeMinor}`);
    assert.equal(option.amountMinor % OFFER_COUNTER_ROUND_MINOR, 0);
  }
  assert.ok(result.options[0].amountMinor < result.options[1].amountMinor && result.options[1].amountMinor < result.options[2].amountMinor);
  assert.match(result.options[0].basis, /\$500\.00 floor plus \$124\.00 in estimated costs/);
});

test("take-home per member is the offer check's own split math for each amount", () => {
  const input = offer();
  const result = counters(input);
  for (const option of result.options) {
    const net = offerTakeHome(input, "USD", option.amountMinor);
    assert.equal(option.takeHomeMinor, net.netMinor);
    assert.deepEqual(option.members, net.members.map(({ name, amountMinor }) => ({ name, amountMinor })));
    assert.equal(option.members.reduce((sum, row) => sum + row.amountMinor, 0), option.takeHomeMinor);
  }
  // Half to the singer, the rest shared equally.
  assert.deepEqual(result.options[0].members.map(({ amountMinor }) => amountMinor), [25050, 12525, 12525]);
  // offerTakeHome is the same calculation the evaluation uses for its own take-home.
  const atOffer = offerTakeHome(input, "USD", 30000);
  assert.equal(evaluateOffer(input).takeHome.lowMinor, atOffer.netMinor);
  assert.deepEqual(atOffer.members, offerNet({
    feeMinor: 26000, currency: "USD", floorMinor: null, floorCurrency: "USD", pastTravelMinor: null, pastTravelOn: null, driveMinutes: 60, members: lineup
  }).members);
});

test("no counter without an approved floor in the offer's currency, a currency, or room to ask", () => {
  assert.match(counters(offer({ floor: null })).reason, /Set a fee floor/);
  assert.match(counters(offer({ floor: { amountMinor: 50000, currency: "USD", approved: false } })).reason, /owner to approve/);
  assert.match(counters(offer({ floor: { amountMinor: 50000, currency: "CAD", approved: true } })).reason, /fee floor is in CAD/);
  assert.match(counters(offer({ terms: { kind: "guarantee", guaranteeMinor: 30000, currency: null } })).reason, /currency is unclear/);
  const strong = offer({ terms: { kind: "guarantee", guaranteeMinor: 200000, currency: "USD" } });
  assert.equal(evaluateOffer(strong).verdict, "strong");
  assert.match(counters(strong).reason, /already clears/);
  const huge = offer({ terms: { kind: "guarantee", guaranteeMinor: 2_000_000_000, currency: "USD" }, floor: { amountMinor: 2_100_000_000, currency: "USD", approved: true } });
  assert.equal(counters(huge).status, "unavailable");
});

test("an offer that already clears the floor still gets a safe ask above what was offered", () => {
  const input = offer({ terms: { kind: "guarantee", guaranteeMinor: 70000, currency: "USD" } });
  assert.equal(evaluateOffer(input).verdict, "fair");
  const result = counters(input);
  assert.equal(result.options[0].amountMinor, 75000, "5% above $700, rounded up");
  assert.match(result.options[0].basis, /step up from the \$700\.00 offered/);
});

test("comparable past pay can lift the target, and door deals counter from a zero guarantee", () => {
  const input = offer({ history: { scope: "venue", source: "settlements", grossMinors: [90000, 95000, 100000] } });
  const result = counters(input);
  assert.equal(result.options[1].amountMinor, 95000);
  assert.match(result.options[1].basis, /typically earned/);
  assert.ok(result.options[2].amountMinor > 95000);

  const door = offer({ terms: { kind: "door_split", guaranteeMinor: null, currency: "USD", door: { bandShareBasisPoints: 7000, houseCostsMinor: 0, ticketPriceMinor: 1500 } }, capacity: 100, typicalDraw: 30 });
  const doorCounters = counters(door);
  assert.equal(doorCounters.status, "ready");
  assert.equal(doorCounters.options[0].amountMinor, 62500);
});

test("one or two comparable shows never set the target", () => {
  const plain = counters(offer());
  for (const grossMinors of [[200000], [180000, 200000]]) {
    const result = counters(offer({ history: { scope: "venue", source: "settlements", grossMinors } }));
    assert.deepEqual(result.options.map((row) => row.amountMinor), plain.options.map((row) => row.amountMinor), `n=${grossMinors.length}`);
    assert.doesNotMatch(result.options[1].basis, /typically earned/);
  }
  const three = counters(offer({ history: { scope: "venue", source: "settlements", grossMinors: [180000, 200000, 220000] } }));
  assert.equal(three.options[1].amountMinor, 200000);
  assert.equal(COUNTER_MEDIAN_MIN_COMPARABLES, 3);
});

test("unknown travel is said out loud and never counted as zero cost silently", () => {
  const result = counters(offer({ driveMinutes: null, expensesMinor: null }));
  assert.equal(result.travelKnown, false);
  assert.equal(result.costsMinor, 0);
  assert.equal(result.options[0].amountMinor, 50000);
  assert.match(result.options[0].basis, /^Your \$500\.00 floor, rounded up\.$/);
});

test("the forecast only picks the recommended tier and never moves an amount", () => {
  const input = offer();
  const plain = counters(input);
  assert.equal(plain.recommended, "target");
  const generous = counters(input, forecastNet(plain.options[2].takeHomeMinor, 200000));
  const cautious = counters(input, forecastNet(30000, plain.options[1].takeHomeMinor - 1));
  const thin = counters(input, forecastNet(200000, 300000, SHOW_FORECAST_SMALL_SAMPLE - 1));
  const otherCurrency = counters(input, { ...forecastNet(200000, 300000), currency: "CAD" });
  assert.deepEqual([generous.recommended, generous.recommendedBecause], ["stretch", "past_shows_support_more"]);
  assert.deepEqual([cautious.recommended, cautious.recommendedBecause], ["safe", "past_shows_suggest_caution"]);
  assert.deepEqual([thin.recommended, otherCurrency.recommended], ["target", "target"]);
  for (const result of [generous, cautious, thin, otherCurrency]) assert.deepEqual(result.options, plain.options);
});
