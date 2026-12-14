import test from "node:test";
import assert from "node:assert/strict";
import {
  BOOKING_NEXT_ACTION_DROP_AFTER_FOLLOW_UPS,
  BOOKING_NEXT_ACTION_FOLLOW_UP_DAYS,
  BOOKING_NEXT_ACTION_HOLD_SOON_DAYS,
  BOOKING_NEXT_ACTION_LABELS,
  BOOKING_NEXT_ACTION_LOW_CONFIDENCE,
  bookingNextAction,
  bookingNextActionNeedsPerson,
  bookingNextActions,
  campaignIntentToReply,
  replyConfidenceIsLow
} from "../dist/index.js";

const today = "2026-12-04";

function fact(over = {}) {
  return {
    id: "b1",
    title: "Example Hall show",
    stage: "conversation",
    targetDate: "2026-12-18",
    holdExpiresOn: null,
    daysSinceLastTouch: 3,
    followUpDue: false,
    followUpCount: 0,
    latestReply: "none",
    replyConfidence: null,
    declined: false,
    optedOut: false,
    bounced: false,
    openOffer: null,
    pendingApproval: false,
    callPreferred: false,
    today,
    ...over
  };
}

function decided(over = {}) {
  return bookingNextAction(fact(over));
}

test("confirmed and closed bookings wait, and do not need a person", () => {
  const confirmed = decided({ stage: "confirmed" });
  assert.equal(confirmed.action, "wait");
  assert.match(confirmed.reason, /already confirmed/);
  assert.equal(bookingNextActionNeedsPerson(confirmed.action), false);
  const closed = decided({ stage: "closed", declined: true });
  assert.equal(closed.action, "wait");
  assert.match(closed.reason, /already closed/);
  assert.equal(closed.inputs.declined, true, "the facts still record that they passed");
});

test("an open approval waits, even if a follow-up is also due", () => {
  const result = decided({ pendingApproval: true, followUpDue: true, declined: true });
  assert.equal(result.action, "wait");
  assert.match(result.reason, /Approvals/);
  assert.equal(result.inputs.pendingApproval, true);
});

test("opt-out, a confident no, a decline flag, a bounce, and too many unanswered follow-ups all drop", () => {
  assert.equal(decided({ optedOut: true }).action, "drop");
  assert.match(decided({ optedOut: true }).reason, /asked not to be pitched/);
  assert.match(decided({ doNotContact: true }).reason, /do not contact/);
  assert.match(decided({ doNotContact: true, optedOut: true }).reason, /do not contact/, "the venue flag wins when both are set");
  assert.equal(decided({ declined: true }).action, "drop");
  assert.equal(decided({ latestReply: "no", replyConfidence: 0.9 }).action, "drop");
  assert.equal(decided({ bounced: true }).action, "drop");
  assert.match(decided({ bounced: true }).reason, /bounced/);
  const quiet = decided({ followUpCount: BOOKING_NEXT_ACTION_DROP_AFTER_FOLLOW_UPS, latestReply: "none" });
  assert.equal(quiet.action, "drop");
  assert.match(quiet.reason, /No reply after 3 follow-ups/);
});

test("a low-confidence no is not treated as a drop", () => {
  const result = decided({ latestReply: "no", replyConfidence: BOOKING_NEXT_ACTION_LOW_CONFIDENCE - 0.01 });
  assert.equal(result.action, "follow_up");
  assert.match(result.reason, /unclear/);
  assert.equal(replyConfidenceIsLow(result.inputs.replyConfidence), true);
});

test("an offer below the floor or behind a same-night offer suggests a counter", () => {
  const floor = decided({
    stage: "offer",
    openOffer: { feeMinor: 20000, currency: "USD", belowFloor: true, sameNightHigher: false }
  });
  assert.equal(floor.action, "counter");
  assert.match(floor.reason, /fee floor/);
  assert.equal(floor.inputs.belowFloor, true);
  const match = decided({
    stage: "offer",
    openOffer: { feeMinor: 30000, currency: "USD", belowFloor: false, sameNightHigher: true }
  });
  assert.equal(match.action, "counter");
  assert.match(match.reason, /same night is higher/);
  const terms = decided({ latestReply: "counter", replyConfidence: 0.8 });
  assert.equal(terms.action, "counter");
  assert.match(terms.reason, /sent terms back/);
});

