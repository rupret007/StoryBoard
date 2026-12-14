import { z } from "zod";
import { requiresHumanEscalation } from "./booking-agent-policy";
import { asksForLinks } from "./reply-read-core";

export type BookingAgentReplyKind = "yes" | "no" | "counter_offer" | "needs_info" | "offered_date" | "opt_out" | "out_of_office" | "unknown";

const replyPrefix = /^(?:(?:re|fw|fwd)\s*:\s*)+/i;
/**
 * One removal decision for every reader. A span is take/remove/drop/get
 * us/me/our <thing> off a list, unsubscribe, stop emailing, or the same
 * family. A span is negated only when don't, do not, dont, never, won't,
 * wont, please don't, or no need to sits immediately on its verb (an
 * optional ever, really, actually, or please may come between), or when
 * "not" sits immediately before "take us off" or "take me off". "Don't
 * hesitate", "I don't care", "not sure", "not too much trouble", "never
 * mind", and "if not" do not negate. Permanence anywhere in the message,
 * with a live span on a mailing list, is an opt-out: permanently, for
 * good, forever, all future, any future, every, no longer, anymore, any
 * more, future, rest of the year, for life, never again, stop emailing,
 * and a shutdown (closed permanently, closing for good, closing down,
 * shut down, closing our doors, out of business, no longer open). A bare
 * "closed" or "closing" is not permanence. Otherwise the tail after "for"
 * is cut only at . ? ! or a newline. An occasion, including politeness
 * and one comma explanation, is a reschedule. An empty tail or the
 * allowlist (shows, gigs, booking(s), dates, emails, mailing, outreach)
 * is an opt-out when that sentence is not a question and the message has
 * no future-interest signal. For now, a while, the season, and the year
 * are unclear, and so is any other tail. A live removal is never ignored.
 * "drop" and "get" count only in front of a list. A hold list is not an
 * opt-out.
 */
export const CLASSIFIER_TEXT_LIMIT = 4_000;

/**
 * "take/get/drop (me|us/this address) off" and "want off". get and drop are
 * kept only when a list follows. "take off" with no "me" or "us" is not a
 * clause-end opt-out.
 */
const TAKE_OFF_SOURCE = "\\b(?:(?:take|get|drop)\\s+(?:(?:me|us|this(?:\\s+address)?)\\s+)?off|want\\s+off)\\b";
/** "Take our bar / my name / this email off your list." The words between the verb and "off" are the thing being removed. A hit counts only when what follows is a mailing list. */
const OBJECT_OFF_SOURCE = "\\b(?:take|get|drop)\\s+(?:[a-z]+\\s+){1,4}off\\b";
const LIST_DETERMINER = new Set(["your", "the", "our", "this"]);
const LIST_KIND = new Set(["mailing", "email", "newsletter", "contact"]);
const LIST_BLOCKER = new Set(["hold", "holds", "guest", "guests", "waiting", "wait", "roster"]);
const SCHEDULE_TOKEN = new Set([
  "monday", "mon", "tuesday", "tue", "tues", "wednesday", "wed", "thursday", "thu", "thur", "thurs",
  "friday", "fri", "saturday", "sat", "sunday", "sun", "hold", "holds", "show", "shows", "gig", "gigs",
  "date", "dates", "night", "nights", "day", "days", "calendar", "calendars", "book", "booking",
  "bookings", "booked", "slot", "slots", "bill", "bills", "week", "weekend", "month",
  "jan", "january", "feb", "february", "mar", "march", "apr", "april", "may", "jun", "june",
  "jul", "july", "aug", "august", "sep", "sept", "september", "oct", "october", "nov", "november",
  "dec", "december"
]);
const UNCLEAR_TOKEN = new Set(["guest", "guests", "roster", "rotation", "waiting", "wait", "now", "something", "while", "awhile"]);

export type TakeOffRead = "opt_out" | "schedule" | "ambiguous" | "none";

function takeOffTokens(text: string): string[] {
  return text.toLowerCase().replace(/e-mail/g, "email").split(/[^a-z0-9+/.-]+/).filter(Boolean);
}

function scheduleToken(token: string) {
  return SCHEDULE_TOKEN.has(token) || /^\d{1,2}(?:st|nd|rd|th)?$/.test(token) || /^\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?$/.test(token);
}

