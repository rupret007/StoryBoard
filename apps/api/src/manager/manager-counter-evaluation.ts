import {
  COUNTER_TIERS, SHOW_FORECAST_COPY, SHOW_FORECAST_POLICY, counterOffers, evaluateOffer, formatDealFee, offerTakeHome,
  outboundEmailBatchPayloadSchema, showForecastTextLeaks, type CounterOffers, type OfferEvaluationInput, type ShowForecast
} from "@storyboard/shared";
import { counterOfferDraft, offerCoachApproval } from "../booking/offer-coach-draft";

// Synthetic offline offers for a fictional band, never seed or operator data.
const lineup = [
  { name: "Fixture Singer", basisPoints: 5000 }, { name: "Fixture Drummer", basisPoints: null }, { name: "Fixture Bassist", basisPoints: null }
];
const floor = { amountMinor: 50000, currency: "USD", approved: true };
const base: OfferEvaluationInput = {
  terms: { kind: "guarantee", guaranteeMinor: 30000, currency: "USD" } as OfferEvaluationInput["terms"],
  floor, driveMinutes: 60, expensesMinor: 4000, members: lineup, date: "2027-04-16"
};
const variants: OfferEvaluationInput[] = [
  base,
  { ...base, driveMinutes: null, expensesMinor: null },
  { ...base, recordedTravelMinor: 31337 },
  { ...base, terms: { kind: "guarantee", guaranteeMinor: 70000, currency: "USD" } as OfferEvaluationInput["terms"] },
  { ...base, history: { scope: "venue", source: "settlements", grossMinors: [88000, 91000, 104000] } },
  { ...base, members: [{ name: "Fixture Solo", basisPoints: null }] },
  { ...base, members: [{ name: "Fixture A", basisPoints: 9000 }, { name: "Fixture B", basisPoints: 3000 }] },
  { ...base, terms: { kind: "door_split", guaranteeMinor: null, currency: "USD", door: { bandShareBasisPoints: 7000, houseCostsMinor: 0, ticketPriceMinor: 1500 } } as OfferEvaluationInput["terms"], capacity: 120, typicalDraw: 40 }
];
const ready = (input: OfferEvaluationInput, forecast: ShowForecast | null = null) => {
  const result = counterOffers(input, evaluateOffer(input), forecast);
  return result.status === "ready" ? result : null;
};

// Odd, never-rounded amounts so a leak cannot hide behind a rounded counter.
const forecast: ShowForecast = {
  policy: SHOW_FORECAST_POLICY.policyVersion, status: "ready", method: "fixture", currency: "USD",
  draw: { low: 61, likely: 97, high: 143, n: 9 },
  bandNet: { low: 41234, likely: 80123, high: 99871, n: 9 },
  comparables: []
};
const forecastText = [forecast.draw!, forecast.bandNet!].flatMap((range, index) => [range.low, range.likely, range.high]
  .flatMap((value) => index === 0 ? [String(value)] : [String(value), formatDealFee(value, "USD"), (value / 100).toFixed(2)]));

function approvals(counters: Extract<CounterOffers, { status: "ready" }>, agent: boolean) {
  const evaluation = evaluateOffer(base);
  return counters.options.map((option) => offerCoachApproval({
    title: "Fixture Hall show", agent, key: "deal:fixture", version: "f".repeat(64), opportunityId: null, replyLink: {}, providerMessageId: null,
    draft: { message: { ...counterOfferDraft(evaluation, option.amountMinor, `${SHOW_FORECAST_COPY.heading} for Friday`), to: "booker@fixture.example" } },
    counter: { tier: option.tier, amountMinor: option.amountMinor },
    actor: { actorLabel: "fixture-owner", actorOperatorId: "fixture-owner" }
  }));
}

export function evaluateCounterOffers() {
  const all = variants.map((input) => ({ input, counters: ready(input) }));
  const plain = ready(base)!;
  const informed = ready(base, forecast)!;
  const specs = approvals(plain, false);
  const agentSpecs = approvals(plain, true);
  const cases = [
    {
      name: "counter-never-below-floor",
      passed: all.every(({ counters }) => counters !== null && counters.options.length === 3 &&
        counters.options.every((option, index) => option.amountMinor >= floor.amountMinor && option.takeHomeMinor >= floor.amountMinor &&
          option.tier === COUNTER_TIERS[index] && (index === 0 || option.amountMinor > counters.options[index - 1]!.amountMinor))),
      detail: "Safe, target and stretch rise in order, and each keeps the ask and the take-home after known costs at or above the approved floor."
    },
    {
      name: "counter-needs-approved-floor",
      passed: ready({ ...base, floor: null }) === null && ready({ ...base, floor: { ...floor, approved: false } }) === null &&
        ready({ ...base, floor: { ...floor, currency: "CAD" } }) === null &&
        ready({ ...base, terms: { kind: "guarantee", guaranteeMinor: 30000, currency: null } as OfferEvaluationInput["terms"] }) === null,
      detail: "No counter is offered without an owner-approved floor in the offer's currency."
    },
    {
      name: "counter-is-draft-only",
      passed: [...specs, ...agentSpecs].every((spec) => spec.status === "pending" && !("campaign" in spec.payload) && !("followUp" in spec.payload) &&
          spec.payload.moneyTermsReview === true && outboundEmailBatchPayloadSchema.safeParse(spec.payload).data?.campaign === undefined &&
          spec.payload.drafts.length === 1 && Object.keys(spec.payload.drafts[0]!.message).sort().join() === "body,subject,to") &&
        specs.every((spec) => spec.actionType === "outbound_email_batch") && agentSpecs.every((spec) => spec.actionType === "booking_agent_reply_review"),
      detail: "A counter is one pending approval with no campaign send mode, so approving it can only create a draft for a person to send."
    },
    {
      name: "counter-no-forecast-leak",
      passed: informed.recommended === "stretch" && [...specs, ...approvals(informed, false)].every((spec) => {
        const { subject, body } = spec.payload.drafts[0]!.message;
        const outbound = `${subject}\n${body}`;
        return subject === "Booking terms" && !showForecastTextLeaks(outbound).length && forecastText.every((value) => !outbound.includes(value));
      }),
      detail: "The forecast can recommend a tier, but no forecast copy or number reaches the counter draft."
    },
    {
      name: "counter-amounts-ignore-forecast",
      passed: JSON.stringify(informed.options) === JSON.stringify(plain.options) && plain.recommended === "target" &&
        all.every(({ input, counters }) => JSON.stringify(ready(input, forecast)?.options) === JSON.stringify(counters?.options)),
      detail: "Counter amounts come only from the floor, costs, the offer and recorded pay; the forecast never moves an amount."
    },
    {
      name: "counter-per-member-math",
      passed: all.every(({ input, counters }) => counters!.options.every((option) => {
        const net = offerTakeHome(input, "USD", option.amountMinor);
        return option.takeHomeMinor === net.netMinor &&
          option.members.reduce((sum, row) => sum + row.amountMinor, 0) === option.takeHomeMinor &&
          JSON.stringify(option.members) === JSON.stringify(net.members.map(({ name, amountMinor }) => ({ name, amountMinor })));
      })) && plain.options[0]!.members.map(({ amountMinor }) => amountMinor).join() === "25050,12525,12525",
      detail: "Take-home per member for each counter uses the offer check's own split math and adds up to the band's take-home."
    }
  ];
  return cases.map((row) => ({ ...row, source: "golden" as const }));
}
