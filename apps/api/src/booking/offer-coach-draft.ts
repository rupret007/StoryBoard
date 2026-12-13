import { OFFER_QUESTIONS, assertNoShowForecastText, offerNetMoney, showForecastOutboundAllowed, showForecastTextLeaks, type OfferEvaluation } from "@storyboard/shared";

export const OFFER_COACH_REVIEW = "Review pay and contract terms";

/** Builds from the evaluation only. The internal show forecast is never an input here. */
export function offerCoachDraft(evaluation: OfferEvaluation, subject: string | null) {
  const step = evaluation.nextStep;
  if (step.kind === "accept") return null;
  const line = step.kind === "clarify" ? OFFER_QUESTIONS[step.question]
    : step.amountMinor !== null && evaluation.currency
      ? `Would you be open to a ${offerNetMoney(step.amountMinor, evaluation.currency)} guarantee for the band?`
      : "Is there room to come up on the guaranteed fee for the band?";
  const cleanSubject = subject?.replace(/[\r\n]+/g, " ").trim().slice(0, 450);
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
