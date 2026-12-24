/**
 * Next-best-action for one booking: follow up, counter, accept, ask, compare,
 * hold, call, nurture, drop or wait. Pure and deterministic. Every decision has
 * a reason and the facts it used. An open offer's move comes from next-move.ts,
 * the same move Offer Check shows. Suggestions only ever advise; nothing here
 * sends, calls, or changes a booking.
 */
import { bandDayLabel } from "./band-time";
import { offerContactBlock, OFFER_MOVE_LABELS, type OfferMove } from "./next-move";

export const BOOKING_NEXT_ACTIONS = ["follow_up", "counter", "accept", "ask", "compare", "hold", "call", "nurture", "drop", "wait"] as const;
export type BookingNextAction = (typeof BOOKING_NEXT_ACTIONS)[number];

export const BOOKING_NEXT_ACTION_LABELS: Record<BookingNextAction, string> = {
  follow_up: "Follow up",
  counter: OFFER_MOVE_LABELS.counter,
  accept: OFFER_MOVE_LABELS.accept,
  ask: OFFER_MOVE_LABELS.ask,
  compare: OFFER_MOVE_LABELS.compare,
  hold: "Work the hold",
  call: "Call",
  nurture: "Nurture",
  drop: "Drop",
  wait: "Wait"
};

/** Days without a reply after which a follow-up is the next step. */
export const BOOKING_NEXT_ACTION_FOLLOW_UP_DAYS = 7;
/** A hold this close to its last day should be confirmed or released. */
export const BOOKING_NEXT_ACTION_HOLD_SOON_DAYS = 7;
/** Days quiet after which a call may be better than another email, for rooms you usually call. */
export const BOOKING_NEXT_ACTION_STALL_DAYS = 14;
/** Below this, a reply's meaning is not used to drop, hold, or counter. A person should read it. */
export const BOOKING_NEXT_ACTION_LOW_CONFIDENCE = 0.6;
/** Follow-ups with no reply after which dropping the booking is the suggestion. */
export const BOOKING_NEXT_ACTION_DROP_AFTER_FOLLOW_UPS = 3;

export const BOOKING_NEXT_ACTION_STAGES = [
  "target", "outreach", "conversation", "nurture", "offer", "hold", "confirmed", "closed"
] as const;
export type BookingNextActionStage = (typeof BOOKING_NEXT_ACTION_STAGES)[number];

export const BOOKING_NEXT_ACTION_REPLIES = ["yes", "maybe", "no", "question", "counter", "unclear", "none"] as const;
export type BookingNextActionReply = (typeof BOOKING_NEXT_ACTION_REPLIES)[number];

export type BookingNextActionOffer = {
  feeMinor: number | null;
  currency: string;
  belowFloor: boolean;
  sameNightHigher: boolean;
  /** The Offer Check move for this offer. When present it decides, so every screen agrees. */
  move?: OfferMove | null;
};

export type BookingNextActionFact = {
  id: string;
  title: string;
  stage: BookingNextActionStage;
  /** YYYY-MM-DD, or null if no date is set. */
  targetDate: string | null;
  /** YYYY-MM-DD, or null if there is no hold end date. */
  holdExpiresOn: string | null;
  /** Whole days since the last outbound touch; null if none. */
  daysSinceLastTouch: number | null;
  followUpDue: boolean;
  followUpCount: number;
  latestReply: BookingNextActionReply;
  /** 0–1 when a reply was classified; null if there is no reply or no score. */
  replyConfidence: number | null;
  declined: boolean;
  optedOut: boolean;
  /** Venue flag, separate from an address opt-out so both screens use one rule. */
  doNotContact?: boolean;
  bounced: boolean;
  openOffer: BookingNextActionOffer | null;
  pendingApproval: boolean;
  /** Regular or warm rooms, where a call is often the better next step. */
  callPreferred: boolean;
  /** For a booking in nurture: the band-local day to pitch again, YYYY-MM-DD. */
  repitchOn?: string | null;
  /** Injected band-local "today" as YYYY-MM-DD so the same facts always yield the same decision. */
  today: string;
};

