/**
 * Offer check: each open offer against the band's rules, side by side with the
 * other open offers for the same night, plus a counter figure the band can
 * start from. Pure and deterministic. A suggestion only ever prefills the
 * counter form; the counter itself is still a pending Gmail-draft approval.
 */
import { bandRuleChecks, type BandRules, type RuleCheck } from "./band-rules";

const OPEN = new Set(["draft", "proposed", "negotiating"]);

export type OfferCheckInput = {
  id: string;
  title: string;
  status: string;
  feeMinor: number | null;
  currency: string;
  /** YYYY-MM-DD */
  date: string | null;
};

export type OfferCounterSuggestion = { feeMinor: number; reason: "fee_floor" | "same_night"; message: string };
export type OfferSameNight = { id: string; title: string; feeMinor: number | null; currency: string };

export type OfferCheck = {
  checks: RuleCheck[];
  needsPerson: boolean;
  /** The band's rules exist but no owner has approved them yet. */
  rulesUnapproved: boolean;
  /** Rules the band has not set, by name, so the view can say so once. */
  unset: RuleCheck["rule"][];
  counter: OfferCounterSuggestion | null;
  sameNight: OfferSameNight[];
  /** True or false only when another open offer is for the same night in the same currency. */
  highestForNight: boolean | null;
};

function money(amountMinor: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amountMinor / 100);
  } catch {
    return `${currency} ${(amountMinor / 100).toFixed(2)}`;
  }
}

/** Checks for every open offer, keyed by id. Closed deals get no entry. */
export function offerChecks(offers: OfferCheckInput[], rules: BandRules, rulesApproved: boolean, rulesConfigured = true): Record<string, OfferCheck> {
  const open = offers.filter((offer) => OPEN.has(offer.status));
  const result: Record<string, OfferCheck> = {};
  for (const offer of open) {
    const { checks, needsPerson } = bandRuleChecks({ feeMinor: offer.feeMinor, currency: offer.currency, date: offer.date }, rules);
    const others = offer.date ? open.filter((other) => other.id !== offer.id && other.date === offer.date) : [];
    const comparable = others.filter((other) => other.currency.toUpperCase() === offer.currency.toUpperCase() && other.feeMinor !== null);
    const bestOther = comparable.reduce<number | null>((best, other) => (best === null || (other.feeMinor as number) > best ? other.feeMinor : best), null);
    const highestForNight = offer.feeMinor === null || bestOther === null ? null : offer.feeMinor >= bestOther;

    let counter: OfferCounterSuggestion | null = null;
    const sameCurrency = offer.currency.toUpperCase() === rules.currency.toUpperCase();
    if (offer.feeMinor !== null && rules.feeFloorMinor !== null && sameCurrency && offer.feeMinor < rules.feeFloorMinor) {
      counter = { feeMinor: rules.feeFloorMinor, reason: "fee_floor", message: `Counter at your floor of ${money(rules.feeFloorMinor, rules.currency)}.` };
    }
    if (offer.feeMinor !== null && bestOther !== null && bestOther > offer.feeMinor && (!counter || bestOther > counter.feeMinor)) {
      counter = { feeMinor: bestOther, reason: "same_night", message: `Another offer for that night is ${money(bestOther, offer.currency)}. You could ask this venue to match it.` };
    }

    result[offer.id] = {
      checks,
      needsPerson,
      rulesUnapproved: rulesConfigured && !rulesApproved,
      unset: checks.filter((check) => check.status === "unset").map((check) => check.rule),
      counter,
      sameNight: others.map((other) => ({ id: other.id, title: other.title, feeMinor: other.feeMinor, currency: other.currency })),
      highestForNight
    };
  }
  return result;
}
