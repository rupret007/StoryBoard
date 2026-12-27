import { z } from "zod";

export const OUTREACH_GUARDRAILS_POLICY_VERSION = "outreach_guardrails_v3";

/** Older venue outreach batches used this placeholder when no contact was on file. */
export function isPlaceholderRecipient(email: string) {
  return email.trim().toLowerCase() === "booking@venue.mock";
}

export const venueContactEmailSchema = z.email().refine((email) => !isPlaceholderRecipient(email));

const name = z.string().trim().min(1).max(240).regex(/^[^\r\n@]+$/);
const place = z.strictObject({ city: name, region: name.nullable() });
export const outreachIntentSchema = z.strictObject({
  recipientKind: z.enum(["venue", "promoter", "local_band", "festival", "press_radio", "fan"]),
  askKind: z.enum(["open_existing_bill", "hold_date_build_bill", "co_bill_with_local", "show_swap",
    "festival_submission", "press_feature", "radio_play", "fan_announcement", "reply_in_thread"]),
  target: place.extend({ venueName: name.nullable() }),
  home: place,
  direction: z.enum(["coming_to_target", "hosting_in_home", "not_applicable"]),
  dates: z.array(z.strictObject({ iso: z.iso.date(), flexible: z.boolean() })).max(100),
  swapOffer: z.strictObject({ city: name }).nullable(),
  namedEntityIds: z.array(name).max(100)
});
export type OutreachIntent = z.infer<typeof outreachIntentSchema>;
export type RecipientKind = OutreachIntent["recipientKind"];
export type OutreachAskKind = OutreachIntent["askKind"];
export type TravelDirection = OutreachIntent["direction"];
export type GuardrailSeverity = "block" | "warn";
export type GuardrailVerdict = GuardrailSeverity | "pass";
export type GuardrailRiskTier = 0 | 1 | 2 | 3 | 4;
export type GuardrailFix = { kind: "apply_transform"; label: string; transform: "strip_dashes" | "space_links" | "split_paragraphs" };
export type GuardrailFinding = {
  code: string; severity: GuardrailSeverity; tier: GuardrailRiskTier; title: string;
  detail: string; quote: string | null; fix: GuardrailFix | null; overridable: false;
};
export type GuardrailReport = {
  policyVersion: typeof OUTREACH_GUARDRAILS_POLICY_VERSION;
  contentHash: string; verdict: GuardrailVerdict; findings: GuardrailFinding[];
  critique: { state: "not_run"; findings: GuardrailFinding[] };
};
export type OutreachDraft = {
  channel: "email"; subject: string | null; body: string; links: string[]; to: string[];
  threadId: string | null; intent: OutreachIntent | null;
  cc?: string[]; bcc?: string[]; replyTo?: string[];
};
export type GuardrailContext = {
  contentHash: string; recipientKind: RecipientKind | null; fanConsent: boolean;
  homeCity: string | null; targetCity: string | null; venueName: string | null;
  entities: { id: string; name: string; venue: boolean; confirmed: boolean; played: boolean; recipient: boolean }[];
  typicalDraw: number | null; fees: number[]; noDashes: boolean;
  signerName: string | null; signOff: string | null;
  /** The band's own name, which pitches, deals and advance emails sign with. */
  bandName?: string | null;
  /** Networking introductions name an introducer or a venue you met at; those are not bill claims. */
  networking?: boolean;
  reply: { from: string; hadCc?: boolean; replyToMismatch?: boolean; replyTo?: string; cc?: string[]; threadId: string | null } | null;
};
export type Check = (draft: OutreachDraft, context: GuardrailContext) => GuardrailFinding[];
