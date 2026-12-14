import {
  COUNTER_TIER_LABEL, OFFER_QUESTIONS, assertNoShowForecastText, offerNetMoney, showForecastOutboundAllowed, showForecastTextLeaks,
  type CounterTier, type OfferEvaluation
} from "@storyboard/shared";

export const OFFER_COACH_REVIEW = "Review pay and contract terms";

/** Builds from the evaluation only. The internal show forecast is never an input here. */
export function offerCoachDraft(evaluation: OfferEvaluation, subject: string | null) {
  const step = evaluation.nextStep;
  if (step.kind === "accept") return null;
  const line = step.kind === "clarify" ? OFFER_QUESTIONS[step.question]
    : step.amountMinor !== null && evaluation.currency
      ? `Would you be open to a ${offerNetMoney(step.amountMinor, evaluation.currency)} guarantee for the band?`
      : "Is there room to come up on the guaranteed fee for the band?";
  // The subject is the venue's own text. Bidi controls, zero-width joiners and marks, invisible
  // operators, deprecated format controls and tag characters are dropped so it reads as it looks.
  const cleanSubject = subject?.replace(/[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u{E0000}-\u{E007F}]/gu, "")
    .replace(/[\u00A0\u2007\u202F]/g, " ")
    // eslint-disable-next-line no-control-regex -- C0, C1 and line separators would break the header or hide text.
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, 450);
  // SHOW_FORECAST_POLICY is read on every draft, not captured once.
  const forecastBlocked = !showForecastOutboundAllowed();
  const safeSubject = cleanSubject && !(forecastBlocked && showForecastTextLeaks(cleanSubject).length) ? cleanSubject : null;
  const draft = {
    subject: safeSubject ? (/^re:\s*/i.test(safeSubject) ? safeSubject : `Re: ${safeSubject}`) : "Booking terms",
    body: `Hi,\n\nThanks for the offer. ${line}`
  };
  assertNoShowForecastText(draft.subject, draft.body);
  return draft;
}

/** Only the chosen amount goes out. Tier names, take-home, member shares and forecasts stay internal. */
export function counterOfferDraft(evaluation: OfferEvaluation, amountMinor: number, subject: string | null) {
  return offerCoachDraft({ ...evaluation, nextStep: { kind: "counter", amountMinor } }, subject)!;
}

type OfferCoachDraftItem = {
  venueId?: string;
  message: { to: string; subject: string; body: string; threadId?: string };
};

/**
 * The approval an offer-check draft becomes. Always pending. It has no campaign block, so approving it
 * can only create a Gmail draft (or, for an agent reply, a copy to review); it can never become a send.
 */
export function offerCoachApproval(input: {
  title: string;
  agent: boolean;
  key: string;
  version: string;
  opportunityId: string | null;
  replyLink: { replyId?: string; bookingReplyId?: string };
  providerMessageId: string | null;
  draft: OfferCoachDraftItem;
  counter: { tier: CounterTier; amountMinor: number } | null;
  actor: { actorLabel: string; actorOperatorId: string };
}) {
  const { counter } = input;
  return {
    title: counter ? `${OFFER_COACH_REVIEW} · ${COUNTER_TIER_LABEL[counter.tier]} counter · ${input.title}` : `${OFFER_COACH_REVIEW} · ${input.title}`,
    actionType: input.agent ? "booking_agent_reply_review" : "outbound_email_batch",
    status: "pending" as const,
    payload: {
      ...input.replyLink,
      ...(input.providerMessageId ? { offerCoachMessageId: input.providerMessageId } : {}),
      offerCoachKey: input.key,
      offerCoachVersion: input.version,
      ...(counter ? { counterTier: counter.tier, counterAmountMinor: counter.amountMinor } : {}),
      moneyTermsReview: true,
      drafts: [input.draft]
    },
    opportunityId: input.opportunityId,
    proposedBy: input.actor.actorLabel,
    actorOperatorId: input.actor.actorOperatorId
  };
}
