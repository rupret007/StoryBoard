import { z } from "zod";
import { classifyBookingAgentReply, ownWords, readTakeOff } from "./booking-agent-replies";
import { campaignReplyDates, readCampaignReply } from "./campaign-reply-read";
import { readRepitchLater, type RepitchLater } from "./repitch-later";
import { asksForLinks, hearsFromYouLater } from "./reply-read-core";

/**
 * Replies that came outside Gmail (a call, a text, an Instagram message, a
 * personal email) logged by a band member so triage, offers and holds work.
 * Reading is deterministic: plain patterns, no AI. The person confirms or
 * corrects what was read before saving. Nothing here sends anything.
 */
export const LOGGED_REPLY_CHANNELS = ["phone", "text", "instagram", "facebook", "email", "in_person", "other"] as const;
export type LoggedReplyChannel = (typeof LOGGED_REPLY_CHANNELS)[number];
export const LOGGED_REPLY_CHANNEL_LABELS: Record<LoggedReplyChannel, string> = {
  phone: "Phone call", text: "Text", instagram: "Instagram", facebook: "Facebook", email: "Their own email", in_person: "In person", other: "Other"
};
export const LOGGED_REPLY_INTENTS = ["interested", "offer", "needs_info", "decline", "out_of_office", "unknown"] as const;
export type LoggedReplyIntent = (typeof LOGGED_REPLY_INTENTS)[number];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => isRealDay(value), "Use a real date");

export const loggedReplyPreviewSchema = z.object({
  text: z.string().trim().min(1).max(2000),
  receivedOn: day.optional()
}).strict();

export const loggedReplySchema = z.object({
  recipientId: z.string().min(1).max(64),
  channel: z.enum(LOGGED_REPLY_CHANNELS),
  text: z.string().trim().min(1).max(2000),
  receivedOn: day.optional(),
  /** What the person confirmed. Omitted fields fall back to what was read from the text. */
  intent: z.enum(LOGGED_REPLY_INTENTS).optional(),
  proposedDate: day.nullable().optional(),
  proposedFee: z.number().int().min(0).max(1_000_000).nullable().optional()
}).strict();
export type LoggedReplyInput = z.infer<typeof loggedReplySchema>;

export type LoggedReplyReading = {
  intent: LoggedReplyIntent;
  proposedDate: string | null;
  proposedFeeMinor: number | null;
  questions: string[];
  /** "Try us again in the spring": a pass for now with a re-pitch day. */
  repitch: RepitchLater | null;
  /** True when the same opt-out classifier a Gmail reply uses matched. The address is blocked; try-again does not nurture. */
  optOut: boolean;
  reviewAction?: string;
};

