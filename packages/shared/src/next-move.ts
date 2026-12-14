/**
 * One manager brain for an open offer: the verdict and the next move every
 * screen shows (Offer Check, Next on each booking, Today, the weekend board,
 * Manager chat). Pure and deterministic: the same evaluation always gives the
 * same move. A move only advises. Counters and questions are still drafts that
 * wait for a person in Approvals; nothing here sends or changes a booking.
 */
import { COUNTER_TIER_LABEL, type CounterOffers, type CounterTier } from "./counter-offer";
import { OFFER_QUESTIONS, type OfferEvaluation } from "./offer-coach";
import { offerNetMoney } from "./offer-net";

export const NEXT_MOVE_POLICY_VERSION = "next_move_v1";

export const OFFER_MOVE_ACTIONS = ["accept", "counter", "ask", "compare", "wait", "drop"] as const;
export type OfferMoveAction = (typeof OFFER_MOVE_ACTIONS)[number];

export const OFFER_MOVE_LABELS: Record<OfferMoveAction, string> = {
  accept: "Accept",
  counter: "Counter",
  ask: "Ask a question",
  compare: "Compare offers",
  wait: "Wait",
  drop: "Drop"
};

export const OFFER_VERDICT_LABELS: Record<OfferEvaluation["verdict"], string> = {
  strong: "Strong",
  fair: "Fair",
  below_floor: "Below floor",
  unclear: "Unclear"
};

export type OfferMoveCounter = {
  /** Null when only the saved floor is known (no safe/target/stretch options). */
  tier: CounterTier | null;
  amountMinor: number;
  currency: string;
  /** Why this amount, tied to this option. Never part of a draft. */
  basis: string;
};

export type OfferRival = { id: string; title: string; payMinor: number; currency: string };

export type OfferMove = {
  policy: typeof NEXT_MOVE_POLICY_VERSION;
  action: OfferMoveAction;
  label: string;
  verdict: OfferEvaluation["verdict"];
  verdictLabel: string;
  reason: string;
  /** The counter to lead with whenever counter options exist, even when the move is not to counter. */
  counter: OfferMoveCounter | null;
  /** Another open offer for the same night that pays more, if any. */
  rival: OfferRival | null;
};

export type OfferMoveEvaluation = Pick<OfferEvaluation, "verdict" | "nextStep" | "currency" | "date" | "takeHome" | "minimumTakeHomeMinor">;

export type OfferMoveInput = {
  id: string;
  title: string;
  evaluation: OfferMoveEvaluation;
  counters?: CounterOffers | null;
  /** A draft for this offer already waits in Approvals. */
  draftWaiting?: boolean;
  /** A contact address is on the band's opt-out list. */
  optedOut?: boolean;
  /** The venue is marked do not contact. */
  doNotContact?: boolean;
};

/** Opt-out and do-not-contact beat every offer verdict. One rule for Offer Check, Next, and the weekend board. */
export function offerContactBlock(input: { optedOut?: boolean; doNotContact?: boolean }): { action: "drop"; reason: string } | null {
  if (input.doNotContact) return { action: "drop", reason: "This venue is marked do not contact." };
  if (input.optedOut) return { action: "drop", reason: "They asked not to be pitched again." };
  return null;
}

const REVIEW = "Accept after reviewing the date, pay, and contract terms.";

/** The pay used to compare offers for one night: the low take-home, else the guaranteed minimum. */
export function offerComparablePay(evaluation: OfferMoveEvaluation): number | null {
  return evaluation.takeHome?.lowMinor ?? evaluation.minimumTakeHomeMinor ?? null;
}

/** The counter to lead with: the recommended tier, else the saved floor the evaluation quoted. */
export function recommendedCounter(evaluation: OfferMoveEvaluation, counters: CounterOffers | null | undefined): OfferMoveCounter | null {
  if (counters?.status === "ready") {
    const option = counters.options.find((row) => row.tier === counters.recommended);
    if (option) return { tier: option.tier, amountMinor: option.amountMinor, currency: counters.currency, basis: option.basis };
  }
  const step = evaluation.nextStep;
  if (step.kind === "counter" && step.amountMinor !== null && evaluation.currency) {
    return { tier: null, amountMinor: step.amountMinor, currency: evaluation.currency, basis: "Your saved fee floor." };
  }
  return null;
}

