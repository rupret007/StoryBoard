import {
  SHOW_FORECAST_COPY, SHOW_FORECAST_MIN_COMPARABLES, SHOW_FORECAST_POLICY, SHOW_FORECAST_SMALL_SAMPLE, assertNoShowForecastText, evaluateOffer, formatDealFee,
  showForecast, showForecastOutboundAllowed, showForecastSeasonLabel, showForecastTextLeaks, type ShowForecastPastShow
} from "@storyboard/shared";
import { offerCoachDraft } from "../booking/offer-coach-draft";
import { deterministicManagerGoalTarget } from "./manager-goal-target";

// Synthetic offline records for a fictional band, never seed or operator data.
const BAND = "forecast-fixture-band";
const target = { artistId: BAND, date: "2027-04-16", venueId: "fixture-room", capacity: 180, currency: "USD", ticketPriceMinor: 1500 };
function past(id: string, attendance: number, netMinor: number, patch: Partial<ShowForecastPastShow> = {}): ShowForecastPastShow {
  return {
    id, artistId: BAND, date: "2026-04-17", venueId: "fixture-room", venueArtistId: BAND, capacity: 180, attendance,
    settlement: { artistId: BAND, status: "finalized", currency: "USD", netMinor, doorGrossMinor: attendance * 1500 }, ...patch
  };
}
const three = [past("fixture-a", 70, 31000), past("fixture-b", 95, 42000), past("fixture-c", 130, 66000)];
const ready = showForecast(target, three);
const forecastValues = ready.status === "ready"
  ? [ready.draw, ready.bandNet].flatMap((range) => range ? [range.low, range.likely, range.high] : [])
  : [];
const forecastStrings = ready.status === "ready" && ready.bandNet
  ? [ready.bandNet.low, ready.bandNet.likely, ready.bandNet.high].map((value) => formatDealFee(value, "USD"))
  : [];

function draftPathsForecastFree() {
  const evaluation = evaluateOffer({ terms: null, floor: { amountMinor: 50000, currency: "USD", approved: true }, capacity: 180 });
  const steps = [evaluation.nextStep, { kind: "counter", amountMinor: 50000 }, { kind: "counter", amountMinor: null }, { kind: "clarify", question: "draw" }] as const;
  const drafts = steps.flatMap((nextStep) => offerCoachDraft({ ...evaluation, nextStep }, `${SHOW_FORECAST_COPY.heading} offer`) ?? []);
  return {
    noForecastOnEvaluation: !("forecast" in evaluation),
    clean: drafts.length === steps.length && drafts.every((draft) => !showForecastTextLeaks(`${draft.subject}\n${draft.body}`).length),
    drafts
  };
}

function guardRejects(text: string) {
  try {
    assertNoShowForecastText(text);
    return false;
  } catch {
    return true;
  }
}

const disguisedLeaks = [
  "Ｓｈｏｗ ｆｏｒｅｃａｓｔ: 70 to 130",
  `Forecast paid dr\u200Baw: 70`,
  `\u202E${SHOW_FORECAST_COPY.bandNet}\u202C: $310.00`,
  "Fоrеcаst band take\u2011home: $310.00",
  "Shöw forécast"
];

/** Flips the policy for one synchronous check and always restores it. */
function policyGuard() {
  const leak = `${SHOW_FORECAST_COPY.draw}: 70`;
  const policy = SHOW_FORECAST_POLICY as { outbound: unknown };
  const blockedNow = SHOW_FORECAST_POLICY.outbound === false && !showForecastOutboundAllowed() && guardRejects(leak);
  let followsPolicy = false;
  try {
    policy.outbound = "true";
    const failsClosed = guardRejects(leak);
    policy.outbound = true;
    followsPolicy = failsClosed && !guardRejects(leak);
  } finally {
    policy.outbound = false;
  }
  return blockedNow && followsPolicy && guardRejects(leak);
}

