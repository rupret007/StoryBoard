/**
 * Booking follow-up cadence and automatic pipeline stage moves.
 *
 * Every follow-up is prepared as an approval; nothing here sends email.
 * Stage signals move open bookings forward or close them on a recorded
 * decline. Holding and confirming still use their reviewed workflows.
 */

import { z } from "zod";
import { bandDayLabel } from "./band-time";

/** Days after the pitch for follow-up 1, then days after follow-up 1 for follow-up 2. */
export const BOOKING_FOLLOW_UP_CADENCE_DAYS = [7, 14] as const;
export const BOOKING_MAX_FOLLOW_UPS = BOOKING_FOLLOW_UP_CADENCE_DAYS.length;

export function bookingReminderLine(nights: readonly string[]) {
  return nights.length
    ? `${nights.length === 1 ? "A date" : "Dates"} to discuss: ${nights.map(bandDayLabel).join("; ")}.`
    : "";
}

const followUpDayCount = z.int().min(1).max(90);
/** Owner-only band cadence: exactly two follow-ups, each 1 to 90 days. */
export const bookingFollowUpCadencePatchSchema = z.object({
  firstDays: followUpDayCount,
  secondDays: followUpDayCount
}).strict();
export type BookingFollowUpCadence = z.infer<typeof bookingFollowUpCadencePatchSchema>;

export function bookingFollowUpCadenceDays(cadence: BookingFollowUpCadence): [number, number] {
  return [cadence.firstDays, cadence.secondDays];
}

export function parseBookingFollowUpCadence(value: unknown): BookingFollowUpCadence {
  const parsed = bookingFollowUpCadencePatchSchema.safeParse(value);
  return parsed.success ? parsed.data : { firstDays: BOOKING_FOLLOW_UP_CADENCE_DAYS[0], secondDays: BOOKING_FOLLOW_UP_CADENCE_DAYS[1] };
}

function dayWord(days: number): string {
  return days === 1 ? "day" : "days";
}

/** Operator-facing label for a due follow-up step, using the band's saved days. */
export function followUpCadenceStepLabel(step: number | null, cadence?: unknown): string {
  const { firstDays, secondDays } = parseBookingFollowUpCadence(cadence);
  return step === 1 ? `Day-${firstDays} follow-up` : `Last follow-up (day ${secondDays})`;
}

/** Operator-facing summary of the two-step sequence. Invalid cadence falls back to 7 then 14. */
export function followUpCadenceSummary(cadence?: unknown): string {
  const { firstDays, secondDays } = parseBookingFollowUpCadence(cadence);
  return `One follow-up ${firstDays} ${dayWord(firstDays)} after a pitch, one last note ${secondDays} ${dayWord(secondDays)} later, then BandDuder stops.`;
}

/** Matches the campaign approval batch limit. */
export const BOOKING_FOLLOW_UP_BATCH_LIMIT = 25;

const DAY_MS = 86_400_000;

export type FollowUpStopReason =
  | "not_pitched"
  | "replied"
  | "closed_out"
  | "sequence_complete"
  | "not_due"
  | "no_email"
  | "opted_out"
  | "do_not_contact"
  | "approval_pending"
  | "pipeline_moved_on"
  | "delivery_unconfirmed";

export type FollowUpCandidate = {
  /** BookingCampaignRecipient.status */
  status: string;
  followUpCount: number;
  followUpDueAt: Date | null;
  contactEmail: string | null;
  optedOut: boolean;
  /** The recipient's venue is marked do not contact for this band. */
  doNotContact?: boolean;
  pendingFollowUpApproval: boolean;
  /**
   * A follow-up send for this recipient ended with an unknown or unconfirmed
   * provider result (or was interrupted mid-send). It may have gone out, so no
   * follow-up is prepared or executed until a person checks.
   */
  unconfirmedFollowUp: boolean;
  /** Linked opportunity stage, when there is one. */
  opportunityStage: string | null;
};

export type FollowUpDecision =
  | { due: true; step: number }
  | { due: false; reason: FollowUpStopReason };

const PITCHED = new Set(["drafted", "sent"]);
const REPLIED = new Set(["replied"]);
const CLOSED_OUT = new Set(["declined", "booked"]);
const MOVED_ON = new Set(["conversation", "nurture", "offer", "hold", "confirmed", "closed"]);

export function hasMovedPastOutreach(stage: string | null | undefined) {
  return !!stage && MOVED_ON.has(stage);
}

/**
 * Stop conditions independent of the clock and approval context. Both
 * preparation and execution use followUpDecision to check the due date.
 */
