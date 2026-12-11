import { OFFER_QUESTIONS, offerNetMoney, type OfferEvaluation } from "@storyboard/shared";

export const OFFER_COACH_REVIEW = "Review pay and contract terms";

export function offerCoachDraft(evaluation: OfferEvaluation, subject: string | null) {
  const step = evaluation.nextStep;
  if (step.kind === "accept") return null;
  const line = step.kind === "clarify" ? OFFER_QUESTIONS[step.question]
    : step.amountMinor !== null && evaluation.currency
      ? `Would you be open to a ${offerNetMoney(step.amountMinor, evaluation.currency)} guarantee for the band?`
      : "Is there room to come up on the guaranteed fee for the band?";
  const cleanSubject = subject?.replace(/[\r\n]+/g, " ").trim().slice(0, 450);
  return {
    subject: cleanSubject ? (/^re:\s*/i.test(cleanSubject) ? cleanSubject : `Re: ${cleanSubject}`) : "Booking terms",
    body: `Hi,\n\nThanks for the offer. ${line}`
  };
}
