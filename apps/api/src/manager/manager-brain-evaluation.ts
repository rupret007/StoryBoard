import {
  bandDay, bandInstantDay, bookingHealthLabel, bookingNextAction, counterOffers, dateSlate, dateSlatePair, evaluateOffer, failingOptOutFixtures,
  failingRegionFixtures, failingReplyIntentFixtures, offerMove, offerMoves, readCampaignReply, readLoggedReply, readRepitchLater, recommendedCounter,
  regionMatch,
  unsettledShowsHint, weekendBoard,
  type BookingNextActionFact, type OfferEvaluationInput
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
  const slateVenue = (id: string, city: string, region: string) => ({
    id, name: `Fixture ${id}`, city, region, lat: null, lng: null, fitScore: 70, fitSource: "rating" as const,
    programmingMonths: [], driveMinutes: 30, doNotContact: false, activeStage: null
  });
  const dallasInput = (ids: readonly string[]) => ({
    today: TODAY, dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions: ["Dallas, TX"],
    venues: ids.map((id) => slateVenue(id, "Dallas", id === "ga" ? "GA" : "TX"))
  });
  const dallasSlate = dateSlate(dallasInput(["ga", "tx"]));
  const belowFloor = {
    id: "low", title: "Fixture low offer",
    evaluation: {
      verdict: "below_floor" as const, nextStep: { kind: "counter" as const, amountMinor: 40000 }, currency: "USD", date: "2026-12-18",
      takeHome: { lowMinor: 20000, highMinor: 20000 }, minimumTakeHomeMinor: 40000
    }
  };
  const optedDrop = offerMove({ ...belowFloor, optedOut: true });
  const quietDrop = offerMove({ ...belowFloor, doNotContact: true });
  const openCounter = offerMove(belowFloor);
  const lowOffer = { feeMinor: 20000, currency: "USD", belowFloor: true, sameNightHigher: false };
  const nextOptOut = bookingNextAction(fact({ optedOut: true, openOffer: { ...lowOffer, move: optedDrop } }));
  const nextQuiet = bookingNextAction(fact({ doNotContact: true, openOffer: { ...lowOffer, move: quietDrop } }));
  const loggedOptOut = readLoggedReply("Please remove me from your list. Try again in spring.", TODAY);
  const gmailOptOut = readCampaignReply({
    fromEmail: "booker@example-hall.test", subject: "Re: Booking", body: "Please remove me from your list. Try again in spring.", receivedAt: `${TODAY}T18:00:00.000Z`
  });
  const takeOffLogged = readLoggedReply("Take us off. Try again later", TODAY);
  const takeOffGmail = readCampaignReply({
    fromEmail: "booker@example-hall.test", subject: "Re: Booking", body: "Take us off. Try again later", receivedAt: `${TODAY}T18:00:00.000Z`
  });
  const hearLaterLogged = readLoggedReply("love to hear from you in the spring!", TODAY);
  const hearLaterGmail = readCampaignReply({
    fromEmail: "booker@example-hall.test", subject: "Re: Booking", body: "love to hear from you in the spring!", receivedAt: `${TODAY}T18:00:00.000Z`
  }, { signerName: "Sam", openDates: ["2026-12-18", "2026-12-19"], pressKitUrl: "https://example.test/epk" });
  const demoAsk = readCampaignReply({
    fromEmail: "booker@example-hall.test", subject: "Re: Booking", body: "I'd really love to hear your demo before we go further.", receivedAt: `${TODAY}T18:00:00.000Z`
  });
  const cityStateSlate = dateSlate({
    today: TODAY, dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions: ["Dallas, TX"],
    venues: [slateVenue("elpaso", "El Paso", "TX"), slateVenue("dallas", "Dallas", "TX")]
  });
  const usaSlate = dateSlate({
    today: TODAY, dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions: ["Dallas, TX"],
    venues: [slateVenue("gausa", "Dallas", "GA, USA"), slateVenue("dallas", "Dallas", "TX, USA")]
  });
  const reschedule = (body: string) => ({
    logged: readLoggedReply(body, TODAY),
    gmail: readCampaignReply({ fromEmail: "booker@example-hall.test", subject: "Re: Booking", body, receivedAt: `${TODAY}T18:00:00.000Z` })
  });
  const moveTheDate = reschedule("can you take us off the 12th and move us to the 19th?");
  const holdList = reschedule("take us off the hold list for the 18th");
  const doubleBooked = reschedule("Please take us off Friday, we double booked");
  const guestList = reschedule("Take me off the guest list");
  const regionFixtureFailures = failingRegionFixtures();
  const optOutFixtureFailures = failingOptOutFixtures(TODAY);
  const louisianaSlate = dateSlate({
    today: TODAY, dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions: ["LA"],
    venues: [
      slateVenue("greater", "Los Angeles", "Greater LA"),
      slateVenue("east", "Los Angeles", "East LA"),
      slateVenue("real", "Shreveport", "LA")
    ]
  });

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
    },
    {
      name: "brain-region-state-beats-same-city",
      passed: regionMatch(["Dallas, TX"], { city: "Dallas", region: "GA" }).status === "no_match"
        && regionMatch(["Oklahoma City metro (OKC, Norman, Edmond)"], { city: "Oklahoma City", region: "TX" }).status === "no_match"
        && regionMatch(["Oklahoma City metro (OKC, Norman, Edmond)"], { city: "Norman", region: "Arkansas" }).status === "no_match"
        && regionMatch(["DFW"], { city: "Dallas", region: "GA" }).status === "no_match"
        && regionMatch(["ATX"], { city: "Austin", region: "MN" }).status === "no_match"
        && regionMatch(["Kansas City, KS"], { city: "Kansas City", region: "MO" }).status === "match"
        && regionMatch(["Kansas"], { city: "Kansas City", region: "MO" }).status === "no_match"
        && regionMatch(["Dallas, GA"], { city: "Dallas", region: "TX" }).status === "no_match"
        && dallasSlate.entries.every((row) => row.venueId !== "ga")
        && dallasSlate.entries.some((row) => row.venueId === "tx")
        && dateSlatePair(dallasInput(["ga"]), "ga", "2026-12-18").status === "excluded",
      detail: "A recognized venue state must match the entry or the metro. Dallas, GA is not ranked and would not be staged."
    },
    {
      name: "brain-opt-out-overrides-offer-move",
      passed: optedDrop.action === "drop" && optedDrop.label === "Drop" && quietDrop.action === "drop"
        && openCounter.action === "counter"
        && nextOptOut.action === "drop" && nextOptOut.label === "Drop" && nextQuiet.action === "drop" && nextQuiet.label === "Drop",
      detail: "A $200 offer under a $400 floor is Counter until the venue is opted out or do-not-contact, and then Offer Check and Next both say Drop."
    },
    {
      name: "brain-opt-out-beats-try-again",
      passed: loggedOptOut.optOut === false && loggedOptOut.intent !== "interested" && loggedOptOut.repitch === null
        && gmailOptOut.kind === "unclear" && gmailOptOut.intent !== "interested" && gmailOptOut.repitch === null
        && readRepitchLater("Try us again in the spring", "2026-03-15")?.repitchOn === "2026-04-01",
      detail: "Please remove me, try again in spring is for a person, not a do-not-contact row. Spring said in March stays this spring."
    },
    {
      name: "brain-sound-guy-is-not-show-pay",
      passed: managerQuestionAsksAboutShowPay("Who's paying the sound guy for the next show?") === false
        && managerQuestionAsksAboutShowPay("What do we make on the next show?") === true,
      detail: "Paying the sound guy is crew, not the band's take-home on the next show."
    },
    {
      name: "brain-city-state-does-not-cover-the-state",
      passed: regionMatch(["Dallas, TX"], { city: "El Paso", region: "TX" }).status === "no_match"
        && regionMatch(["Oklahoma City, OK"], { city: "Guymon", region: "OK" }).status === "no_match"
        && regionMatch(["TX"], { city: "El Paso", region: "TX" }).status === "match"
        && regionMatch(["Texas"], { city: "El Paso", region: "TX" }).status === "match"
        && regionMatch(["TX", "Denton"], { city: "Denton", region: "MD" }).status === "no_match"
        && regionMatch(["TX", "Denton"], { city: "Denton", region: "TX" }).status === "match"
        && regionMatch(["Denton"], { city: "Denton", region: "MD" }).status === "match"
        && cityStateSlate.entries.every((row) => row.venueId !== "elpaso")
        && cityStateSlate.entries.some((row) => row.venueId === "dallas")
        && dateSlatePair({
          today: TODAY, dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions: ["Dallas, TX"],
          venues: [slateVenue("elpaso", "El Paso", "TX")]
        }, "elpaso", "2026-12-18").status === "excluded",
      detail: "Dallas, TX does not rank El Paso or stage it. A bare Denton next to TX does not rank Denton, MD. A lone TX or Texas still covers El Paso."
    },
    {
      name: "brain-take-us-off-is-opt-out",
      passed: takeOffLogged.intent === "decline" && takeOffLogged.optOut === true && takeOffLogged.repitch === null
        && takeOffGmail.kind === "opt_out" && takeOffGmail.repitch === null,
      detail: "Take us off, with no word list, is an opt-out on a logged reply and on Gmail. Try again later does not nurture."
    },
    {
      name: "brain-hear-from-you-later-is-nurture",
      passed: hearLaterLogged.intent === "decline" && hearLaterLogged.optOut === false && hearLaterLogged.repitch?.repitchOn === "2027-03-01"
        && hearLaterGmail.kind === "not_booking" && hearLaterGmail.suggestedReply === null
        && hearLaterGmail.repitch?.repitchOn === "2027-03-01" && /nurture/.test(hearLaterGmail.recommendedNextAction)
        && demoAsk.kind === "asks_links"
        && failingReplyIntentFixtures(TODAY).length === 0,
      detail: failingReplyIntentFixtures(TODAY).length
        ? `Reply intent fixtures failed: ${failingReplyIntentFixtures(TODAY).join(", ")}`
        : "love to hear from you in the spring is a nurture date, not a Gmail pitch to send now. A demo, samples, or recordings ask stays a links request."
    },
    {
      name: "brain-unrecognized-venue-state-is-no-match",
      passed: regionMatch(["Dallas, TX"], { city: "Dallas", region: "GA, USA" }).status === "no_match"
        && regionMatch(["Dallas, TX"], { city: "Dallas", region: "Georgia, USA" }).status === "no_match"
        && regionMatch(["Dallas, TX"], { city: "Dallas", region: "Dallas, GA 30132" }).status === "no_match"
        && regionMatch(["Dallas, TX"], { city: "Dallas", region: "Georgia (US)" }).status === "no_match"
        && regionMatch(["DFW"], { city: "Dallas", region: "GA, USA" }).status === "no_match"
        && regionMatch(["Oklahoma City metro (OKC, Norman, Edmond)"], { city: "Norman", region: "Arkansas, USA" }).status === "no_match"
        && regionMatch(["Dallas, TX"], { city: "Dallas", region: "TX, USA" }).status === "match"
        && regionMatch(["Dallas, TX"], { city: "Dallas", region: "Dallas, TX 75201" }).status === "match"
        && usaSlate.entries.every((row) => row.venueId !== "gausa")
        && usaSlate.entries.some((row) => row.venueId === "dallas")
        && dateSlatePair({
          today: TODAY, dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions: ["Dallas, TX"],
          venues: [slateVenue("gausa", "Dallas", "GA, USA")]
        }, "gausa", "2026-12-18").status === "excluded",
      detail: "GA, USA and Georgia (US) are Georgia, so Dallas, TX does not rank or stage them. TX, USA still matches Dallas."
    },
    {
      name: "brain-reschedule-take-off-is-not-opt-out",
      passed: !moveTheDate.logged.optOut && moveTheDate.gmail.kind !== "opt_out"
        && !holdList.logged.optOut && holdList.gmail.kind !== "opt_out"
        && !doubleBooked.logged.optOut && doubleBooked.gmail.kind !== "opt_out"
        && moveTheDate.logged.intent !== "decline" && doubleBooked.logged.intent !== "decline",
      detail: "Moving a date, a hold, or a double-booked Friday is not an opt-out and does not close the booking."
    },
    {
      name: "brain-ambiguous-take-off-goes-to-a-person",
      passed: !guestList.logged.optOut && guestList.gmail.kind === "unclear"
        && /Read it yourself/.test(guestList.gmail.recommendedNextAction)
        && guestList.gmail.repitch === null,
      detail: "Take me off the guest list is not an opt-out. Gmail leaves it for a person and does not block the sender."
    },
    {
      name: "brain-region-match-fixtures",
      passed: regionFixtureFailures.length === 0
        && louisianaSlate.entries.every((row) => row.venueId === "real")
        && louisianaSlate.entries.length === 1,
      detail: regionFixtureFailures.length
        ? `Region fixtures failed: ${regionFixtureFailures.join(", ")}`
        : "Every region fixture matches, and Greater LA is not ranked under a Louisiana entry."
    },
    {
      name: "brain-opt-out-fixtures",
      passed: optOutFixtureFailures.length === 0,
      detail: optOutFixtureFailures.length
        ? `Opt-out fixtures failed: ${optOutFixtureFailures.join(", ")}`
        : "Every take-off fixture matches on the shared reader, a logged reply, and Gmail."
    }
  ].map((result) => ({ ...result, source: "golden" as const }));
}