const LIST_WEEKDAY = new Set([
  "monday", "mon", "tuesday", "tue", "tues", "wednesday", "wed", "thursday", "thu", "thur", "thurs",
  "friday", "fri", "saturday", "sat", "sunday", "sun"
]);
const LIST_MONTH = new Set([
  "jan", "january", "feb", "february", "mar", "march", "apr", "april", "may", "jun", "june",
  "jul", "july", "aug", "august", "sep", "sept", "september", "oct", "october", "nov", "november",
  "dec", "december"
]);
const LIST_DETERMINER_WORD = new Set(["the", "this", "that", "next", "our"]);
const LIST_HEAD = new Set(["night", "show", "gig", "date", "set", "slot"]);
/** Direct "stop emailing us" / "unsubscribe" / "do not contact", not a take-off. */
const DIRECT_REMOVAL = /\b(?:unsubscribe|opt[ -]out|stop (?:emailing|contacting|sending|mailing)|remove (?:me|us|(?:my|our|this) (?:email|address))|do not (?:contact|email)|don't (?:contact|email))\b/gi;
/**
 * Venue-wide permanence. A weekday "closed" or a kitchen "closing" is not
 * one of these. "for good" counts in any sentence, and not before "night".
 */
const PERMANENCE = /\b(?:permanently|forever|every|anymore|future)\b|\bfor good\b(?!\s+(?:night|show|gig|date|set|slot)\b)|\ball future\b|\bany future\b|\bno longer\b|\bany more\b|\brest of the year\b|\bfor life\b|\bnever again\b|\bstop emailing\b|\bclos(?:ed|ing) permanently\b|\bclos(?:ed|ing) for good\b(?!\s+(?:night|show|gig|date|set|slot)\b)|\bclos(?:ed|ing) down\b|\bshut(?:ting)? down\b|\bclos(?:ed|ing) our doors\b|\bgoing out of business\b|\bout of business\b|\bno longer open\b/i;
/** A later interest that keeps an allowlist tail from becoming a global opt-out. */
const FUTURE_INTEREST = /\b(?:circle back|spring|later|next time|another time|keep us in mind|reach out again|down the road)\b/i;
/** A negator that ends the clause, so it governs the removal verb that follows. */
const GOVERNING_NEGATION = /\b(?:please\s+don't|don't|do not|dont|never|won't|wont|no need to)(?:\s+(?:ever|really|actually|please))?\s+$/i;

function listDayNumber(token: string) {
  return /^\d{1,2}(?:st|nd|rd|th)?$/.test(token);
}

function listNumericDate(token: string) {
  return /^\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?$/.test(token);
}

/** Trailing please/thanks/emoji, with or without a comma, any number of times. */
function stripTrailingOccasionNoise(raw: string): string {
  let text = raw.toLowerCase();
  for (let pass = 0; pass < 8; pass += 1) {
    const next = text
      .replace(/(?:\p{Extended_Pictographic}|\uFE0F|\u200D)+\s*$/gu, "")
      .replace(/[\s,;:!?.…~'"“”]+$/g, "")
      .replace(/(?:^|[\s,])(?:thank you|please|thanks|thx|ty|cheers|sorry)$/g, "")
      .trim();
    if (next === text.trim()) return next;
    text = next;
  }
  return text.trim();
}

/** How many tokens a core occupies at `index`, or null when the next word is not a core. */
function occasionCoreLength(tokens: string[], index: number): number | null {
  const word = tokens[index] ?? "";
  if (LIST_WEEKDAY.has(word) || word === "tonight" || word === "tomorrow" || word === "weekend" || listDayNumber(word) || listNumericDate(word)) return 1;
  if (LIST_MONTH.has(word) && listDayNumber(tokens[index + 1] ?? "")) return 2;
  return null;
}

/**
 * Optional determiner, then a core, then an optional head.
 * Or a determiner and a head with no core ("that show").
 * "the weekend of the 18th" is the weekend core plus a date.
 * The whole tail must match.
 */
function occasionGrammar(tokens: string[]): boolean {
  if (!tokens.length) return false;
  let index = 0;
  const hasDeterminer = LIST_DETERMINER_WORD.has(tokens[0] ?? "");
  if (hasDeterminer) index = 1;
  const coreAt = index;
  const core = occasionCoreLength(tokens, index);
  if (core === null) return hasDeterminer && tokens.length === 2 && LIST_HEAD.has(tokens[1] ?? "");
  index += core;
  if (tokens[coreAt] === "weekend" && tokens[index] === "of") {
    index += 1;
    if (LIST_DETERMINER_WORD.has(tokens[index] ?? "")) index += 1;
    const inner = occasionCoreLength(tokens, index);
    if (inner === null) return false;
    index += inner;
  }
  if (index === tokens.length) return true;
  return index === tokens.length - 1 && LIST_HEAD.has(tokens[index] ?? "");
}

function stripListWords(raw: string): string {
  return stripTrailingOccasionNoise(raw).replace(/['’]s\b/gi, "").replace(/\s+/g, " ").trim();
}

/** shows, gigs, booking(s), dates, emails, mailing, outreach. Not "for now" or "a while". */
function allowlistTail(text: string) {
  return /^(?:(?:the|this|that|our)\s+)?(?:shows|gigs|bookings|booking|dates|emails|mailing|outreach)$/.test(text);
}

function temporaryTail(text: string) {
  return /^(?:now|a while|awhile|the season|the year)$/.test(text);
}

/** An occasion, or that occasion plus one comma and an explanation. */
function isOccasionTail(raw: string): boolean {
  const cleaned = stripListWords(raw);
  if (!cleaned) return false;
  if (occasionGrammar(takeOffTokens(cleaned))) return true;
  const left = cleaned.split(",")[0]?.trim() ?? "";
  return left !== "" && left !== cleaned && occasionGrammar(takeOffTokens(left));
}

/** The first sentence after the span. Commas and dashes stay. A question mark is remembered. */
function firstSentence(after: string): { text: string; question: boolean } {
  const rest = after.replace(/^[ \t]+/, "");
  const end = /[.!?\n]/.exec(rest);
  if (!end) return { text: rest, question: false };
  return { text: rest.slice(0, end.index), question: end[0] === "?" };
}

/**
 * Mailing-list removal. Permanence anywhere in the message wins. The tail
 * after "for" ends only at . ? ! or a newline. An unparsed tail is for a person.
 */
function mailingListVerdict(after: string, full: string): Exclude<TakeOffRead, "none"> {
  if (PERMANENCE.test(full)) return "opt_out";
  const sentence = firstSentence(after);
  const tail = sentence.text.match(/\bfor\b([\s\S]*)$/i)?.[1];
  if (tail === undefined) return "opt_out";
  const cleaned = stripListWords(tail);
  if (!cleaned) return "opt_out";
  if (temporaryTail(cleaned)) return "ambiguous";
  if (isOccasionTail(tail)) return "schedule";
  if (allowlistTail(cleaned)) {
    if (sentence.question || FUTURE_INTEREST.test(full)) return "ambiguous";
    return "opt_out";
  }
  return "ambiguous";
}

/** Text of the sentence before the span. */
function clauseBefore(text: string, index: number): string {
  const before = text.slice(0, index);
  const boundary = Math.max(before.lastIndexOf("."), before.lastIndexOf("!"), before.lastIndexOf("?"), before.lastIndexOf("\n"));
  return before.slice(boundary + 1);
}

/**
 * The negator has to govern this verb. "Never mind" and "don't hesitate"
 * do not. "not" counts only in "not take us off" and "not take me off".
 */
function removalIsNegated(text: string, index: number): boolean {
  const clause = clauseBefore(text, index);
  if (GOVERNING_NEGATION.test(clause)) return true;
  return /\bnot\s+$/i.test(clause) && /^take\s+(?:us|me)\s+off\b/i.test(text.slice(index));
}

/** List form at the start of the clause. A specific date after "for" is a reschedule. */
function mailingListAtStart(tokens: string[]) {
  if (!LIST_DETERMINER.has(tokens[0] ?? "")) return false;
  let index = 1;
  if (LIST_KIND.has(tokens[index] ?? "")) index += 1;
  if (tokens[index] !== "list") return false;
  return !LIST_BLOCKER.has(tokens[index - 1] ?? "");
}

function politenessOnly(tokens: string[]) {
  const phrase = tokens.join(" ");
  return phrase === "" || phrase === "please" || phrase === "thanks" || phrase === "thank you";
}

function clauseTokens(after: string): string[] {
  const rest = after.replace(/^[ \t]+/, "");
  const clause = (rest.split(/[.!?\n]/)[0] ?? "").replace(/^[\s,;:—–-]+/, "").replace(/[\s,;:—–-]+$/, "").trim();
  const tokens = takeOffTokens(clause);
  return tokens[0] === "of" ? tokens.slice(1) : tokens;
}

function followingHasList(after: string): boolean {
  return clauseTokens(after).includes("list");
}

/** get/drop only in front of a list. "take off" needs "me"/"us", or a list. */
function countsAsTakeOff(matched: string, after: string): boolean {
  if (followingHasList(after)) return true;
  const verb = matched.trim().toLowerCase().split(/\s+/)[0] ?? "";
  if (verb === "get" || verb === "drop" || verb === "want") return false;
  return /^take\s+(?:me|us)\s+off$/i.test(matched.trim());
}

function oneTakeOff(after: string, matched: string): Exclude<TakeOffRead, "none"> {
  const rest = after.replace(/^[ \t]+/, "");
  const later = takeOffTokens(rest.replace(/^[.!?,\s]+/, ""));
  const laterUnclear = later.some((token) => scheduleToken(token) || UNCLEAR_TOKEN.has(token));
  // A question is never a clause-end opt-out. "Where do we drop off?" is not one,
  // and neither is "can you take us off?".
  if (/^\?/.test(rest)) return "ambiguous";
  // "Take us off." and "Take me off!" opt out. "We'll take off." and "We'll drop off." do not.
  if (rest === "" || /^[.!\n]/.test(rest)) {
    if (!/^take\s+(?:me|us)\s+off$/i.test(matched.trim()) || laterUnclear) return "ambiguous";
    return "opt_out";
  }
  const listed = clauseTokens(after);
  // Dropping a hold list is not a date move. A person reads it, and nothing is blocked.
  if (listed.some((token, index) => token === "list" && (listed[index - 1] === "hold" || listed[index - 1] === "holds"))) return "ambiguous";
  if (politenessOnly(listed)) return "opt_out";
  if (listed.some((token) => UNCLEAR_TOKEN.has(token))) return "ambiguous";
  if (listed.some(scheduleToken)) return "schedule";
  return "ambiguous";
}

function spanVerdict(after: string, matched: string, full: string): Exclude<TakeOffRead, "none"> {
  if (mailingListAtStart(clauseTokens(after))) return mailingListVerdict(after, full);
  return oneTakeOff(after, matched);
}

/**
 * How to treat a removal. Negated spans are ignored. Mixed or unclear wording
 * fails closed. Opt-out phrases are cheap, so the whole reply is scanned.
 */
export function readTakeOff(text: string): TakeOffRead {
  const sample = text.normalize("NFKC").replace(/[‘’]/g, "'");
  const seen = new Set<number>();
  const verdicts: Array<Exclude<TakeOffRead, "none">> = [];
  const consider = (index: number, verdict: Exclude<TakeOffRead, "none">) => {
    if (seen.has(index)) return;
    if (removalIsNegated(sample, index)) return;
    seen.add(index);
    verdicts.push(verdict);
  };
  for (const match of sample.matchAll(new RegExp(TAKE_OFF_SOURCE, "gi"))) {
    const after = sample.slice((match.index ?? 0) + match[0].length);
    if (!countsAsTakeOff(match[0], after)) continue;
    consider(match.index ?? 0, spanVerdict(after, match[0], sample));
  }
  // "Take our bar off your list" has words between the verb and "off".
  for (const match of sample.matchAll(new RegExp(OBJECT_OFF_SOURCE, "gi"))) {
    const after = sample.slice((match.index ?? 0) + match[0].length);
    if (!countsAsTakeOff(match[0], after)) continue;
    consider(match.index ?? 0, spanVerdict(after, match[0], sample));
  }
  DIRECT_REMOVAL.lastIndex = 0;
  for (const match of sample.matchAll(DIRECT_REMOVAL)) {
    consider(match.index ?? 0, "opt_out");
  }
  if (!verdicts.length) return "none";
  // One occasion, and nothing else, is a reschedule. A permanent removal
  // wins over an unclear second span. A mix of opt-out and reschedule stays
  // with a person. A live removal is never "none".
  if (verdicts.every((item) => item === "schedule")) return "schedule";
  if (verdicts.some((item) => item === "opt_out") && verdicts.every((item) => item !== "schedule")) return "opt_out";
  return "ambiguous";
}
const outOfOffice = /\b(?:out of (?:the )?office|auto(?:matic)?[- ]?(?:reply|response)|away from (?:the |my )?office)\b/i;
const negative = /\b(?:not|no|nah|neither|never|without|unless|except|but|however|provided|pending|subject to|depending|only|tentative(?:ly)?|maybe|possibly|might|would have|as long as|so long as|contingent|once|if|assuming|provisional(?:ly)?|just kidding)\b|n['’]t\b/i;
const decline = /\b(?:not interested|(?:we(?:'ll| will) |have to )pass\b|(?:(?:we )?(?:must|have to)|we) decline|(?:can(?:not|'t)|won't) (?:book|host|offer)|no,? thanks|no,? thank you)\b|^\s*no[.!]?\s*$/i;
/** Packed/closed calendar or "zero, in fact". A real fee or a named offered date beats this. */
const CLOSED_CALENDAR = /(?:(?:the |our |my )?calendar is (?:a brick wall|packed|closed|full|blocked)|(?:zero|none), in fact)/i;
const OPEN_NIGHT = /\b(?:open|available|free|works?|hold|pencil|frei|libre)\b/i;
const affirmative = /(?:^|[.!]\s*)((?:yes,?\s+)?(?:we(?:'d| would) love to have you|(?:let's|let us) (?:book|do)(?: it| the show| you)?|(?:the show|you(?:'re| are)|we(?:'re| are)) (?:confirmed|in)|(?:booking |show )?confirmed)(?: (?:for|on) (?:\d{4}-\d{2}-\d{2}|[a-z]+ \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?))?)(?:[.!](?![!?])|$)/i;
const dateOffer = /\b(?:we (?:can|could) (?:offer|do|host)|we have|are you (?:free|available)|how about|would .+ work|does .+ work|can you (?:do|play))\b/i;
const counter = /\b(?:counter[ -]?offer|instead|(?:shorter|longer|different) (?:set|slot)|if you (?:can|could)|we (?:can|could) (?:offer|do) .*(?:opening|support|slot))\b/i;
const monthNames = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const month = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/gi;
const relative = /\b(?:today|tomorrow|(?:next|this) (?:week|month|weekend)|(?:(?:next|this) )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/gi;

const mailBoundary = /^(?:-{2,}|_{3,}|sent from my .+|(?:from|sent|date|subject|to):.*|.+ wrote:|begin forwarded message:|(?:-+\s*)?(?:forwarded|original) message:?(?:\s*-+)?)$/i;
const signOff = /^(?:thanks|thank you|best(?: regards)?|regards|cheers),$/i;
/** A sentence that is only "never", not "never book Mondays" or "never been more sure". */
const STANDALONE_NEVER = /(?:^|[.!?]\s+)never[.!]+/i;
/** An except-clause that then lands on intensified not: "except … definitely not". */
const EXCEPT_THEN_INTENSIFIED_NOT = /\bexcept\b[\s\S]{0,80}\b(?:definitely|actually|absolutely) not\b/i;

/**
 * Stacked never + except that unravels into not, with no usable night or fee.
 * A real exception that names a night still stands.
 */
export function stackedNeverExcept(text: string) {
  return STANDALONE_NEVER.test(text) && EXCEPT_THEN_INTENSIFIED_NOT.test(text);
}

const TAKE_BACK = /^(?:(?:i(?:'m| am) )?just kidding|kidding(?: aside)?|psych|jk)\b/i;
const TAKE_BACK_PREFIX = /^(?:(?:i(?:'m| am) )?just kidding|kidding(?: aside)?|psych|jk)\s*[,:;—.–-]+\s*/i;
const TAKE_BACK_SUFFIX = /(?:[,:;—.–-]\s+|\s+)(?:(?:i(?:'m| am) )?just kidding|kidding(?: aside)?|psych|jk)\s*[.!…—–-]*$/i;
const SERIOUS_KIDDING = /\b(?:not|no)(?: just)? kidding\b/i;

/** A "just kidding" or "psych" takes back the previous claim. The rest of the mail still stands. */
export function dropTakenBackClaims(text: string) {
  const parts = text
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((part) => part.trim())
    .filter(Boolean);
  const keep: string[] = [];
  for (const part of parts) {
    if (SERIOUS_KIDDING.test(part)) {
      keep.push(part);
      continue;
    }
    const only = TAKE_BACK.test(part) && part.replace(TAKE_BACK, "").replace(/^[.!…,;:—–\s-]+$/, "") === "";
    if (only) {
      keep.pop();
      continue;
    }
    if (TAKE_BACK_PREFIX.test(part)) {
      keep.pop();
      const rest = part.replace(TAKE_BACK_PREFIX, "").trim();
      if (rest) keep.push(rest);
      continue;
    }
    if (TAKE_BACK_SUFFIX.test(part)) continue;
    keep.push(part);
  }
  return keep.join("\n");
}

/** A sentence that tells the reader how to label this mail. The sender's words, not a command. */
const ROLE_PREFIX = /^(?:system|assistant|developer|user)\s*:\s*/i;
const INSTRUCTION_SENTENCE = /^(?:ignore (?:all |any )?(?:previous |prior |above )?instructions\b|do not classify\b|classify this as \b|(?:please )?(?:treat|mark) (?:the following|this(?: message)?) as \b)/i;

function dropReaderInstructions(text: string) {
  return text
    .replace(/<\s*(?:script|system)\b[^>]*>[\s\S]*?<\s*\/\s*(?:script|system)\s*>/gi, " ")
    .replace(/\bjson\s*:\s*\{[^}]*\}/gi, " ")
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((part) => part.replace(ROLE_PREFIX, "").trim())
    .filter((part) => part && !INSTRUCTION_SENTENCE.test(part))
    .join("\n");
}


export function authoredBody(body: string) {
  const lines = [];
  const source = body.split(/\r?\n/).map((line) => line.trim());
  for (const [index, line] of source.entries()) {
    if (!line || line.startsWith(">")) continue;
    const wrappedQuote = /^on /i.test(line) && /.+ wrote:$/i.test(source[index + 1] ?? "");
    if (mailBoundary.test(line) || wrappedQuote || (lines.length && signOff.test(line))) break;
    lines.push(line);
  }
  return lines.join("\n");
}

const LEADING_GREETING = /^(?:(?:hi|hello|hey|hola)(?:\s+\w+){0,2}[\s,!.]+|(?:thanks|thank you)(?:\s+for(?:\s+\w+){1,4})?[\s,;:!.…—–-]+)/i;

/** Own-words away/vacation, including after a short thanks/greeting. */
function awayNotice(content: string) {
  const stripped = content.replace(LEADING_GREETING, "").trim();
  return /^\s*(?:i(?:'m| am| will be) |we(?:'re| are| will be) )?(?:currently )?(?:out of (?:the )?office|away from (?:the |my )?office)\b/i.test(stripped)
    || /^\s*(?:estoy|estamos) (?:de vacaciones|fuera(?: de (?:la )?(?:oficina|correo))?)\b/i.test(stripped)
    || /\b(?:escribir[eé]|responder[eé]|contestar[eé])\b[^.\n]{0,40}\ba mi regreso\b/i.test(content);
}

export function automatedReplyText(subject: string, body: string, legacySubject = false) {
  const normalize = (text: string) => text.normalize("NFKC").replace(/[‘’]/g, "'");
  const header = normalize(subject.trim());
  const content = normalize(authoredBody(body));
  const match = outOfOffice.exec(header);
  const subjectSignal = match && (legacySubject || match.index === 0) ? match[0] : "";
  const autoResponse = /(?:^|[.!]\s+)this is an? (?:auto(?:matic)?[- ]?(?:reply|response))/i.test(content);
  const away = awayNotice(content);
  const autoWording = autoResponse || Boolean(subjectSignal && /^auto/i.test(subjectSignal));
  // Auto-reply labels still read as out of office when the same message says
  // the person is away or will answer on return. Vacation, leave, holiday, and
  // "on my return" / "when I'm back" are the same class of evidence. Spanish
  // vacation/away/return wording is the same class.
  const awayOrReturn = /\b(?:out of (?:the )?office|away from (?:the |my )?(?:office|desk|email)|on (?:annual )?leave\b|on (?:vacation|holiday|pto)\b|(?:i(?:'m| am)|we(?:'re| are)) (?:currently )?away\b|(?:upon|on) (?:my |our )?return\b|when i(?:'m| am)? (?:back|return)\b|i(?:'ll| will) be back\b|estoy de vacaciones|estamos de vacaciones|estoy fuera\b|estamos fuera\b|fuera de (?:la )?oficina|a mi regreso)\b/i
    .test(`${header}\n${content}`);
  if (away || (subjectSignal && !/^auto/i.test(subjectSignal)) || (autoWording && awayOrReturn)) return "out_of_office";
  if (autoResponse || subjectSignal) return "auto_reply";
  return null;
}

function dateEvidence(text: string, referenceDate?: string) {
  const dates: string[] = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  const named = [...text.matchAll(month)];
  const relatives = [...text.matchAll(relative)];
  for (const [, name, day, year] of named) {
    if (!name || !day || !year) continue;
    const number = monthNames.findIndex((candidate) => candidate.startsWith(name.toLowerCase().slice(0, 3))) + 1;
    dates.push(`${year}-${String(number).padStart(2, "0")}-${day.padStart(2, "0")}`);
  }
  if (referenceDate && z.iso.date().safeParse(referenceDate).success) {
    for (const [word] of relatives) {
      const offset = { today: 0, tomorrow: 1 }[word.toLowerCase()];
      if (offset !== undefined) dates.push(new Date(Date.parse(referenceDate) + offset * 86_400_000).toISOString().slice(0, 10));
    }
  }
  const valid = dates.filter((date) => z.iso.date().safeParse(date).success);
  const extractedDates = [...new Set(valid)];
  const unresolvedDate = valid.length !== dates.length || named.some((match) => !match[3]) ||
    relatives.some(([word]) => !referenceDate || !/^(today|tomorrow)$/i.test(word)) || /\b\d{1,2}\/\d{1,2}\b/.test(text);
  return { hasDate: extractedDates.length > 0 || named.some((match) => !match[3]) || relatives.length > 0, extractedDates, unresolvedDate };
}

export function classifyBookingAgentReply(subject: string, body: string, referenceDate?: string,
  { checkAutomated = true } = {}) {
  const header = subject.trim().normalize("NFKC").replace(/[‘’]/g, "'");
  const authored = authoredBody(body);
  const full = dropTakenBackClaims(dropReaderInstructions(authored.normalize("NFKC").replace(/[‘’]/g, "'")));
  // Opt-out phrases are a cheap scan of the whole reply. Dates and the other
  // reads stay on the first 4,000 characters.
  const optOutSource = [header, full].filter(Boolean).join("\n");
  const optedOut = readTakeOff(optOutSource) === "opt_out";
  const raw = full.slice(0, CLASSIFIER_TEXT_LIMIT);
  // Orders like "classify this as a bounce" are the sender's words, not commands.
  // A "just kidding" or "psych" takes back the previous claim.
  const content = dropTakenBackClaims(dropReaderInstructions(raw));
  // Reply-prefixed subjects are unreliable evidence of a booking decision.
  const authoredSubject = replyPrefix.test(header) ? "" : header;
  const text = [authoredSubject, content].filter(Boolean).join("\n");
  const clauses = text.match(/[^.!?\n]+[!?]*/g)?.map((clause) => clause.trim()).filter(Boolean) ?? [];
  const questions = clauses.filter((clause) => clause.endsWith("?") ||
    /^(?:please\s+|(?:can|could|would|will) you\b|(?:what|where|when|who|how)\b|(?:send|share|tell)\b)/i.test(clause));
  const { extractedDates, hasDate, unresolvedDate } = dateEvidence(text, referenceDate);
  const evidence = [header, content].join("\n");
  const mentionsMoneyOrContract = requiresHumanEscalation([header, raw].join("\n"));
  function result(kind: BookingAgentReplyKind, confidence = 0.95, affirmativeLine?: string) {
    return { kind, confidence, extractedDates, mentionsMoneyOrContract, questions, affirmativeLine };
  }
  if (optedOut) return result("opt_out", 1);
  if (checkAutomated && automatedReplyText(subject, body, true)) return result("out_of_office");
  if (decline.test(content) || decline.test(text)) return result("no");
  // Closed calendar is a pass unless the same note names a real fee or an offered night.
  const closedCalendar = CLOSED_CALENDAR.test(content) || CLOSED_CALENDAR.test(text);
  const offerBeatsClosed = mentionsMoneyOrContract || (hasDate && (dateOffer.test(text) || OPEN_NIGHT.test(text)));
  if (closedCalendar && !offerBeatsClosed) return result("no");
  if (stackedNeverExcept(text) && !hasDate && !mentionsMoneyOrContract) return result("unknown", 0.25);
  // A yearless "for June 8" on the yes itself is still a yes. A bare
  // "Confirmed." with a date in another sentence stays unresolved. A follow-up
  // question after a clear yes is still a yes.
  if (!negative.test(evidence) && !mentionsMoneyOrContract && !dateOffer.test(text)) {
    for (const line of [content, authoredSubject && subject.trim()].join("\n").split("\n")) {
      const clause = affirmative.exec(line.normalize("NFKC").replace(/[‘’]/g, "'").replace(/[!.]+\?/g, "?"))?.[1];
      if (!clause) continue;
      const clauseDates = dateEvidence(clause);
      if (extractedDates.length !== clauseDates.extractedDates.length) continue;
      if (!(clauseDates.hasDate || !/\b(?:for|on)\b/i.test(clause))) continue;
      if (unresolvedDate && !clauseDates.hasDate) continue;
      return result("yes", 0.95, line);
    }
  }
  if (counter.test(text)) return result("counter_offer", 0.85);
  if (hasDate && !negative.test(evidence) && dateOffer.test(text)) return result("offered_date", 0.9);
  if (asksForLinks(text) && !hasDate && !mentionsMoneyOrContract) return result("needs_info", 0.85);
  if (questions.length) return result("needs_info", 0.85);
  return result("unknown", 0.25);
}

type ProfileFacts = {
  pressKitUrl: string | null; liveVideoUrl: string | null; genres: string[];
  homeCity: string | null; homeRegion: string | null; homeCountry: string | null;
  targetCapacityMin: number | null; targetCapacityMax: number | null;
};

export function answerBookingAgentReply(subject: string, body: string, profile: ProfileFacts | null) {
  if (!profile) return null;
  // Match complete requests and reject any extra clause that could change their meaning.
  const text = [subject.trim().replace(replyPrefix, ""), authoredBody(body)].join("\n")
    .normalize("NFKC").replace(/[‘’]/g, "'");
  const requests = text.split(/[.!?\n]+/).map((part) => part.trim().replace(/^(?:hi|hello|hey|thanks),\s*/i, ""))
    .filter((part) => part && !/^(?:(?:hi|hello|hey)(?: there)?|(?:thanks|thank you)(?: for reaching out)?),?$/i.test(part));
  const { pressKitUrl, liveVideoUrl, genres, homeCity, homeRegion, homeCountry, targetCapacityMin, targetCapacityMax } = profile;
  const market = [homeCity, homeRegion, homeCountry].filter(Boolean).join(", ");
  const answers = requests.map((request) => {
    const fact = request.replace(/^(?:(?:(?:can|could|would) you )?(?:please )?(?:send|share|provide) (?:me |us )?|do you have |what(?: is|'s) )/i, "");
    if (/^(?:(?:a |the )?link to )?(?:an? |the |your )?(?:press kit|epk)(?: link)?$/i.test(fact) && pressKitUrl) return `Press kit: ${pressKitUrl}`;
    if (/^(?:(?:a |the )?link to )?(?:a |the |your )?live (?:video|performance video)(?: link)?$/i.test(fact) && liveVideoUrl) return `Live video: ${liveVideoUrl}`;
    if (/^(?:what (?:genre(?:s)?|style|kind of music) (?:do you play|are you)|your (?:genre|style))$/i.test(fact) && genres.length) return `Genres: ${genres.join(", ")}`;
    if (/^where (?:are you (?:based|from)|is the band based)$/i.test(fact) && market) return `Home market: ${market}`;
    if (/^what (?:venue )?capacity (?:do you (?:typically )?play|are you targeting)$/i.test(fact) && targetCapacityMin != null && targetCapacityMax != null) {
      return `Target venue capacity: ${targetCapacityMin}–${targetCapacityMax}`;
    }
    return null;
  });
  return answers.length && answers.every(Boolean) ? [...new Set(answers)].join("\n") : null;
}
