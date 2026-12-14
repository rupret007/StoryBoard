import {
  bandDay, bandInstantDay, bookingHealthLabel, bookingNextAction, counterOffers, evaluateOffer, offerMove, offerMoves, readRepitchLater,
  recommendedCounter, regionMatch, unsettledShowsHint, weekendBoard, type BookingNextActionFact, type OfferEvaluationInput
} from "@storyboard/shared";
import { managerQuestionAsksAboutShowPay, nextShowPayAnswer, type ManagerFacts } from "./manager-intelligence";

// Synthetic offline fixtures for one fictional band, never seed or operator data.
type BrainEvalResult = { name: string; source: "golden"; passed: boolean; detail: string };
const NOW = new Date("2026-12-13T18:00:00.000Z");
const TODAY = "2026-12-13";
const ZONE = "America/Chicago";

const strongEvaluation = (id: string, payMinor: number, date = "2026-12-18") => ({
  id, title: `Fixture offer ${id}`,
  evaluation: {
    verdict: "strong" as const, nextStep: { kind: "accept" as const }, currency: "USD", date,
    takeHome: { lowMinor: payMinor, highMinor: payMinor }, minimumTakeHomeMinor: null
  }
});

const fact = (patch: Partial<BookingNextActionFact> = {}): BookingNextActionFact => ({
  id: "fixture-booking", title: "Fixture Room", stage: "offer", targetDate: "2026-12-18", holdExpiresOn: null, daysSinceLastTouch: 2,
  followUpDue: false, followUpCount: 0, latestReply: "counter", replyConfidence: 0.9, declined: false, optedOut: false, bounced: false,
  openOffer: { feeMinor: 60000, currency: "USD", belowFloor: true, sameNightHigher: false }, pendingApproval: false, callPreferred: false,
  today: TODAY, ...patch
});

function payFacts(): ManagerFacts {
  const event = (id: string, type: string, startsAt: string, patch: Record<string, unknown> = {}) => ({
    id, title: `Fixture ${id}`, type, status: "confirmed", startsAt: new Date(startsAt), participants: [], ...patch
  });
  const pastShow = { id: "fixture-past", title: "Fixture past show", status: "confirmed", startsAt: "2026-12-06T02:00:00Z", settlement: null };
  return {
    timeZone: ZONE,
    events: [
      event("rehearsal", "rehearsal", "2026-12-14T01:00:00Z"),
      // 6 PM Central on Dec 15 is midnight UTC on Dec 16.
      event("gig", "gig", "2026-12-16T00:00:00Z", { venueName: "Fixture Hall", guaranteeMinor: 60000, currency: "USD" })
    ],
    moneyRecord: { finalizedSettlementCount: 1, unsettled: unsettledShowsHint([pastShow], NOW, ZONE) }
  } as unknown as ManagerFacts;
}