function isRealDay(value: string) {
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function addDays(today: string, days: number) {
  return new Date(Date.parse(`${today}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const pad = (value: number) => String(value).padStart(2, "0");

function monthDay(today: string, month: number, date: number, year?: number) {
  const thisYear = Number(today.slice(0, 4));
  const candidate = (y: number) => `${y}-${pad(month)}-${pad(date)}`;
  if (year !== undefined) return isRealDay(candidate(year)) ? candidate(year) : null;
  const first = candidate(thisYear);
  if (isRealDay(first) && first >= today) return first;
  // A past day this year means next year only when that is a booking-sized distance away ("Nov 2 was great" is not a date offer).
  const next = candidate(thisYear + 1);
  return isRealDay(next) && next <= addDays(today, 270) ? next : null;
}

/** The first date the venue mentions, as a plain day from `today` on. */
export function readLoggedReplyDate(text: string, today: string): string | null {
  const lower = text.toLowerCase();
  const found: { index: number; value: string | null }[] = [];
  const named = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?/g;
  for (const match of lower.matchAll(named)) {
    found.push({ index: match.index, value: monthDay(today, MONTHS.indexOf(match[1]!.slice(0, 3)) + 1, Number(match[2]), match[3] ? Number(match[3]) : undefined) });
  }
  const numeric = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/g;
  for (const match of lower.matchAll(numeric)) {
    const year = match[3] ? Number(match[3].length === 2 ? `20${match[3]}` : match[3]) : undefined;
    found.push({ index: match.index, value: monthDay(today, Number(match[1]), Number(match[2]), year) });
  }
  const calendarDates = [...found];
  const relative = /\b(tonight|today|tomorrow)\b/g;
  for (const match of lower.matchAll(relative)) found.push({ index: match.index, value: match[1] === "tomorrow" ? addDays(today, 1) : today });
  const weekday = /\b(next\s+|this\s+)?(sunday|sun|monday|mon|tuesday|tues?|wednesday|wed|thursday|thurs?|thu|friday|fri|saturday|sat)\b/g;
  const todayIndex = new Date(`${today}T12:00:00Z`).getUTCDay();
  for (const match of lower.matchAll(weekday)) {
    const name = match[2]!;
    const target = WEEKDAYS.indexOf(name.slice(0, 3));
    const end = match.index + match[0].length;
    const separator = name.endsWith("day") ? /^[ \t]*,?[ \t]*$/ : /^\.?[ \t]*,?[ \t]*$/;
    const calendarDate = calendarDates.find(({ index }) => index >= end && separator.test(lower.slice(end, index)));
    // An adjacent month/day and weekday describe the same night.
    if (calendarDate) {
      if (calendarDate.value && new Date(`${calendarDate.value}T12:00:00Z`).getUTCDay() !== target) calendarDate.value = null;
      continue;
    }
    if (name === "sat" || name === "sun") continue;
    let ahead = (target - todayIndex + 7) % 7;
    if (match[1]?.trim() === "next" && ahead === 0) ahead = 7;
    found.push({ index: match.index, value: addDays(today, ahead) });
  }
  // Nights the Gmail reader names but does not offer (on hold for another band,
  // taken, can't do, only a maybe, ...) are not offers here either. A logged
  // "June 8 is already on hold for another band" must not prefill June 8.
  const receivedAt = `${today}T12:00:00.000Z`;
  const reply = readCampaignReply({ fromEmail: "", subject: "", body: text, receivedAt });
  if (reply.needsScheduleReview || ["opt_out", "out_of_office", "auto_reply", "bounce"].includes(reply.kind)) return null;
  const offered = new Set(reply.offeredDates);
  // In a call note, "Nov 2 was great, want Dec 18?" asks for the second
  // date only. Never turn the earlier show into the proposed night.
  if (reply.kind === "question") {
    const invite = /(?:^|[,.!]\s+)want\s+((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)\s*\?\s*$/i.exec(text);
    const day = invite?.[1] && campaignReplyDates(invite[1], receivedAt)[0];
    if (day && !reply.unavailableDates.includes(day)) offered.add(day);
  }
  const notOffered = new Set(campaignReplyDates(text, receivedAt).filter((day) => !offered.has(day)));
  const first = found.filter((item) => item.value && item.value >= today && !notOffered.has(item.value)).sort((a, b) => a.index - b.index)[0];
  return first?.value ?? null;
}

/** A dollar amount the venue names, in cents. Splits and percentages are left for the person. */
export function readLoggedReplyFee(text: string): number | null {
  const dollars = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k)?\b/i.exec(text);
  if (dollars) {
    const whole = Number(dollars[1]!.replace(/,/g, ""));
    const cents = dollars[2] ? Number(dollars[2].padEnd(2, "0")) : 0;
    return dollars[3] ? Math.round((whole + cents / 100) * 1000) * 100 : whole * 100 + cents;
  }
  const words = /\b(\d{2,5})\s?(bucks|dollars)\b/i.exec(text);
  return words ? Number(words[1]) * 100 : null;
}

const OUT_OF_OFFICE = /\b(out of (the )?office|on vacation|away until|auto-?reply)\b/i;
const DECLINE = /\b(not a (good )?fit|pass(ing)? on|no thanks|not interested|(we'?re|we are) (all |fully )?booked|fully booked|not booking|can'?t (do|make) it|won'?t work|no openings?|nothing open|not right now|don'?t book (bands|live music|shows))\b/i;
const OFFER = /\b(guarantee|door deal|door split|offer|pay (you|the band)|we can pay|of the door|bar tab|flat fee)\b/i;
const INTERESTED = /\b(interested|sounds good|works for (us|me)|we'?d love|love to have|let'?s do|could use you|have an opening|open (night|date)|hold (the|that)|pencil (you|it) in|you'?re in|book you)\b/i;
const NEEDS_INFO = /\b(send (us|me|over)|what('?s| is) your|do you have|links?|epk|draw|how many|music|videos?)\b/i;

/** Read one logged reply: intent, the first date, a fee, and any questions. */
export function readLoggedReply(text: string, today: string): LoggedReplyReading {
  const own = ownWords(text);
  const proposedDate = own ? readLoggedReplyDate(own, today) : null;
  const proposedFeeMinor = readLoggedReplyFee(own);
  const questions = (text.match(/[^.!?\n]*\?/g) ?? []).map((line) => line.trim()).filter(Boolean).slice(0, 5);
  const takeOff = readTakeOff(text);
  const classified = classifyBookingAgentReply("", text, today, { checkAutomated: false });
  // The shared read is the decision. A classifier opt-out cannot override a
  // reversal, a limiter, or an exception. It can still catch a note the reader
  // did not treat as a removal at all.
  if (takeOff === "opt_out" || (takeOff === "none" && classified.kind === "opt_out")) {
    return { intent: "decline", proposedDate: null, proposedFeeMinor: null, questions, repitch: null, optOut: true };
  }
  const campaign = readCampaignReply({ fromEmail: "", subject: "", body: text, receivedAt: today + "T12:00:00Z" });
  if (campaign.needsScheduleReview || campaign.reviewBeforeClosing) {
    return { intent: campaign.needsScheduleReview ? "unknown" : "decline", proposedDate: null,
      proposedFeeMinor: null, questions, repitch: null, optOut: false, reviewAction: campaign.recommendedNextAction };
  }
  if (campaign.kind === "out_of_office" || campaign.kind === "auto_reply") {
    return { intent: "out_of_office", proposedDate: null,
      proposedFeeMinor: null, questions, repitch: null, optOut: false };
  }
  if (campaign.kind === "wrong_contact" || campaign.kind === "bounce") {
    return { intent: "unknown", proposedDate: null, proposedFeeMinor: null, questions, repitch: null, optOut: false };
  }
  if (campaign.kind === "not_booking" && proposedFeeMinor !== null) {
    return { intent: "decline", proposedDate: null, proposedFeeMinor: null, questions, repitch: campaign.repitch, optOut: false };
  }
  // A removal that is not a clean opt-out or a one-night move is for a person.
  // It is not a question, and it is not interest.
  if (takeOff === "ambiguous") {
    return { intent: "unknown", proposedDate, proposedFeeMinor, questions, repitch: null, optOut: false };
  }
  // Same later-note the Gmail reader uses. "We'd love to…" must not win.
  if (hearsFromYouLater(text) && !proposedDate && proposedFeeMinor === null) {
    const repitch = readRepitchLater(text, today);
    return { intent: "decline", proposedDate, proposedFeeMinor, questions, repitch, optOut: false };
  }
  if (asksForLinks(text) && proposedFeeMinor === null && takeOff !== "schedule") {
    return { intent: "needs_info", proposedDate, proposedFeeMinor, questions, repitch: null, optOut: false };
  }
  let intent: LoggedReplyIntent = "unknown";
  // Interest has to be in the sender's own words. A header, a quote, or an
  // empty strip cannot make the reply interested.
  const senderInterested = Boolean(own && (proposedDate || INTERESTED.test(own)));
  if (OUT_OF_OFFICE.test(text)) intent = "out_of_office";
  else if ((campaign.kind === "not_booking" || DECLINE.test(text)) && !proposedDate) intent = "decline";
  else if (proposedFeeMinor !== null || OFFER.test(text)) intent = "offer";
  else if (senderInterested) intent = "interested";
  else if (questions.length || NEEDS_INFO.test(text)) intent = "needs_info";
  // A removal is not interest and not a close. One night is a schedule change.
  // Anything else stays with a person. Neither is a nurture.
  if (takeOff === "schedule" && (intent === "interested" || intent === "offer" || intent === "decline" || intent === "needs_info")) intent = "unknown";
  const softPass = intent === "decline" || ((intent === "unknown" || intent === "needs_info") && !proposedDate && proposedFeeMinor === null);
  const repitch = softPass ? readRepitchLater(text, today) : null;
  if (repitch) intent = "decline";
  return { intent, proposedDate, proposedFeeMinor, questions, repitch, optOut: false };
}

/** Logged replies have no Gmail thread of their own unless the pitch went out by Gmail. */
export const LOGGED_REPLY_THREAD_PREFIX = "logged:";
export function isLoggedReplyThread(threadId: string | null | undefined) {
  return Boolean(threadId?.startsWith(LOGGED_REPLY_THREAD_PREFIX));
}