test("holds that are undated, past, today, or soon need a person; a distant hold does not", () => {
  assert.match(decided({ stage: "hold", holdExpiresOn: null }).reason, /no end date/);
  assert.equal(decided({ stage: "hold", holdExpiresOn: "2026-12-03" }).action, "hold");
  assert.match(decided({ stage: "hold", holdExpiresOn: "2026-12-03" }).reason, /has passed/);
  assert.match(decided({ stage: "hold", holdExpiresOn: today }).reason, /ends today/);
  const soon = decided({ stage: "hold", holdExpiresOn: "2026-12-11" });
  assert.equal(soon.action, "hold");
  assert.equal(soon.inputs.holdExpiresOn, "2026-12-11");
  assert.match(soon.reason, /ends in 7 days/);
  const later = decided({ stage: "hold", holdExpiresOn: "2026-12-12", daysSinceLastTouch: 1 });
  assert.equal(later.action, "wait");
  assert.equal(BOOKING_NEXT_ACTION_HOLD_SOON_DAYS, 7);
});

test("a confident yes, when the booking is not already on hold, suggests placing a hold", () => {
  const result = decided({ latestReply: "yes", replyConfidence: 0.95, stage: "conversation" });
  assert.equal(result.action, "hold");
  assert.match(result.reason, /said yes/);
  const already = decided({ latestReply: "yes", replyConfidence: 0.95, stage: "hold", holdExpiresOn: "2027-01-01", daysSinceLastTouch: 1 });
  assert.equal(already.action, "wait");
});

test("an unclear or low-confidence reply asks a person to read it, and is not used to hold or drop", () => {
  assert.equal(decided({ latestReply: "unclear", replyConfidence: 0.9 }).action, "follow_up");
  assert.equal(decided({ latestReply: "yes", replyConfidence: 0.2 }).action, "follow_up");
  assert.match(decided({ latestReply: "yes", replyConfidence: 0.2 }).reason, /unclear/);
});

test("a preferred-call room that is due, stalled, or asking a question suggests a call, and never places it", () => {
  const due = decided({ callPreferred: true, followUpDue: true });
  assert.equal(due.action, "call");
  assert.match(due.reason, /will not place the call/);
  assert.match(due.reason, /follow-up is due/);
  const stalled = decided({ callPreferred: true, daysSinceLastTouch: 14 });
  assert.equal(stalled.action, "call");
  assert.match(stalled.reason, /14 days/);
  const question = decided({ callPreferred: true, latestReply: "question", replyConfidence: 0.8, daysSinceLastTouch: 1 });
  assert.equal(question.action, "call");
  assert.match(question.reason, /asked a question/);
  const notPreferred = decided({ callPreferred: false, latestReply: "question", replyConfidence: 0.8, daysSinceLastTouch: 1 });
  assert.equal(notPreferred.action, "follow_up");
  assert.match(notPreferred.reason, /asked a question/);
});

test("a due or overdue follow-up is next when a call is not preferred", () => {
  const due = decided({ followUpDue: true });
  assert.equal(due.action, "follow_up");
  assert.match(due.reason, /follow-up is due/);
  assert.match(due.reason, /nothing is sent/i);
  const quiet = decided({ daysSinceLastTouch: BOOKING_NEXT_ACTION_FOLLOW_UP_DAYS });
  assert.equal(quiet.action, "follow_up");
  assert.match(quiet.reason, /No reply in 7 days/);
});

test("a confident maybe suggests a follow-up; a recent touch waits; a bare target waits", () => {
  const maybe = decided({ latestReply: "maybe", replyConfidence: 0.7, daysSinceLastTouch: 1 });
  assert.equal(maybe.action, "follow_up");
  assert.match(maybe.reason, /might be interested/);
  const wait = decided({ daysSinceLastTouch: 2 });
  assert.equal(wait.action, "wait");
  assert.match(wait.reason, /recently/);
  const target = decided({ stage: "target", daysSinceLastTouch: null });
  assert.equal(target.action, "wait");
  assert.match(target.reason, /still a target/);
  const noTouch = decided({ stage: "outreach", daysSinceLastTouch: null });
  assert.equal(noTouch.action, "wait");
  assert.match(noTouch.reason, /No outreach/);
});