function move(input: OfferMoveInput, action: OfferMoveAction, reason: string, rival: OfferRival | null = null): OfferMove {
  const { verdict } = input.evaluation;
  return {
    policy: NEXT_MOVE_POLICY_VERSION, action, label: OFFER_MOVE_LABELS[action], verdict, verdictLabel: OFFER_VERDICT_LABELS[verdict],
    reason, counter: recommendedCounter(input.evaluation, input.counters), rival
  };
}

/** The next move for one offer. Rules run in order; the first match wins. */
export function offerMove(input: OfferMoveInput, rival: OfferRival | null = null): OfferMove {
  const blocked = offerContactBlock(input);
  if (blocked) return move(input, blocked.action, blocked.reason);
  const { evaluation } = input;
  const step = evaluation.nextStep;
  if (input.draftWaiting) return move(input, "wait", "A draft for this offer is already waiting in Approvals. Decide that first.");
  if (step.kind === "clarify") return move(input, "ask", `Ask the venue: ${OFFER_QUESTIONS[step.question]}`);
  if (evaluation.verdict === "below_floor" || step.kind === "counter") {
    const counter = recommendedCounter(evaluation, input.counters);
    const ask = counter
      ? ` Counter at ${offerNetMoney(counter.amountMinor, counter.currency)}${counter.tier ? ` (the ${COUNTER_TIER_LABEL[counter.tier].toLowerCase()} ask)` : ""}.`
      : " Ask whether there’s room to raise the guaranteed fee.";
    return move(input, "counter", `The estimate falls below your fee floor.${ask}`);
  }
  if (evaluation.verdict === "strong" || evaluation.verdict === "fair") {
    const verdict = evaluation.verdict === "strong" ? "Strong offer on its own" : "Fair offer on its own";
    if (rival) {
      return move(input, "compare",
        `${verdict}, but ${rival.title} pays more for the same night (${offerNetMoney(rival.payMinor, rival.currency)} take-home). Compare both before accepting either.`,
        rival);
    }
    return move(input, "accept", evaluation.verdict === "strong"
      ? `Strong offer: the low estimate clears your fee floor by at least 20%. ${REVIEW}`
      : `Fair offer: it meets your fee floor after recorded costs. ${REVIEW}`);
  }
  return move(input, "ask", `Ask the venue: ${OFFER_QUESTIONS.terms}`);
}

/**
 * Moves for every open offer, keyed by id. Offers for the same night in the same
 * currency are compared on take-home, so a strong offer is never told to counter
 * just because a rival exists, and a rival is never hidden behind "Accept".
 */
export function offerMoves(inputs: readonly OfferMoveInput[]): Record<string, OfferMove> {
  const result: Record<string, OfferMove> = {};
  for (const input of inputs) {
    const { date, currency } = input.evaluation;
    const pay = offerComparablePay(input.evaluation);
    let rival: OfferRival | null = null;
    if (date && currency && pay !== null) {
      for (const other of inputs) {
        if (other.id === input.id || offerContactBlock(other) || other.evaluation.date !== date || other.evaluation.currency !== currency) continue;
        const otherPay = offerComparablePay(other.evaluation);
        if (otherPay === null || otherPay <= pay) continue;
        if (!rival || otherPay > rival.payMinor || (otherPay === rival.payMinor && other.id < rival.id)) {
          rival = { id: other.id, title: other.title, payMinor: otherPay, currency };
        }
      }
    }
    result[input.id] = offerMove(input, rival);
  }
  return result;
}

export const BOOKING_HEALTH_LABELS = ["Healthy", "Attention", "At risk"] as const;
export type BookingHealthLabel = (typeof BOOKING_HEALTH_LABELS)[number];

/**
 * Booking health from the score, capped by what the priority list says: a band
 * with any Urgent item is never "Healthy".
 */
export function bookingHealthLabel(score: number, urgentCount: number): BookingHealthLabel {
  const byScore: BookingHealthLabel = score >= 80 ? "Healthy" : score >= 55 ? "Attention" : "At risk";
  return byScore === "Healthy" && urgentCount > 0 ? "Attention" : byScore;
}