export function evaluateShowForecast() {
  const two = showForecast(target, three.slice(0, 2));
  const winter = showForecast({ ...target, date: "2027-01-08" }, [
    past("winter-a", 90, 30000, { date: "2026-12-11" }), past("winter-b", 100, 40000, { date: "2027-01-15" }), past("winter-c", 110, 50000, { date: "2027-02-12" })
  ]);
  const drafts = draftPathsForecastFree();
  const goal = deterministicManagerGoalTarget({ id: "fixture-goal", title: "Sell 150 tickets", targetValue: 150, currentValue: 60, targetUnit: "tickets", deadline: new Date("2027-04-16T00:00:00Z") }, new Date("2026-12-01T00:00:00Z"));
  const foreign = showForecast(target, [...three.slice(0, 2), past("other-band-show", 400, 900000, { artistId: "forecast-other-band", venueArtistId: "forecast-other-band", settlement: null })]);
  const shuffled = showForecast(target, [three[2]!, three[0]!, three[1]!]);
  const cases = [
    {
      name: "forecast-needs-3-comps",
      passed: SHOW_FORECAST_MIN_COMPARABLES === 3 && two.status === "not_enough" && two.comparables === 2 && two.message === SHOW_FORECAST_COPY.notEnough &&
        !("draw" in two) && !("bandNet" in two) && ready.status === "ready",
      detail: "Two comparable past shows give only the not-enough message and the count; three give a forecast."
    },
    {
      name: "forecast-shows-range-not-point",
      passed: ready.status === "ready" && [ready.draw, ready.bandNet].every((range) => range !== null && range.n >= 3 && range.low <= range.likely && range.likely <= range.high) &&
        ready.comparables.length === 3 && !("value" in ready) && !("estimate" in ready),
      detail: "A ready forecast is always low / likely / high with the comparable count and the comparables used."
    },
    {
      name: "forecast-never-in-drafts",
      passed: drafts.clean && forecastStrings.length === 3 &&
        drafts.drafts.every((draft) => forecastStrings.every((money) => !draft.body.includes(money))) &&
        guardRejects(`Thanks for the offer. ${SHOW_FORECAST_COPY.bandNet}: ${forecastStrings.join(" to ")}`),
      detail: "Offer coach drafts never carry forecast copy or the forecast amounts, and the outbound guard rejects forecast text."
    },
    {
      name: "forecast-off-on-draft-send-paths",
      passed: drafts.noForecastOnEvaluation && SHOW_FORECAST_POLICY.outbound === false && SHOW_FORECAST_POLICY.surface === "internal_read_only" &&
        guardRejects(`Subject ${SHOW_FORECAST_POLICY.policyVersion}`) && !guardRejects("Hi,\n\nThanks for the offer. Would you be open to a $500.00 guarantee for the band?"),
      detail: "The offer evaluation that drafts and sends use has no forecast; only the internal read-only policy carries one."
    },
    {
      name: "goal-forecast-still-refused",
      passed: goal.forecast === false && !showForecastTextLeaks(`${goal.summary} ${goal.nextAction}`).length && goal.policyVersion !== (SHOW_FORECAST_POLICY.policyVersion as string),
      detail: "Goals keep forecast: false; the show forecaster policy does not extend to goal targets."
    },
    {
      name: "forecast-band-separation",
      passed: foreign.status === "not_enough" && foreign.comparables === 2,
      detail: "Another band's show is never used as a comparable, even when it would complete the minimum."
    },
    {
      name: "forecast-leak-unicode-folded",
      passed: disguisedLeaks.every((text) => guardRejects(text) && showForecastTextLeaks(text).length > 0) &&
        !guardRejects("Hi,\n\nThanks for the offer. Would you be open to a $500.00 guarantee for the band?") &&
        offerCoachDraft(evaluateOffer({ terms: null, floor: { amountMinor: 50000, currency: "USD", approved: true }, capacity: 180 }), "Ｓｈｏｗ\u200B ｆｏｒｅｃａｓｔ")?.subject === "Booking terms",
      detail: "Full-width, zero-width, bidi, look-alike and accented forecaster copy is still caught; a disguised forecast subject is replaced."
    },
    {
      name: "forecast-guard-reads-policy",
      passed: policyGuard(),
      detail: "The outbound guards read SHOW_FORECAST_POLICY.outbound on every call and block anything but an explicit true; the policy stays outbound: false."
    },
    {
      name: "forecast-small-sample-caveat",
      passed: ready.status === "ready" && ready.draw !== null && ready.draw.n < SHOW_FORECAST_SMALL_SAMPLE &&
        ready.draw.low === 70 && ready.draw.high === 130 && ready.draw.low <= ready.draw.likely && ready.draw.likely <= ready.draw.high &&
        SHOW_FORECAST_COPY.rough === "Rough estimate" && /outside this range/.test(SHOW_FORECAST_COPY.smallSample),
      detail: "Below 8 comparables the range runs lowest to highest (still ordered) and the card copy says it is a rough estimate from few shows."
    },
    {
      name: "forecast-winter-span-label",
      passed: winter.status === "ready" && winter.comparables.every((row) => row.when === "Winter 2026-27") &&
        showForecastSeasonLabel(2026, 12) === showForecastSeasonLabel(2027, 1),
      detail: "December and January shows in the same winter read the same season label, never the exact date."
    },
    {
      name: "forecast-deterministic",
      passed: JSON.stringify(shuffled) === JSON.stringify(ready) && JSON.stringify(showForecast(target, three)) === JSON.stringify(ready) && forecastValues.every(Number.isSafeInteger),
      detail: "The same past shows always give the same forecast, in any order."
    }
  ];
  return cases.map((row) => ({ ...row, source: "golden" as const }));
}