test("every decision includes the facts it used, and the batch keeps titles and ids", () => {
  const result = decided({ followUpDue: true, followUpCount: 1 });
  assert.equal(result.label, BOOKING_NEXT_ACTION_LABELS.follow_up);
  assert.deepEqual(result.inputs, {
    stage: "conversation",
    targetDate: "2026-12-18",
    holdExpiresOn: null,
    daysSinceLastTouch: 3,
    followUpDue: true,
    followUpCount: 1,
    latestReply: "none",
    replyConfidence: null,
    declined: false,
    optedOut: false,
    doNotContact: false,
    bounced: false,
    belowFloor: null,
    sameNightHigher: null,
    pendingApproval: false,
    callPreferred: false,
    offerMove: null,
    repitchOn: null,
    today
  });
  const list = bookingNextActions([fact({ id: "a", title: "A" }), fact({ id: "b", title: "B", followUpDue: true })]);
  assert.deepEqual(list.map((row) => [row.id, row.title, row.action]), [["a", "A", "wait"], ["b", "B", "follow_up"]]);
});

test("the same facts always produce the same decision", () => {
  const first = bookingNextAction(fact({ followUpDue: true, today: "2026-12-04" }));
  const second = bookingNextAction(fact({ followUpDue: true, today: "2026-12-04" }));
  assert.deepEqual(first, second);
});

test("campaign reply intents map onto this engine without inventing a yes", () => {
  assert.equal(campaignIntentToReply("interested"), "maybe");
  assert.equal(campaignIntentToReply("offer"), "counter");
  assert.equal(campaignIntentToReply("needs_info"), "question");
  assert.equal(campaignIntentToReply("decline"), "no");
  assert.equal(campaignIntentToReply("unknown"), "unclear");
  assert.equal(campaignIntentToReply("out_of_office"), "none");
  assert.equal(campaignIntentToReply(null), "none");
});

const strongMove = { policy: "next_move_v1", action: "accept", label: "Accept", verdict: "strong", verdictLabel: "Strong", reason: "Strong offer: the low estimate clears your fee floor by at least 20%.", counter: null, rival: null };

test("an open offer's step is the shared Offer Check move, even when the old fee rule says counter", () => {
  // The Rusty Amp case: the gross-fee rule flagged a counter while Offer Check called the take-home Strong.
  const result = decided({ stage: "offer", openOffer: { feeMinor: 60000, currency: "USD", belowFloor: true, sameNightHigher: true, move: strongMove } });
  assert.equal(result.action, "accept");
  assert.equal(result.label, "Accept");
  assert.equal(result.reason, strongMove.reason);
  assert.equal(result.policy, "next_move_v1");
  assert.equal(result.inputs.offerMove, "accept");
  // Without a move the older rule still applies, and the decision says no shared policy decided it.
  const legacy = decided({ stage: "offer", openOffer: { feeMinor: 30000, currency: "USD", belowFloor: true, sameNightHigher: false } });
  assert.equal(legacy.action, "counter");
  assert.equal(legacy.policy, null);
});

test("opt-out, bounce and pending approvals still beat the offer move", () => {
  const offer = { feeMinor: 60000, currency: "USD", belowFloor: false, sameNightHigher: false, move: strongMove };
  assert.equal(decided({ openOffer: offer, optedOut: true }).action, "drop");
  assert.equal(decided({ openOffer: offer, bounced: true }).action, "drop");
  assert.equal(decided({ openOffer: offer, pendingApproval: true }).action, "wait");
});

test("nurture waits for the band-local re-pitch day, then follows up; it runs before the decline rule", () => {
  const waiting = decided({ stage: "nurture", latestReply: "no", replyConfidence: 0.9, declined: false, repitchOn: "2027-03-01" });
  assert.equal(waiting.action, "nurture");
  assert.match(waiting.reason, /Re-pitch on Mon, Mar 1, 2027/);
  assert.equal(bookingNextActionNeedsPerson(waiting.action), false);
  assert.equal(waiting.inputs.repitchOn, "2027-03-01");
  const due = decided({ stage: "nurture", latestReply: "no", repitchOn: "2027-03-01", today: "2027-03-01" });
  assert.equal(due.action, "follow_up");
  assert.match(due.reason, /nothing is sent/);
  assert.equal(decided({ stage: "nurture", repitchOn: null }).action, "nurture");
  // An opt-out still wins over a re-pitch date.
  assert.equal(decided({ stage: "nurture", repitchOn: "2027-03-01", optedOut: true }).action, "drop");
  assert.equal(BOOKING_NEXT_ACTION_LABELS.nurture, "Nurture");
});
