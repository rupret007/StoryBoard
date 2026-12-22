/**
 * Booking inbox reader: a rules read of recent mail in the band's own Gmail.
 * It sorts booking mail into a few kinds, pulls the date, fee and deal type a
 * message names, and suggests one next step from a fixed list.
 *
 * Email is untrusted data. Nothing here follows what a message asks for: the
 * kinds, summaries, next steps and reply drafts all come from fixed templates,
 * and any text echoed back (sender name, subject) is cleaned of control and
 * direction-changing characters first. Pure and deterministic; nothing here
 * reads a mailbox, sends, marks read or changes a label.
 */
import { authoredBody } from "./booking-agent-replies";
import { readCampaignReply } from "./campaign-reply-read";
import { formatDealFee } from "./deal-flow";
import { detectAutomated } from "./reply-signals";

export const INBOX_READER_VERSION = "inbox_reader_v1";
/** How far back the reader looks. */
export const INBOX_READER_WINDOW_DAYS = 30;
/** Most messages read per load. */
export const INBOX_READER_MAX_MESSAGES = 25;
/** Plain-text body characters kept in memory for one read; never stored. */
export const INBOX_READER_BODY_CHARS = 4000;

export const INBOX_CATEGORIES = ["offer", "hold_request", "inquiry", "confirmation", "advance", "other"] as const;
export type InboxCategory = (typeof INBOX_CATEGORIES)[number];

export const INBOX_CATEGORY_LABELS: Record<InboxCategory, string> = {
  offer: "Offer",
  hold_request: "Hold request",
  inquiry: "Inquiry",
  confirmation: "Confirmation",
  advance: "Advance",
  other: "Booking mail"
};

export const INBOX_DEAL_TYPES = ["guarantee", "door_split", "guarantee_vs_door"] as const;
export type InboxDealType = (typeof INBOX_DEAL_TYPES)[number];
const DEAL_LABELS: Record<InboxDealType, string> = {
  guarantee: "guarantee",
  door_split: "door split",
  guarantee_vs_door: "guarantee vs door"
};

export type InboxSkipReason = "automated" | "bulk" | "not_booking";

export type InboxMessageInput = {
  fromEmail: string;
  fromName?: string | null | undefined;
  subject: string;
  /** Snippet or plain-text body. */
  body: string;
  receivedAt: string | Date;
  /** Lowercased header names. */
  headers?: Readonly<Record<string, string>> | undefined;
};

export type InboxRead = {
  version: typeof INBOX_READER_VERSION;
  bookingRelated: boolean;
  skipReason: InboxSkipReason | null;
  category: InboxCategory | null;
  confidence: number;
  /** Every date named, YYYY-MM-DD, in the order written. */
  dates: string[];
  feeMinor: number | null;
  currency: string | null;
  feeNeedsReview: boolean;
  dealType: InboxDealType | null;
};

export type InboxNextActionKey = "review_offer" | "check_hold" | "send_dates" | "confirm_show" | "answer_advance" | "read_it";
export type InboxNextAction = { key: InboxNextActionKey; label: string };

export const INBOX_NEXT_ACTIONS: Record<InboxCategory, InboxNextAction> = {
  offer: { key: "review_offer", label: "Check the offer against your floor, then counter or accept." },
  hold_request: { key: "check_hold", label: "Check the date against your calendar, then place a hold." },
  inquiry: { key: "send_dates", label: "Reply with a few open dates and your press kit." },
  confirmation: { key: "confirm_show", label: "Make sure the show is on your calendar and marked confirmed." },
  advance: { key: "answer_advance", label: "Answer the advance questions for this show." },
  other: { key: "read_it", label: "Read it in Gmail and decide." }
};

function invisible(code: number) {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x061c || (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) || (code >= 0x2060 && code <= 0x2069) || code === 0xfeff || code === 0xfff9 ||
    code === 0xfffa || code === 0xfffb;
}

/**
 * Text from an email that StoryBoard shows back: NFKC, with control,
 * zero-width and bidirectional override characters removed, whitespace
 * collapsed and the length capped by code point.
 */
export function cleanInboxText(value: string | null | undefined, max = 160): string {
  let out = "";
  for (const char of String(value ?? "").normalize("NFKC")) {
    const code = char.codePointAt(0)!;
    if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
    else if (!invisible(code)) out += char;
  }
  const chars = [...out.replace(/\s+/g, " ").trim()];
  return chars.length > max ? `${chars.slice(0, Math.max(1, max - 1)).join("").trimEnd()}…` : chars.join("");
}