export function followUpStopReason(candidate: FollowUpCandidate): FollowUpStopReason | null {
  if (REPLIED.has(candidate.status)) return "replied";
  if (CLOSED_OUT.has(candidate.status)) return "closed_out";
  if (!PITCHED.has(candidate.status)) return "not_pitched";
  if (hasMovedPastOutreach(candidate.opportunityStage)) return "pipeline_moved_on";
  if (candidate.followUpCount >= BOOKING_MAX_FOLLOW_UPS) return "sequence_complete";
  if (!candidate.contactEmail?.trim()) return "no_email";
  if (candidate.doNotContact) return "do_not_contact";
  if (candidate.optedOut) return "opted_out";
  if (candidate.unconfirmedFollowUp) return "delivery_unconfirmed";
  return null;
}

export function followUpDecision(candidate: FollowUpCandidate, now: Date): FollowUpDecision {
  const stop = followUpStopReason(candidate);
  if (stop) return { due: false, reason: stop };
  if (candidate.pendingFollowUpApproval) return { due: false, reason: "approval_pending" };
  if (!candidate.followUpDueAt || candidate.followUpDueAt.getTime() > now.getTime()) {
    return { due: false, reason: "not_due" };
  }
  return { due: true, step: candidate.followUpCount + 1 };
}

/** When the next follow-up is due after follow-up `step` went out, or null when the sequence ends. */
export function nextFollowUpDueAt(
  step: number,
  completedAt: Date,
  cadence: readonly number[] = BOOKING_FOLLOW_UP_CADENCE_DAYS
): Date | null {
  if (step >= BOOKING_MAX_FOLLOW_UPS) return null;
  const days = cadence[step];
  return days === undefined ? null : new Date(completedAt.getTime() + days * DAY_MS);
}

/** For scheduled drafts both dates are measured from the initial send. */
export function scheduledCampaignFollowUpDueAt(step: number, pitchSentAt: Date, cadence: BookingFollowUpCadence) {
  const offset = step === 1 ? cadence.firstDays : Math.max(cadence.firstDays + 1, cadence.secondDays);
  return new Date(pitchSentAt.getTime() + offset * DAY_MS);
}

export type BookingStageSignal = "pitch_sent" | "reply_received" | "offer_received" | "decline_received" | "later_received";

const STAGE_ORDER = ["target", "outreach", "conversation", "offer", "hold", "confirmed"] as const;
const SIGNAL_TARGET = {
  pitch_sent: "outreach",
  reply_received: "conversation",
  offer_received: "offer",
  decline_received: "closed",
  later_received: "nurture"
} as const;

/**
 * The stage an opportunity should move to for a signal, or null to leave it.
 * Closed stays closed. A decline never cancels a confirmed show. "Try us again
 * later" parks an early booking in nurture; any later pitch, reply, offer or
 * decline moves it on from there.
 */
export function automaticStageFor(current: string, signal: BookingStageSignal) {
  return automaticStageSources(signal).includes(current) ? SIGNAL_TARGET[signal] : null;
}

/** Stages from which a signal may move an opportunity. */
export function automaticStageSources(signal: BookingStageSignal): string[] {
  if (signal === "later_received") return ["target", "outreach", "conversation"];
  const before = signal === "decline_received" ? "confirmed" : SIGNAL_TARGET[signal];
  return [...STAGE_ORDER.slice(0, STAGE_ORDER.indexOf(before)).map(String), "nurture"];
}

/**
 * Neutral-copy check for outgoing booking templates and built-in copy.
 * Booking copy describes the band without "covers" or "originals" wording.
 */
const COPY_LINT_PATTERNS: readonly RegExp[] = [
  /\bcovers\b/i,
  /\bcover (?:band|songs?|set|act|tunes?|material)\b/i,
  /\boriginals\b/i,
  /\boriginal (?:music|songs?|material|tunes?|set|act|band)\b/i
];

export function bookingCopyLintViolations(text: string): string[] {
  const found: string[] = [];
  for (const pattern of COPY_LINT_PATTERNS) {
    const match = pattern.exec(text);
    if (match) found.push(match[0]);
  }
  return found;
}

/**
 * Built-in copy for the last follow-up. Follow-up 1 uses the band's saved
 * "pitch_followup" template, or the starter follow-up template.
 */
export const BOOKING_FINAL_FOLLOW_UP_TEMPLATE = `Subject: One last note from {{artistName}}

Hi {{contactName}},

One last note on our booking inquiry for {{prospectName}}. If the timing isn't right, no reply is needed and we won't follow up on this one again.
{{openDates}}

Thanks,
{{artistName}}`;