/** Offline evals for PR 6: one shared next move, band time, nurture, offer pending, settle hint, health cap, counter prefill, regions. */
export function evaluateManagerBrain(): BrainEvalResult[] {
  const rusty = offerMove(strongEvaluation("rusty", 60000));
  const rustyStep = bookingNextAction(fact({ openOffer: { feeMinor: 60000, currency: "USD", belowFloor: true, sameNightHigher: false, move: rusty } }));
  const rivals = offerMoves([strongEvaluation("low", 60000), strongEvaluation("high", 80000)]);
  const blocked = bookingNextAction(fact({ optedOut: true, openOffer: { feeMinor: 60000, currency: "USD", belowFloor: false, sameNightHigher: false, move: rusty } }));
  const pay = nextShowPayAnswer(payFacts(), NOW);
  const spring = readRepitchLater("Love it, but try us again in the spring.", TODAY);
  const busySeason = readRepitchLater("We're full this winter, try us in spring.", TODAY);
  const couple = readRepitchLater("Check back in a couple months.", TODAY);
  const nurture = bookingNextAction(fact({ stage: "nurture", latestReply: "no", declined: true, openOffer: null, repitchOn: spring?.repitchOn ?? null }));
  const board = weekendBoard({
    today: TODAY, weeks: 1, gigs: [], bookings: [], away: [],
    offers: [{ date: "2026-12-18", dealId: "fixture-deal", title: "Fixture offer", feeMinor: 60000, currency: "USD", move: { action: rusty.action, label: rusty.label } }]
  });
  const friday = board.weekends.flatMap((weekend) => weekend.nights).find((night) => night.date === "2026-12-18");
  const counterInput = {
    terms: { kind: "guarantee", guaranteeMinor: 30000, currency: "USD" } as OfferEvaluationInput["terms"],
    floor: { amountMinor: 50000, currency: "USD", approved: true }, driveMinutes: 0, date: "2027-03-13"
  } as OfferEvaluationInput;
  const belowEvaluation = evaluateOffer(counterInput);
  const counters = counterOffers(counterInput, belowEvaluation);
  const prefill = recommendedCounter(belowEvaluation, counters);
  const recommendedOption = counters.status === "ready" ? counters.options.find((option) => option.tier === counters.recommended) : undefined;
  const metro = ["Oklahoma City metro (OKC, Norman, Edmond)"];

  return [
    {
      name: "brain-strong-offer-is-not-countered",
      passed: rusty.action === "accept" && rustyStep.action === "accept" && rustyStep.policy === "next_move_v1" && rustyStep.label === rusty.label,
      detail: "A Strong offer gets the same Accept move in Offer Check and in Next on each booking, never a counter."
    },
    {
      name: "brain-same-night-rival-compares",
      passed: rivals.low?.action === "compare" && rivals.high?.action === "accept",
      detail: "A richer offer for the same night turns the lower one into Compare; the richer one stays Accept."
    },
    {
      name: "brain-safety-beats-offer-move",
      passed: blocked.action !== "accept" && blocked.policy === null,
      detail: "An opted-out contact stops the booking even when the offer move says accept."
    },
    {
      name: "brain-next-show-pay-has-figure",
      passed: managerQuestionAsksAboutShowPay("What do we make on the next show?") && !managerQuestionAsksAboutShowPay("Can everyone make the next show?")
        && /600\.00/.test(pay.answer) && /Dec 15/.test(pay.answer) && !/Dec 16/.test(pay.answer) && !/rehearsal/i.test(pay.answer)
        && /Thin data/.test(pay.answer) && pay.citations.includes("gig"),
      detail: "A pay question answers with the next gig's figure on the band-local day and a thin-data caveat, never a rehearsal."
    },
    {
      name: "brain-next-show-pay-prompts-settle",
      passed: /Settle Fixture past show \(Dec 5, 2026\)/.test(pay.answer) && pay.citations.includes("fixture-past") && pay.recommendation === null,
      detail: "An unsettled past show is named so the money record can be completed; nothing is drafted or sent."
    },
    {
      name: "brain-later-reply-goes-to-nurture",
      passed: spring?.repitchOn === "2027-03-01" && busySeason?.repitchOn === "2027-03-01" && couple?.repitchOn === "2027-02-13"
        && nurture.action === "nurture" && readRepitchLater("We're fully booked this winter.", TODAY) === null,
      detail: "\"Try us again in the spring\" is a dated re-pitch in nurture, not a drop; a busy season alone is not a re-pitch."
    },
    {
      name: "brain-weekend-offer-pending",
      passed: friday?.state === "offer_pending" && board.counts.offer_pending === 1 && friday.offers.length === 1,
      detail: "A night with a live offer reads Offer pending, not Open."
    },
    {
      name: "brain-band-time-midnight",
      passed: bandDay(new Date("2026-12-16T05:30:00Z"), ZONE) === "2026-12-15" && bandInstantDay(new Date("2026-12-16T00:00:00Z"), ZONE) === "2026-12-15"
        && bandDay(new Date("2026-03-09T04:59:00Z"), ZONE) === "2026-03-08",
      detail: "Dates are band-local around midnight and across DST, not UTC."
    },
    {
      name: "brain-health-capped-by-urgent",
      passed: bookingHealthLabel(95, 1) !== "Healthy" && bookingHealthLabel(95, 0) === "Healthy",
      detail: "Booking health is never Healthy while Urgent items exist."
    },
    {
      name: "brain-counter-prefill-ties-basis",
      passed: prefill !== null && recommendedOption !== undefined && prefill.amountMinor === recommendedOption.amountMinor && prefill.basis === recommendedOption.basis,
      detail: "The counter form prefills from the recommended option, and its basis line belongs to that option."
    },
    {
      name: "brain-region-normalized-and-fail-closed",
      passed: regionMatch(["OK"], { city: "Tulsa", region: "Oklahoma" }).status === "match"
        && regionMatch(metro, { city: "Norman", region: "Okla." }).status === "match"
        && regionMatch(metro, { city: "Tulsa", region: "OK" }).status === "no_match"
        && regionMatch(metro, { city: "Norman", region: null }).status === "unknown",
      detail: "OK, Oklahoma and Okla. match; metro cities match; a venue with no region stays unknown and is never let through."
    }
  ].map((result) => ({ ...result, source: "golden" as const }));
}
