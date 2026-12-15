import { z } from "zod";
import { instantToDateTimeLocal, isValidIanaTimeZone } from "./zoned-date-time";

export const bookingAutonomyLevels = ["draft_only", "approve_each", "auto_within_limits"] as const;
const nonnegativeInt = z.int32().nonnegative();
const date = z.iso.date();
const blackoutDate = z.string().refine((value) => {
  const [start, end = start, ...extra] = value.split("..");
  return !extra.length && date.safeParse(start).success && date.safeParse(end).success && start! <= end!;
}, "Use YYYY-MM-DD or YYYY-MM-DD..YYYY-MM-DD.");

const editableSettings = z.strictObject({
  enabled: z.boolean(),
  autonomyLevel: z.enum(bookingAutonomyLevels),
  dailySendCap: nonnegativeInt.max(50),
  minFeeMinor: nonnegativeInt.nullable(),
  maxDistanceKm: nonnegativeInt.nullable(),
  blackoutDates: z.array(blackoutDate),
  maxFollowUps: nonnegativeInt,
  followUpDays: z.array(z.int32().positive()),
  quietHoursStart: nonnegativeInt.max(23),
  quietHoursEnd: nonnegativeInt.min(1).max(24),
  timeZone: z.string().trim().max(100).refine(isValidIanaTimeZone, "Use a valid IANA time zone.")
});
export const bookingAgentSettingsPatch = editableSettings.partial();
export type BookingAgentSettingsPatch = z.infer<typeof bookingAgentSettingsPatch>;
export const bookingAgentSettingsSchema = editableSettings.extend({
  killSwitchEngaged: z.boolean()
}).strip().refine((s) => s.quietHoursStart < s.quietHoursEnd, "Sending window start must be before end.")
  .refine((s) => s.followUpDays.length >= s.maxFollowUps, "Provide spacing for every permitted follow-up.");

export type BookingAgentSettings = z.infer<typeof bookingAgentSettingsSchema>;
export const defaultBookingAgentSettings: BookingAgentSettings = {
  enabled: false, killSwitchEngaged: true, autonomyLevel: "draft_only", dailySendCap: 10,
  minFeeMinor: null, maxDistanceKm: null, blackoutDates: [], maxFollowUps: 2,
  followUpDays: [7, 14], quietHoursStart: 9, quietHoursEnd: 17, timeZone: "America/Chicago"
};

const domain = z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
const normalizedValue = z.string().trim().toLowerCase();
const emailAddress = z.email().max(254).refine((email) => domain.safeParse(email.split("@")[1]).success);
const normalizedEmail = normalizedValue.pipe(emailAddress);
const reason = z.string().trim().min(1).max(500).optional();
export const bookingOptOutSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("email"), value: normalizedEmail, reason }),
  z.strictObject({ kind: z.literal("domain"), value: normalizedValue.pipe(domain), reason })
]);
export type BookingOptOut = Pick<z.infer<typeof bookingOptOutSchema>, "kind" | "value">;

/** Trim, lowercase, and drop trailing dots so "Booker@Example.com." is the same address. Interior dots stay. */
export function normalizeBookingAddress(value: string) {
  return value.trim().toLowerCase().replace(/\.+$/g, "");
}

const normalize = normalizeBookingAddress;

/**
 * One mailbox: lowercase, drop a +alias, and ignore dots on gmail.com / googlemail.com.
 * Other hosts keep interior dots, so booker.name@example.com stays distinct.
 */