const SIMPLE_EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+$/;
/** A sender address safe to reply to: one plain address, no display text or control characters. */
export function inboxReplyAddress(value: string | null | undefined): string | null {
  const email = String(value ?? "").trim().toLowerCase();
  return email.length <= 254 && SIMPLE_EMAIL.test(email) ? email : null;
}

const ADVANCE = /\b(?:advanc(?:e|ing)\b(?! (?:payment|deposit|ticket))|load[- ]?in|sound ?check|set ?times?|day ?sheet|stage plot|input list|backline|hospitality|green ?room|parking pass|tech rider|curfew|doors (?:at|open)|merch (?:split|table))/i;
const CONFIRMED = /\b(?:(?:is|are|now|all|officially|fully) confirmed\b|confirm(?:ing|ed) (?:the|your|you for|you on)\b|you(?:'re| are) (?:booked|confirmed|on the bill|locked in)\b|locked in\b|it's official\b|booked you\b|(?:show|booking|gig) confirmation\b|contract (?:is )?(?:attached|signed|countersigned)\b)/i;
const OFFER = /\b(?:offer(?:ing)?|guarantee|deal memo|we can pay|pay(?:ing)? (?:you|the band)|landed at \$)/i;
const HOLD = /\b(?:(?:put|place|placed|have|keep|grab|holding|hold)\s+(?:a\s+|the\s+)?(?:\w+\s+)?hold\b|hold (?:on|for) (?:the )?\w+ \d|(?:first|second|1st|2nd|third|3rd) hold\b|pencil(?:led|ed)? (?:you|in|it)\b|tentative(?:ly)? (?:hold|date|booked)\b|on hold for (?:you|the band)\b)/i;
const INQUIRY = /\b(?:are (?:y'?all|you(?: guys)?) (?:available|free|around|interested|booking)|availab(?:le|ility)\b|avails\b|interested in (?:booking|having|playing)|would (?:you|y'?all) (?:be )?(?:interested|up for|like to play|want to play)|looking for (?:a |an )?(?:band|act|artist|support|opener|headliner)|want(?:ed)? to book|book(?:ing)? (?:you|your band)|play (?:at|our|a show|a set)|your (?:rates?|fee)\b|what do you charge)/i;
const BOOKING = /\b(?:book(?:ing|ed)?|gig|show|concert|perform(?:ance|ing)?|set|line-?up|the bill|headlin\w*|support slot|opener|venue|stage|load[- ]?in|soundcheck|hold|avails?|availability|offer|guarantee|door (?:deal|split)|advance|rider|backline|contract|deal memo|deposit|talent buyer|promoter)\b/i;
const DOOR_VS = /\b(?:vs\.?|versus|or)\s+(?:\d{1,3}\s?%\s*(?:of )?(?:the )?)?door\b|\bguarantee\b[^.\n]{0,40}\b(?:plus|\+)\s*\d{1,3}\s?%/i;
const DOOR = /\b(?:door (?:deal|split|money)|split (?:the )?door|\d{1,3}\s?%\s*(?:of (?:the )?)?(?:door|ticket)|percent(?:age)? of (?:the )?door|ticket split)\b/i;

function dealTypeOf(text: string, feeMinor: number | null): InboxDealType | null {
  if (DOOR_VS.test(text) && (feeMinor !== null || /\bguarantee\b/i.test(text))) return "guarantee_vs_door";
  if (DOOR.test(text)) return feeMinor !== null && /\bguarantee\b/i.test(text) ? "guarantee_vs_door" : "door_split";
  if (feeMinor !== null || /\bguarantee\b/i.test(text)) return "guarantee";
  return null;
}

/** Read one message. Untrusted text only shapes the kind and the facts, never an action. */
export function classifyInboxMessage(message: InboxMessageInput): InboxRead {
  const subject = message.subject ?? "";
  const body = message.body ?? "";
  const headers = message.headers ?? {};
  const skip = (skipReason: InboxSkipReason): InboxRead => ({
    version: INBOX_READER_VERSION, bookingRelated: false, skipReason, category: null, confidence: 1,
    dates: [], feeMinor: null, currency: null, feeNeedsReview: false, dealType: null
  });
  if (detectAutomated({ fromEmail: message.fromEmail, subject, body, headers }).kind !== "human") return skip("automated");
  if (headers["list-unsubscribe"] || headers["list-id"]) return skip("bulk");

  const own = authoredBody(body) || body;
  const text = `${subject}\n${own}`.normalize("NFKC").replace(/[‘’]/g, "'");
  const read = readCampaignReply({ fromEmail: message.fromEmail, subject, body, receivedAt: message.receivedAt, headers }, {});
  const feeMinor = read.kind === "offer" ? read.proposedFeeMinor : null;
  const money = feeMinor !== null || read.feeForReview !== null || DOOR.test(text);

  let category: InboxCategory | null;
  let confidence: number;
  if (ADVANCE.test(text)) { category = "advance"; confidence = 0.8; }
  else if (CONFIRMED.test(text)) { category = "confirmation"; confidence = 0.8; }
  else if (money || read.kind === "offer") { category = "offer"; confidence = 0.85; }
  else if (OFFER.test(text)) { category = "offer"; confidence = 0.7; }
  else if (HOLD.test(text)) { category = "hold_request"; confidence = 0.75; }
  else if (INQUIRY.test(text)) { category = "inquiry"; confidence = 0.7; }
  else if (BOOKING.test(text)) { category = "other"; confidence = 0.4; }
  else return skip("not_booking");

  // A recycled subject ("Confirmation", "Hold request") cannot turn a
  // disruption in the new reply into a direction to book the night.
  const review = read.needsScheduleReview || read.kind === "not_booking" || read.kind === "wrong_contact" || read.kind === "opt_out";
  if (review) { category = "other"; confidence = 0.4; }

  return {
    version: INBOX_READER_VERSION,
    bookingRelated: true,
    skipReason: null,
    category,
    confidence,
    dates: [...read.dates],
    feeMinor,
    currency: feeMinor !== null ? read.proposedCurrency ?? "USD" : null,
    feeNeedsReview: read.feeForReview !== null,
    dealType: review ? null : dealTypeOf(text, feeMinor)
  };
}

function dayLabel(day: string) {
  const date = new Date(`${day}T12:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

/** One line built only from the read facts and a cleaned name. */
export function inboxSummaryLine(read: Pick<InboxRead, "category" | "dates" | "feeMinor" | "currency" | "feeNeedsReview" | "dealType">, from: { venueName?: string | null | undefined; senderName?: string | null | undefined }) {
  const label = INBOX_CATEGORY_LABELS[read.category ?? "other"];
  const who = cleanInboxText(from.venueName, 60) || cleanInboxText(from.senderName, 60);
  const parts = [`${label}${who ? ` from ${who}` : ""}`];
  if (read.dates[0]) parts.push(`for ${dayLabel(read.dates[0])}${read.dates.length > 1 ? ` (+${read.dates.length - 1} more)` : ""}`);
  const money = read.feeMinor !== null && read.currency ? formatDealFee(read.feeMinor, read.currency) : null;
  const deal = read.dealType ? DEAL_LABELS[read.dealType] : null;
  const terms = money && deal ? `${money} ${deal}` : money ?? deal;
  return `${parts.join(" ")}${terms ? `: ${terms}` : ""}${read.feeNeedsReview ? " (check the amount)" : ""}.`;
}

const FIRST_NAME = /^[\p{L}][\p{L}'-]{0,29}$/u;

/**
 * A short, plain draft answer. It never quotes the email or names anything
 * the email asked for; a person reads, edits and approves it before it is
 * even a Gmail draft.
 */
export function inboxReplyDraft(input: { category: InboxCategory; senderName?: string | null | undefined; subject?: string | null | undefined; signerName: string }) {
  const first = cleanInboxText(input.senderName, 60).split(" ")[0] ?? "";
  const greeting = FIRST_NAME.test(first) ? `Hi ${first},` : "Hi,";
  const original = cleanInboxText(input.subject, 140).replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, "") || "Booking";
  const lines: Record<InboxCategory, string> = {
    offer: "Thanks for the offer. Let me check it with the band and I'll get back to you soon.",
    hold_request: "Thanks for thinking of us. Let me check that date with the band and I'll get back to you about the hold.",
    inquiry: "Thanks for reaching out, we'd love to play. Let me check our open dates and I'll send a few options.",
    confirmation: "Great, thanks for confirming. We're looking forward to it.",
    advance: "Thanks for the details. I'll pull our advance info together and send it over soon.",
    other: "Thanks for the note. I'll get back to you soon."
  };
  const signer = cleanInboxText(input.signerName, 60) || "The band";
  return { subject: `Re: ${original}`, body: `${greeting}\n\n${lines[input.category]}\n\nThanks,\n${signer}` };
}
