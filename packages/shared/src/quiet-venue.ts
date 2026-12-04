/**
 * Quiet venues: a venue that wrote back, got our answer, and then went quiet.
 * Pure helpers. A nudge is only ever a pending Gmail-draft approval in the
 * band's reply voice, signed by the member set to sign replies.
 */
import { z } from "zod";
import type { ReplyVoiceSignOff, ReplyVoiceTone } from "./reply-voice";

/** Days after our last message before a venue counts as quiet, by stage. */
export const QUIET_AFTER_DAYS = { conversation: 7, offer: 4 } as const;
export type QuietStage = keyof typeof QUIET_AFTER_DAYS;
/** Nudges per booking. After that the band decides by hand. */
export const QUIET_MAX_NUDGES = 2;
export const QUIET_NUDGE_PREFIX = "quiet-nudge:";

const DAY_MS = 86_400_000;

export function quietNudgeSourceKey(opportunityId: string, step: number) {
  return `${QUIET_NUDGE_PREFIX}${opportunityId}:${step}`;
}

export function parseQuietNudgeSourceKey(value: string | null | undefined): { opportunityId: string; step: number } | null {
  if (!value?.startsWith(QUIET_NUDGE_PREFIX)) return null;
  const match = /^quiet-nudge:([^:]+):(\d+)$/.exec(value);
  return match ? { opportunityId: match[1]!, step: Number(match[2]) } : null;
}

export type QuietCandidate = {
  stage: string;
  /** When the venue last wrote. */
  lastVenueAt: Date | null;
  /** When our last answer or nudge to them was run (executed approval). */
  lastOurAt: Date | null;
  nudgesSent: number;
  openNudge: boolean;
  doNotContact: boolean;
  hasEmail: boolean;
};

export type QuietDecision =
  | { state: "quiet"; daysQuiet: number; step: number }
  | { state: "not_quiet"; reason: "stage" | "never_wrote" | "we_owe_them" | "too_soon" | "nudge_waiting" | "max_nudges" | "do_not_contact" | "no_email" };

export function quietDecision(candidate: QuietCandidate, now: Date): QuietDecision {
  if (!(candidate.stage in QUIET_AFTER_DAYS)) return { state: "not_quiet", reason: "stage" };
  if (candidate.doNotContact) return { state: "not_quiet", reason: "do_not_contact" };
  if (!candidate.lastVenueAt) return { state: "not_quiet", reason: "never_wrote" };
  // Their message is newer than ours: the next move is the band's, not a nudge.
  if (!candidate.lastOurAt || candidate.lastOurAt <= candidate.lastVenueAt) return { state: "not_quiet", reason: "we_owe_them" };
  if (candidate.openNudge) return { state: "not_quiet", reason: "nudge_waiting" };
  if (candidate.nudgesSent >= QUIET_MAX_NUDGES) return { state: "not_quiet", reason: "max_nudges" };
  const days = Math.floor((now.getTime() - candidate.lastOurAt.getTime()) / DAY_MS);
  if (days < QUIET_AFTER_DAYS[candidate.stage as QuietStage]) return { state: "not_quiet", reason: "too_soon" };
  if (!candidate.hasEmail) return { state: "not_quiet", reason: "no_email" };
  return { state: "quiet", daysQuiet: days, step: candidate.nudgesSent + 1 };
}

export const quietNudgePrepareSchema = z.object({
  subject: z.string().trim().min(1).max(200).optional(),
  body: z.string().trim().min(1).max(20000).optional()
}).strict().refine((value) => Boolean(value.subject) === Boolean(value.body), { message: "Send both a subject and a body, or neither" });
export type QuietNudgePrepareInput = z.infer<typeof quietNudgePrepareSchema>;

export type QuietNudgeContext = {
  seed: string;
  stage: QuietStage;
  step: number;
  contactName?: string | null;
  venueName?: string | null;
  subject?: string | null;
  signerName: string;
  signOff: ReplyVoiceSignOff;
  tone: ReplyVoiceTone;
};

function hash(text: string) {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}
const pick = <T,>(options: readonly T[], seed: string, salt: string): T => options[hash(`${seed}:${salt}`) % options.length]!;

const SIGN_OFFS = ["Thanks", "Thanks!", "Cheers", "Talk soon", "Appreciate it"] as const;

/** {venue} is filled in; an option without it is used when the venue is unknown. */
const NUDGE_LINES: Record<QuietStage, Record<ReplyVoiceTone, string[][]>> = {
  conversation: {
    casual: [
      ["Just bumping this up in case it got buried. Still up for having us at {venue}? Happy to work around your calendar.", "Wanted to circle back on this. Any nights open coming up? We're pretty flexible."],
      ["Last nudge from me on this one. If the timing's not right, no worries at all, just let me know and I'll check back later in the year."]
    ],
    plain: [
      ["Following up on my last note. Are you still looking to book us at {venue}? We can work around your calendar.", "Checking back on this. Do you have any open nights coming up? We're flexible."],
      ["One last check on this. If now isn't a good time, just let me know and I'll follow up later in the year."]
    ]
  },
  offer: {
    casual: [
      ["Just checking in on the offer for {venue}. Anything else you need from us to lock it in?", "Circling back on this. Are we good to go on the date and terms we talked about?"],
      ["Last check on this one. If plans changed, totally fine, just give me a heads up so we can free up the date."]
    ],
    plain: [
      ["Following up on the offer for {venue}. Is there anything else you need from us to confirm?", "Checking back on the date and terms we discussed. Are we good to confirm?"],
      ["One last check on this. If plans changed, let me know so we can release the date."]
    ]
  }
};

function firstName(name: string | null | undefined) {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  return /^[A-Z][a-z'-]{1,20}$/.test(first) ? first : "";
}

/** A short follow-up the way the signing member would write it. */
export function quietNudgeDraft(context: QuietNudgeContext): { subject: string; body: string } {
  const venue = (context.venueName ?? "").trim();
  const steps = NUDGE_LINES[context.stage][context.tone];
  const pool = steps[Math.min(Math.max(context.step, 1), steps.length) - 1]!;
  let line = pick(pool, context.seed, `line:${context.step}`);
  if (!venue && line.includes("{venue}")) line = pool.find((option) => !option.includes("{venue}")) ?? line.replace(/ (?:at|for) \{venue\}/, "");
  line = line.replaceAll("{venue}", venue);
  const name = firstName(context.contactName);
  const greeting = name
    ? pick(context.tone === "casual" ? [`Hey ${name},`, `Hi ${name},`] : [`Hi ${name},`, `${name},`], context.seed, `greet:${context.step}`)
    : pick(context.tone === "casual" ? ["Hey there,", "Hi,"] : ["Hi,", "Hello,"], context.seed, `greet:${context.step}`);
  const signOff = context.signOff === "vary" ? pick(SIGN_OFFS, context.seed, `signoff:${context.step}`) : context.signOff;
  const original = context.subject?.trim().replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, "") || (venue ? `Show at ${venue}` : "Booking");
  return { subject: `Re: ${original}`, body: `${greeting}\n\n${line}\n\n${signOff},\n${context.signerName.trim()}` };
}
