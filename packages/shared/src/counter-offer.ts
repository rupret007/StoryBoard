/**
 * Counter-offer drafter: three guarantees the band could ask for, each with
 * take-home per member from the same split math as the offer check. Pure and
 * deterministic. Amounts come only from the band's approved floor, known
 * costs, the offer, and pay the band has recorded before. The internal show
 * forecast may pick which tier is recommended; it never sets an amount and is
 * never written into a draft. A counter is still a pending approval.
 */
import { MONEY_MINOR_MAX } from "./money";
import { offerTakeHome, type OfferEvaluation, type OfferEvaluationInput } from "./offer-coach";
import { OFFER_COUNTER_ROUND_MINOR, offerNetMoney } from "./offer-net";
import { SHOW_FORECAST_SMALL_SAMPLE, type ShowForecast } from "./show-forecast";

export const COUNTER_TIERS = ["safe", "target", "stretch"] as const;
export type CounterTier = (typeof COUNTER_TIERS)[number];
export const COUNTER_TIER_LABEL: Record<CounterTier, string> = { safe: "Safe", target: "Target", stretch: "Stretch" };
/** Each tier asks at least this much more than the one below it, before rounding up. */
export const COUNTER_STEP_PERCENT = 15;
/** The safe ask is at least this much above a guarantee that already clears the floor. */
export const COUNTER_MIN_RAISE_PERCENT = 5;
/** Past pay can set the target only with at least this many comparable shows; one or two are noise. */
export const COUNTER_MEDIAN_MIN_COMPARABLES = 3;

export type CounterOption = {
  tier: CounterTier;
  /** The guarantee to ask for. Never below the band's approved fee floor. */
  amountMinor: number;
  /** After known travel and band expenses. Never below the fee floor. */
  takeHomeMinor: number;
  members: { name: string; amountMinor: number }[];
  /** Internal: why this amount. Never part of a draft. */
  basis: string;
};

export type CounterRecommendationReason = "default" | "past_shows_support_more" | "past_shows_suggest_caution";

export type CounterOffers =
  | {
    status: "ready";
    currency: string;
    floorMinor: number;
    /** Known travel plus band expenses the take-home already subtracts. */
    costsMinor: number;
    travelKnown: boolean;
    options: CounterOption[];
    recommended: CounterTier;
    recommendedBecause: CounterRecommendationReason;
  }
  | { status: "unavailable"; reason: string };

const nonNegative = (value: number | null | undefined): value is number =>
  Number.isSafeInteger(value) && value! >= 0 && value! <= MONEY_MINOR_MAX;
const roundUp = (value: number) => Math.ceil(value / OFFER_COUNTER_ROUND_MINOR) * OFFER_COUNTER_ROUND_MINOR;
const raise = (value: number, percent: number) => Math.ceil((value * (100 + percent)) / 100);
const unavailable = (reason: string): CounterOffers => ({ status: "unavailable", reason });

export function counterOffers(input: OfferEvaluationInput, evaluation: OfferEvaluation, forecast: ShowForecast | null = null): CounterOffers {
  const currency = evaluation.currency;
  if (!currency) return unavailable("The offer currency is unclear.");
  if (evaluation.verdict === "strong") return unavailable("This offer already clears your fee floor by at least 20%.");
  const floor = input.floor;
  if (!floor || !nonNegative(floor.amountMinor)) return unavailable("Set a fee floor in Band rules to draft a counter.");
  if (floor.currency.toUpperCase() !== currency) {
    return unavailable(`Your fee floor is in ${floor.currency.toUpperCase()}, so a ${currency} counter can’t be checked against it.`);
  }
  if (!floor.approved) return unavailable("Ask the owner to approve the fee floor before drafting a counter.");

  const money = (minor: number) => offerNetMoney(minor, currency);
  const floorMinor = floor.amountMinor;
  const offered = nonNegative(input.terms?.guaranteeMinor) ? input.terms!.guaranteeMinor! : 0;
  const atZero = offerTakeHome(input, currency, 0);
  const travelKnown = atZero.travelMinor !== null;
  const costsMinor = (atZero.travelMinor ?? 0) + (nonNegative(input.expensesMinor) ? input.expensesMinor : 0);
  const floorPay = floorMinor + costsMinor;
  const history = evaluation.history;
  const median = history && history.count >= COUNTER_MEDIAN_MIN_COMPARABLES ? history.medianMinor : null;

  const safe = roundUp(Math.max(floorPay, offered + 1, raise(offered, COUNTER_MIN_RAISE_PERCENT)));
  const step = Math.max(raise(safe, COUNTER_STEP_PERCENT), safe + OFFER_COUNTER_ROUND_MINOR);
  const medianLed = nonNegative(median) && median > step;
  const target = roundUp(medianLed ? median : step);
  const stretch = roundUp(Math.max(raise(target, COUNTER_STEP_PERCENT), target + OFFER_COUNTER_ROUND_MINOR));
  if (!nonNegative(stretch)) return unavailable("These amounts are too large to draft.");

  const safeBasis = offered >= floorPay ? `A modest step up from the ${money(offered)} offered.`
    : costsMinor ? `Your ${money(floorMinor)} floor plus ${money(costsMinor)} in estimated costs, rounded up.`
    : `Your ${money(floorMinor)} floor, rounded up.`;
  const targetBasis = medianLed
    ? "Close to what the band typically earned on comparable dates."
    : `About ${COUNTER_STEP_PERCENT}% above the ${money(safe)} safe ask.`;
  const option = (tier: CounterTier, amountMinor: number, basis: string): CounterOption => {
    const net = offerTakeHome(input, currency, amountMinor);
    return { tier, amountMinor, takeHomeMinor: net.netMinor!, members: net.members.map(({ name, amountMinor }) => ({ name, amountMinor })), basis };
  };
  const options = [
    option("safe", safe, safeBasis),
    option("target", target, targetBasis),
    option("stretch", stretch, `About ${COUNTER_STEP_PERCENT}% above the ${money(target)} target. Ask only if the band is ready to hear no.`)
  ];

  // The forecast only ranks the tiers, and only with enough past shows behind it.
  const net = forecast?.status === "ready" && forecast.currency?.toUpperCase() === currency ? forecast.bandNet : null;
  let recommended: CounterTier = "target";
  let recommendedBecause: CounterRecommendationReason = "default";
  if (net && net.n >= SHOW_FORECAST_SMALL_SAMPLE) {
    if (net.likely >= options[2]!.takeHomeMinor) [recommended, recommendedBecause] = ["stretch", "past_shows_support_more"];
    else if (net.high < options[1]!.takeHomeMinor) [recommended, recommendedBecause] = ["safe", "past_shows_suggest_caution"];
  }
  return { status: "ready", currency, floorMinor, costsMinor, travelKnown, options, recommended, recommendedBecause };
}

export const COUNTER_RECOMMENDATION_COPY: Record<CounterRecommendationReason, string> = {
  default: "Recommended: the middle ask.",
  past_shows_support_more: "Recommended: the band’s past shows like this one support asking for more.",
  past_shows_suggest_caution: "Recommended: the band’s past shows like this one suggest staying close to the floor."
};