export function normalizeMailbox(email: string) {
  const address = normalize(email);
  const at = address.lastIndexOf("@");
  if (at < 1) return address;
  let local = address.slice(0, at);
  const plus = local.indexOf("+");
  if (plus !== -1) local = local.slice(0, plus);
  let host = address.slice(at + 1);
  if (host === "googlemail.com") host = "gmail.com";
  if (host === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${host}`;
}

/** Local-part before + and host, so plus-aliases of the same mailbox match. */
function mailboxIdentity(email: string) {
  return normalizeMailbox(email);
}

export function isBookingOptedOut(email: string, entries: readonly BookingOptOut[]): boolean {
  const address = normalize(email);
  const host = address.split("@")[1];
  const mailbox = mailboxIdentity(address);
  return entries.some(({ kind, value }) => {
    const key = normalize(value);
    return kind === "email"
      ? address === key || mailbox === mailboxIdentity(key)
      : host === key || Boolean(host?.endsWith(`.${key}`));
  });
}

type PitchIdentity = { venueId: string; email: string };
export function isDuplicateFirstPitch(target: PitchIdentity, history: readonly PitchIdentity[]): boolean {
  return history.some(({ venueId, email }) => venueId === target.venueId || mailboxIdentity(email) === mailboxIdentity(target.email));
}

/** Past this, the note is a person review. The money pattern is expensive on very long text. */
export const ESCALATION_TEXT_LIMIT = 8_000;
const PAYING_THE_SOUND = /\bpaying\s+(?:the\s+|our\s+|a\s+)?sound\s+(?:guy|person|engineer|tech)\b/gi;

export function requiresHumanEscalation(text: string): boolean {
  if (text.length > ESCALATION_TEXT_LIMIT) return true;
  const normalized = text.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(PAYING_THE_SOUND, " ");
  const money = /\p{Sc}|%|\b\d+(?:[.,]\d+)?\s?k\b|\b(?:fees?|deposits?|pay\w*|compensat\w*|remunerat\w*|honorari\w*|guarant\w*|money|cash|dollars?|bucks|grand|euros?|pounds?|USD|CAD|AUD|GBP|EUR|rates?|prices?|pric\w*|cost\w*|budget\w*|settle\w*|splits?|percent\w*|net|gross|revenue|commissions?|expenses?|reimburs\w*|buyouts?|invoic\w*|royalt\w*|retain(?:er|ers)|back[- ]?end|door (?:deal|cut|take|percentage)|merch cut|per head|all[- ]in|balance due|refund\w*)\b/iu;
  const contract = /\b(?:contracts?\w*|riders?|insur\w*|exclusiv\w*|non[- ]?compete|legal\w*|terms?|conditions?|agreements?|amendments?|stipulat\w*|sign\w*|w[- ]?9|tax\w*|indemn\w*|liabilit\w*|waiv\w*|hold[- ]harmless|force majeure|jurisdiction|arbitrat\w*|licen[cs]\w*|rights?(?!\s+now\b)|penalt\w*|cancel\w*|bond|COI|deductible|binding|obligat\w*|clause\w*|breach)\b/iu;
  return money.test(normalized) || contract.test(normalized);
}

export type OutboundDecision = { action: "block" | "draft" | "request_approval" | "send"; reasons: string[] };
export type OutboundDecisionInput = {
  settings: BookingAgentSettings;
  target: PitchIdentity;
  optOuts: readonly BookingOptOut[];
  text: string;
  now: Date;
  sentToday: number;
  proposal?: { date?: string; feeMinor?: number; distanceKm?: number };
} & (
  | { kind: "first_pitch"; pitchHistory: readonly PitchIdentity[] }
  | { kind: "follow_up"; followUpsSent: number; lastSentAt: Date }
  | { kind: "reply" }
);

export function evaluateOutboundDecision(input: OutboundDecisionInput): OutboundDecision {
  const { settings, target, optOuts, text, now, sentToday, proposal } = input;
  const stop = (reason: string): OutboundDecision => ({ action: "block", reasons: [reason] });
  if (settings?.killSwitchEngaged) return stop("kill_switch");
  if (settings?.enabled === false) return stop("disabled");
  const parsed = bookingAgentSettingsSchema.safeParse(settings);
  if (!parsed.success) return stop("invalid_settings");
  const s = parsed.data;
  if (typeof target?.venueId !== "string" || !target.venueId.trim() || !normalizedEmail.safeParse(target.email).success ||
      typeof text !== "string" || !text.trim() ||
      !Array.isArray(optOuts) || !["first_pitch", "follow_up", "reply"].includes(input.kind)) {
    return stop("invalid_message_context");
  }
  if (isBookingOptedOut(target.email, optOuts)) return stop("opt_out");
  if (input.kind === "first_pitch") {
    if (!Array.isArray(input.pitchHistory)) return stop("missing_pitch_history");
    if (isDuplicateFirstPitch(target, input.pitchHistory)) return stop("duplicate_first_pitch");
  }
  if (requiresHumanEscalation(text)) {
    return { action: s.autonomyLevel === "draft_only" ? "block" : "request_approval", reasons: ["human_escalation_required"] };
  }
  if (s.autonomyLevel === "draft_only") return { action: "draft", reasons: ["draft_only"] };
  if (s.autonomyLevel === "approve_each") return { action: "request_approval", reasons: ["approve_each"] };

  const reasons: string[] = [];
  const local = now instanceof Date && instantToDateTimeLocal(now, s.timeZone);
  const hour = local && local.ok ? Number(local.value.slice(11, 13)) : NaN;
  if (!Number.isInteger(hour) || hour < s.quietHoursStart || hour >= s.quietHoursEnd) reasons.push("quiet_hours");
  if (!Number.isSafeInteger(sentToday) || sentToday < 0 || sentToday >= s.dailySendCap) reasons.push("daily_cap");

  const { date: proposedDate, feeMinor, distanceKm } = proposal ?? {};
  if (proposedDate !== undefined && (!date.safeParse(proposedDate).success ||
      s.blackoutDates.some((value) => {
        const [start, end = start] = value.split("..");
        return proposedDate >= start! && proposedDate <= end!;
      }))) reasons.push("blackout_date");
  if (feeMinor !== undefined && (!nonnegativeInt.safeParse(feeMinor).success ||
      feeMinor < (s.minFeeMinor ?? 0))) reasons.push("minimum_fee");
  if (distanceKm !== undefined && (!Number.isFinite(distanceKm) || distanceKm < 0 ||
      distanceKm > (s.maxDistanceKm ?? Infinity))) reasons.push("maximum_distance");

  if (input.kind === "follow_up") {
    const { followUpsSent, lastSentAt } = input;
    const spacing = s.followUpDays[followUpsSent];
    if (!Number.isSafeInteger(followUpsSent) || followUpsSent < 0 || followUpsSent >= s.maxFollowUps || spacing === undefined) {
      reasons.push("follow_up_cap");
    } else if (!(now instanceof Date) || !(lastSentAt instanceof Date) || !(now.getTime() - lastSentAt.getTime() >= spacing * 86_400_000)) {
      reasons.push("follow_up_spacing");
    }
  }
  return { action: reasons.length ? "request_approval" : "send", reasons };
}