export type BookingNextActionInputs = {
  stage: BookingNextActionStage;
  targetDate: string | null;
  holdExpiresOn: string | null;
  daysSinceLastTouch: number | null;
  followUpDue: boolean;
  followUpCount: number;
  latestReply: BookingNextActionReply;
  replyConfidence: number | null;
  declined: boolean;
  optedOut: boolean;
  doNotContact: boolean;
  bounced: boolean;
  belowFloor: boolean | null;
  sameNightHigher: boolean | null;
  pendingApproval: boolean;
  callPreferred: boolean;
  offerMove: OfferMove["action"] | null;
  repitchOn: string | null;
  today: string;
};

export type BookingNextActionDecision = {
  action: BookingNextAction;
  label: string;
  /** next_move_v1 when the shared offer move decided this step. */
  policy: OfferMove["policy"] | null;
  reason: string;
  inputs: BookingNextActionInputs;
};

const DAY_MS = 86_400_000;

export function bookingNextActionNeedsPerson(action: BookingNextAction) {
  return action !== "wait" && action !== "nurture";
}

export function replyConfidenceIsLow(confidence: number | null) {
  return confidence != null && Number.isFinite(confidence) && confidence < BOOKING_NEXT_ACTION_LOW_CONFIDENCE;
}

export type CampaignReplyIntent = "interested" | "offer" | "needs_info" | "decline" | "out_of_office" | "unknown" | null;

/** Map a stored campaign-reply intent onto this engine's smaller set. Out-of-office is ignored. */
export function campaignIntentToReply(intent: CampaignReplyIntent): BookingNextActionReply {
  switch (intent) {
    case "interested": return "maybe";
    case "offer": return "counter";
    case "needs_info": return "question";
    case "decline": return "no";
    case "unknown": return "unclear";
    default: return "none";
  }
}


function daysUntil(today: string, date: string) {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
}

function decide(action: BookingNextAction, reason: string, fact: BookingNextActionFact): BookingNextActionDecision {
  return {
    action,
    label: BOOKING_NEXT_ACTION_LABELS[action],
    policy: fact.openOffer?.move && action === fact.openOffer.move.action ? fact.openOffer.move.policy : null,
    reason,
    inputs: {
      stage: fact.stage,
      targetDate: fact.targetDate,
      holdExpiresOn: fact.holdExpiresOn,
      daysSinceLastTouch: fact.daysSinceLastTouch,
      followUpDue: fact.followUpDue,
      followUpCount: fact.followUpCount,
      latestReply: fact.latestReply,
      replyConfidence: fact.replyConfidence,
      declined: fact.declined,
      optedOut: fact.optedOut,
      doNotContact: fact.doNotContact === true,
      bounced: fact.bounced,
      belowFloor: fact.openOffer ? fact.openOffer.belowFloor : null,
      sameNightHigher: fact.openOffer ? fact.openOffer.sameNightHigher : null,
      pendingApproval: fact.pendingApproval,
      callPreferred: fact.callPreferred,
      offerMove: fact.openOffer?.move?.action ?? null,
      repitchOn: fact.repitchOn ?? null,
      today: fact.today
    }
  };
}

/**
 * The next step for one booking. Rules run in the order below; the first match wins.
 * Confirmed and closed bookings are a wait (callers usually leave them off the list).
 */
