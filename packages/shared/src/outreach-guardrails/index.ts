import { bookingDestination } from "./checks/booking-destination";
import { OUTREACH_GUARDRAILS_POLICY_VERSION, type GuardrailContext, type GuardrailReport, type OutreachDraft } from "./types";
import { pitchClarity } from "./checks/pitch-clarity";
import { travelDirection } from "./checks/travel-direction";
import { askType } from "./checks/ask-type";
import { entityClaims } from "./checks/entity-claims";
import { recipientKind } from "./checks/recipient-kind";
import { formatting } from "./checks/formatting";
import { replyRecipients } from "./checks/thread-hygiene-recipients";
import { unavailable } from "./copy";

export * from "./types";
export { unavailable as guardrailUnavailable } from "./copy";
export { classifySentenceDirection } from "./checks/travel-direction";

const checks = [bookingDestination, pitchClarity, travelDirection, askType, entityClaims, recipientKind, formatting, replyRecipients];

export function evaluateOutreachGuardrails(draft: OutreachDraft, ctx: GuardrailContext): Omit<GuardrailReport, "critique"> {
  const base = { policyVersion: OUTREACH_GUARDRAILS_POLICY_VERSION, contentHash: ctx.contentHash } as const;
  try {
    const findings = checks.flatMap(check => check(draft, ctx));
    return { ...base, findings, verdict: findings.some(f => f.severity === "block") ? "block" : findings.length ? "warn" : "pass" };
  } catch {
    return { ...base, findings: [unavailable()], verdict: "block" };
  }
}