export function bookingNextAction(fact: BookingNextActionFact): BookingNextActionDecision {
  const confident = (reply: BookingNextActionReply) =>
    fact.latestReply === reply && !replyConfidenceIsLow(fact.replyConfidence);
  const unclearReply = fact.latestReply !== "none" && (
    fact.latestReply === "unclear" || replyConfidenceIsLow(fact.replyConfidence)
  );

  if (fact.stage === "confirmed" || fact.stage === "closed") {
    return decide("wait", fact.stage === "confirmed"
      ? "This booking is already confirmed."
      : "This booking is already closed.", fact);
  }
  if (fact.pendingApproval) {
    return decide("wait", "A decision is already waiting in Approvals. Nothing else should go out until that is decided.", fact);
  }
  const blocked = offerContactBlock(fact);
  if (blocked) return decide("drop", blocked.reason, fact);
  if (fact.bounced) {
    return decide("drop", "The last message bounced, so that address is blocked. Find a working email, or reach them by phone or their booking form, before pitching again.", fact);
  }
  // "Try us again in the spring" still carries a decline intent, so nurture runs before the decline rule.
  if (fact.stage === "nurture") {
    if (!fact.repitchOn) return decide("nurture", "They asked to hear from you later. Set a re-pitch date in Venues.", fact);
    if (fact.repitchOn > fact.today) {
      return decide("nurture", `They asked to hear from you later. Re-pitch on ${bandDayLabel(fact.repitchOn)}; nothing goes out before then.`, fact);
    }
    return decide("follow_up", `Re-pitch time: they asked you to try again on or after ${bandDayLabel(fact.repitchOn)}. Preparing a pitch only creates an approval; nothing is sent.`, fact);
  }
  if (fact.declined || confident("no")) {
    return decide("drop", "They passed on this booking.", fact);
  }
  if (fact.followUpCount >= BOOKING_NEXT_ACTION_DROP_AFTER_FOLLOW_UPS && fact.latestReply === "none") {
    return decide("drop", `No reply after ${fact.followUpCount} follow-ups. Consider dropping this booking.`, fact);
  }
  // The shared offer move decides for an open offer, so this list never contradicts Offer Check.
  const offerMove = fact.openOffer?.move;
  if (offerMove) return decide(offerMove.action, offerMove.reason, fact);
  if (fact.openOffer && (fact.openOffer.belowFloor || fact.openOffer.sameNightHigher)) {
    if (fact.openOffer.belowFloor) {
      return decide("counter", "The offer is below your fee floor, so a counter is the next step.", fact);
    }
    return decide("counter", "Another open offer for the same night is higher, so you could ask this venue to match it.", fact);
  }
  if (confident("counter")) {
    return decide("counter", "They sent terms back. Check the offer and decide on a counter or a yes.", fact);
  }
  if (fact.stage === "hold") {
    const days = fact.holdExpiresOn ? daysUntil(fact.today, fact.holdExpiresOn) : null;
    if (days == null) {
      return decide("hold", "This date is on hold with no end date set. Confirm or release it.", fact);
    }
    if (days < 0) {
      return decide("hold", "The hold date has passed. Confirm or release it.", fact);
    }
    if (days === 0) {
      return decide("hold", "The hold ends today. Confirm or release it.", fact);
    }
    if (days <= BOOKING_NEXT_ACTION_HOLD_SOON_DAYS) {
      return decide("hold", `The hold ends in ${days} day${days === 1 ? "" : "s"}. Confirm or release it.`, fact);
    }
  }
  if (confident("yes") && fact.stage !== "hold") {
    return decide("hold", "They said yes. Place or confirm a hold before anything is booked.", fact);
  }
  if (unclearReply) {
    return decide("follow_up", "The last reply is unclear, so a person should read it before anything is decided.", fact);
  }
  if (fact.callPreferred && (fact.followUpDue
    || (fact.daysSinceLastTouch != null && fact.daysSinceLastTouch >= BOOKING_NEXT_ACTION_STALL_DAYS)
    || confident("question"))) {
    const why = confident("question")
      ? "they asked a question"
      : fact.followUpDue
        ? "a follow-up is due"
        : `there has been no reply in ${fact.daysSinceLastTouch} days`;
    return decide("call", `This is a room you usually call, and ${why}. BandDuder will not place the call.`, fact);
  }
  if (fact.followUpDue) {
    return decide("follow_up", "A follow-up is due. Preparing one only creates an approval; nothing is sent.", fact);
  }
  if (fact.daysSinceLastTouch != null && fact.daysSinceLastTouch >= BOOKING_NEXT_ACTION_FOLLOW_UP_DAYS) {
    return decide("follow_up", `No reply in ${fact.daysSinceLastTouch} days. Preparing a follow-up only creates an approval; nothing is sent.`, fact);
  }
  if (confident("question")) {
    return decide("follow_up", "They asked a question. Send what they asked for.", fact);
  }
  if (confident("maybe")) {
    return decide("follow_up", "They might be interested. Check the calendar, then answer with dates.", fact);
  }
  if (fact.stage === "target" && fact.daysSinceLastTouch == null) {
    return decide("wait", "This is still a target, not an open conversation.", fact);
  }
  if (fact.daysSinceLastTouch == null) {
    return decide("wait", "No outreach has gone out yet.", fact);
  }
  return decide("wait", "You reached them recently. Wait for a reply.", fact);
}

export function bookingNextActions(facts: readonly BookingNextActionFact[]): Array<BookingNextActionDecision & { id: string; title: string }> {
  return facts.map((fact) => ({ ...bookingNextAction(fact), id: fact.id, title: fact.title }));
}
