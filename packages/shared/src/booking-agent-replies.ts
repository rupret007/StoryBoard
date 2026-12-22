import { z } from "zod";
import { requiresHumanEscalation } from "./booking-agent-policy";
import { asksForLinks } from "./reply-read-core";

export type BookingAgentReplyKind = "yes" | "no" | "counter_offer" | "needs_info" | "offered_date" | "opt_out" | "out_of_office" | "unknown";

const replyPrefix = /^(?:(?:re|fw|fwd)\s*:\s*)+/i;
/**
 * One removal decision for every reader. Opt-out is the only irreversible
 * result, so it needs a non-negated removal that is global, or permanence
 * attached to that removal (for good, permanently, stop contacting, never
 * contact, unsubscribe, a bare STOP, or the venue closing for good). A
 * future-interest signal, a narrowing sentence, a question, a hypothetical,
 * or a hedge blocks it. One clean occasion is a reschedule. Every other
 * removal is for a person. Quoted pitches and pitch boilerplate are not the
 * sender. A removal after a sign-off is for a person. "drop" and "get"
 * count only in front of a list.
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
const WEEKDAY_WORD = "monday|mondays|tuesday|tuesdays|wednesday|wednesdays|thursday|thursdays|friday|fridays|saturday|saturdays|sunday|sundays|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun";
/**
 * Permanence attached to the removal itself, not a word somewhere else in the note.
 * "no longer available" and "shut down the patio" are not this.
 * "Permanently" on a kitchen, patio, stage, room, or bar area is not this either.
 */
const ATTACHED_PERMANENCE = /\bstop (?:contacting|emailing|sending|mailing)\b|\bnever contact\b|\bunsubscribe\b|(?:^|\n)\s*stop\s*[.!]?\s*(?=\n|$)/i;
/** A room or a bar area, not the venue. "The bar" with no qualifier is the venue. */
const SUB_AREA = /\b(?:kitchen|patio|deck|upstairs\s+bar|back\s+bar|bar\s+area|upstairs|downstairs|rooftop|lounge|room|floor|stage)\b/i;
const FOR_GOOD_POLITE = /^(?:now|thanks|thank you|please|thx|ty|cheers|sorry)\b/i;
/**
 * A separate positive clause. "Future" is a hope only inside one of these,
 * never when it is the object of the removal ("future shows").
 * "Try again later" is not this. "Try again in spring" is.
 */
const HOPE_CLAUSE = /\b(?:love to|hope to|we(?:'d| would) love|would like|happy to|open to|keep (?:us |me )?in mind|keep us posted|works for (?:us|me)|circle back|(?:every other |other )?dates? works?|in (?:the )?(?:spring|summer|fall|autumn|winter)|try again in (?:the )?(?:spring|summer|fall|autumn|winter))\b/i;
/** maybe / perhaps / might / possibly / probably / I guess, or "we may need you to", before the removal. */
const HEDGE_BEFORE = /\b(?:maybe|perhaps|might|possibly|probably)\b|\bi guess\b|\bwe may need you to\b/i;
/** "Don't hesitate" and "if you prefer" are offers, not instructions. */
const HYPOTHETICAL_REMOVAL = /\bdon't hesitate to\b|\bif you prefer\b|\bif it(?:'s| is) not too much trouble\b|\bif you (?:want|would like|need|prefer)\b/i;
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

/** "for good" ends the clause. A noun or "measure" after it does not count. A sub-area "closed for good" does not either. */
function forGoodIsPermanent(text: string): boolean {
  for (const match of text.matchAll(/\bfor good\b/gi)) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 80), match.index ?? 0);
    if (SUB_AREA.test(before) && /\b(?:clos(?:ed|ing)|shut(?:ting)? down)\b/i.test(before)) continue;
    let rest = text.slice((match.index ?? 0) + match[0].length);
    rest = rest.replace(/^(?:\s|\p{Extended_Pictographic}|\uFE0F|\u200D)+/u, "");
    if (rest === "" || /^[,.!?;:]/.test(rest) || /^[-—–](?:\s|$)/.test(rest) || FOR_GOOD_POLITE.test(rest)) return true;
  }
  return false;
}

/** A weekday, a date, or "that night" in the tail is one occasion, even with extra words. */
function tailHasOccasionScope(tail: string): boolean {
  if (isOccasionTail(tail)) return true;
  if (/\bthat night\b/i.test(tail)) return true;
  return takeOffTokens(tail).some((token) => LIST_WEEKDAY.has(token) || token === "tonight" || token === "tomorrow" || listDayNumber(token) || listNumericDate(token));
}

const MONTH_WORD = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

/** "Permanently" counts unless the thing being closed is a sub-area, whoever the subject is. */
function permanentlyAttached(text: string): boolean {
  for (const match of text.matchAll(/\bpermanently\b/gi)) {
    const start = Math.max(0, (match.index ?? 0) - 80);
    const end = Math.min(text.length, (match.index ?? 0) + match[0].length + 80);
    if (SUB_AREA.test(text.slice(start, end))) continue;
    return true;
  }
  return false;
}

const SHUTDOWN = /\bclos(?:ed|ing)\s+(?:for good|permanently|down|our doors)\b|\b(?:going )?out of business\b|\bno longer (?:open|booking(?:\s+(?:live\s+)?music)?|(?:book|booking|host|hosting|do|doing) (?:bands|live music|shows))\b/i;

/** "The venue is closed permanently" with no sub-area. A kitchen or an upstairs bar is not this. */
function venueNamedShutdown(text: string): boolean {
  if (SUB_AREA.test(text)) return false;
  return /\b(?:the venue|our place|the club|the bar)\b[^.\n]{0,60}\bclos(?:ed|ing)\s+(?:for good|permanently)\b/i.test(text)
    || /\bwe(?:'re| are)?\s+clos(?:ed|ing)\s+(?:for good|permanently)\b/i.test(text);
}

/**
 * The venue or business is closing: the venue, we, our place, the club, or the bar
 * with no qualifier. A kitchen, patio, deck, upstairs bar, or other sub-area is not.
 * "We're closed Mondays" is one night, not a shutdown.
 */
function venueIsClosing(text: string): boolean {
  if (!SHUTDOWN.test(text)) return false;
  return text.split(/(?<=[.!?])\s+|\n+/).some((clause) => SHUTDOWN.test(clause) && !SUB_AREA.test(clause));
}

/** Permanence sitting on the removal, or the venue itself closing. */
function removalIsPermanent(text: string): boolean {
  return forGoodIsPermanent(text) || permanentlyAttached(text) || ATTACHED_PERMANENCE.test(text) || venueIsClosing(text);
}

/** Weekday or date narrative ("On Friday we wrote", "On Dec 1 we wrote") is not a night they want off. */
function withoutWroteAside(text: string): string {
  return text
    .replace(new RegExp(`\\bon\\s+(?:${WEEKDAY_WORD})\\b(?:\\s+\\w+){0,6}\\s+wrote\\b`, "gi"), " ")
    .replace(new RegExp(`\\bon\\s+(?:${MONTH_WORD})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\s+we\\s+wrote\\b`, "gi"), " ");
}

/** Drop a positive clause so "we'd love future dates" is not read as the scope "future dates". */
function withoutHope(text: string): string {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.split(/,(?=\s)/).filter((part) => !HOPE_CLAUSE.test(part)).join(", "))
    .filter((sentence) => sentence.trim() && !HOPE_CLAUSE.test(sentence))
    .join(". ");
}

/**
 * A quantifier with no time limit: all/any/every/future shows, dates, bookings,
 * nights, or gigs; forever; for life; the rest of the year.
 */
function hasGlobalMarker(sample: string): boolean {
  if (/\bforever\b|\bfor life\b|\brest of the year\b|\bforeseeable future\b|\ball future\b/i.test(sample)) return true;
  if (/\bevery other (?:night|date|show|gig|booking)s?\b/i.test(sample)) return true;
  return /\b(?:all|any|every|upcoming|future)\b(?:\s+\w+){0,3}\s+(?:shows?|gigs?|dates?|bookings?|nights?)\b/i.test(sample);
}

/**
 * One limiter for every reader: a date, weekday, weekend, month, holiday,
 * range, or "the one(s) we discussed". It counts only on the removal clause.
 * "For Friday and forever" is not limited: forever is its own conjunct.
 */
const DAY_NUM = "\\d{1,2}(?:st|nd|rd|th)?";
const QUANTIFIER_LIMIT = new RegExp(
  [
    `\\b(?:this|next|that|the)(?:\\s+coming)?\\s+(?:weekend|week|month)\\b`,
    `\\b(?:over|during|for)\\s+the\\s+holidays\\b`,
    `\\b(?:for\\s+)?the\\s+weekend\\s+of\\s+(?:the\\s+)?${DAY_NUM}\\b`,
    `\\bduring\\s+the\\s+${DAY_NUM}\\s*[-–—]\\s*${DAY_NUM}\\b`,
    `\\b${DAY_NUM}\\s*[-–—]\\s*${DAY_NUM}\\b`,
    `\\bthis\\s+(?:${WEEKDAY_WORD})\\b`,
    `\\b(?:for|on)\\s+(?:the\\s+)?(?:${WEEKDAY_WORD})\\b`,
    `\\b(?:for|on)\\s+the\\s+${DAY_NUM}\\b`,
    `\\bin\\s+(?:${MONTH_WORD})\\b`,
    `\\b(?:${MONTH_WORD})\\.?\\s+${DAY_NUM}\\b`,
    `\\b(?:the\\s+ones?\\s+we|we)\\s+discussed\\b`,
    `\\bdiscussed\\s+for\\b`
  ].join("|"),
  "i"
);
/** An exception leaves a remainder. Same class, whatever the wording. */
const QUANTIFIER_EXCEPTION = /\b(?:with the exception of|apart from|other than|aside from|save for|but not|excluding|except|besides)\b/i;
/** A continuation or an exception stays on the removal. It is not a new clause. */
const CLAUSE_CONTINUATION = /^(?:and|or|but|as well|except|apart|other|besides|aside|save|excluding|with)\b/i;
const NEW_CLAUSE_SUBJECT = /^(?:we(?:'re|'d|'ll|'ve)?|i(?:'m|'d|'ll|'ve)?|they|he|she|you|it|there|our)\b/i;
const NEW_CLAUSE_VERB = /\b(?:am|are|is|'m|'re|'s|was|were|will|would|can|could|have|had|do|did|close|closes|closed|closing|move|moving|moved|play|playing|shut|shutting|open|hope|love|want|need|book|booking|booked)\b/i;
const NEW_CLAUSE_NOUN = /^(?:the|this|that|these|those)\s+\w+(?:\s+\w+){0,3}\s+(?:is|are|was|were|closes|closed|closing|shuts|shut)\b/i;
const REMOVAL_CLAUSE_START = /^(?:please\s+)?(?:take|get|drop|remove|unsubscribe|stop)\b/i;

/** A comma or a spaced dash starts a new clause only when the next piece is its own statement. */
function startsNewClause(piece: string): boolean {
  if (CLAUSE_CONTINUATION.test(piece)) return false;
  if (REMOVAL_CLAUSE_START.test(piece)) return true;
  if (NEW_CLAUSE_SUBJECT.test(piece) && NEW_CLAUSE_VERB.test(piece)) return true;
  return NEW_CLAUSE_NOUN.test(piece);
}

function independentClauses(sentence: string): string[] {
  const pieces = sentence.split(/\s*(?:[,;]|\s[-—–]\s)\s*/).map((piece) => piece.trim()).filter(Boolean);
  const groups: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (current && startsNewClause(piece)) {
      groups.push(current);
      current = piece;
    } else current = current ? `${current}, ${piece}` : piece;
  }
  if (current) groups.push(current);
  return groups.length ? groups : [sentence];
}

/**
 * Clauses that carry the removal. A date in a later clause does not limit it.
 * A tail that already lost its verb ("all future shows, we are moving…") keeps
 * only the opening piece.
 */
function scopeClauses(text: string): string[] {
  const clauses = text.split(/(?<=[.!?])\s+|\n+/).flatMap((sentence) => independentClauses(sentence.trim())).filter(Boolean);
  const withRemoval = clauses.filter((clause) => /\b(?:take|get|drop|remove|unsubscribe|stop)\b/i.test(clause));
  if (withRemoval.length) return withRemoval;
  return clauses[0] ? [clauses[0]] : [];
}

/**
 * Unlimited means opt-out. A limiter on the removal clause is one set of dates.
 * An exception on that clause is for a person. "And forever" stays unlimited.
 */
function globalKind(text: string): "none" | "unlimited" | "limited" | "exception" {
  const sample = withoutHope(withoutWroteAside(text));
  let unlimited = false;
  let limited = false;
  let exception = false;
  for (const clause of scopeClauses(sample)) {
    if (QUANTIFIER_EXCEPTION.test(clause) && hasGlobalMarker(clause)) {
      exception = true;
      continue;
    }
    for (const part of clause.split(/\b(?:as well as|and)\b/i)) {
      if (!hasGlobalMarker(part)) continue;
      if (QUANTIFIER_LIMIT.test(part)) limited = true;
      else unlimited = true;
    }
  }
  if (exception) return "exception";
  if (unlimited) return "unlimited";
  if (limited) return "limited";
  return "none";
}

/** A quantifier scope is an opt-out only when nothing limits it. */
function hasGlobalScope(text: string): boolean {
  return globalKind(text) === "unlimited";
}

/** maybe / might / probably sitting before the removal verb. */
function hedgeBeforeRemoval(text: string): boolean {
  const at = text.search(/\b(?:take|get|drop|remove|unsubscribe|stop)\b/i);
  if (at < 0) return false;
  return HEDGE_BEFORE.test(text.slice(0, at));
}

/** An occasion tied to the removal with for/on, or a named weekend, week, or discussed date. */
function occasionAttached(text: string): boolean {
  const sample = withoutWroteAside(text);
  if (/\b(?:this|next)\s+(?:weekend|week)\b/i.test(sample)) return true;
  if (/\bthat night\b/i.test(sample)) return true;
  if (/\bdates we discussed\b/i.test(sample)) return true;
  if (/\b(?:the|this|next)\s+season\b/i.test(sample)) return true;
  return new RegExp(`\\b(?:for|on)\\b[\\s\\S]{0,48}\\b(?:${WEEKDAY_WORD}|tonight|tomorrow|weekend|\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}[./-]\\d{1,2})\\b`, "i").test(sample);
}

/** The removal sentence itself names the night, not a later "that night is open". */
function scopedRemoval(text: string): boolean {
  return text.split(/(?<=[.!?])\s+|\n+/).some((sentence) => /\b(?:take|get|drop|remove|unsubscribe)\b/i.test(sentence) && occasionAttached(sentence));
}

/** An occasion on the removal clause. A date in a later clause or sentence is not one. A bare month is not one. */
function occasionAnywhere(text: string): boolean {
  const sample = scopeClauses(withoutWroteAside(text)).join(". ");
  if (!sample.trim()) return false;
  if (tailHasOccasionScope(sample) || scopedRemoval(sample)) return true;
  return new RegExp(`\\b(?:${MONTH_WORD})\\b[\\s,]*\\d{1,2}\\b`, "i").test(sample);
}

/**
 * Mailing-list removal. An occasion on the removal is a reschedule.
 * "Not booking" plus one night is for a person. Permanence has to sit on
 * the removal. The tail after "for" ends only at . ? ! or a newline.
 */
function mailingListVerdict(after: string, full: string): Exclude<TakeOffRead, "none"> {
  const sentence = firstSentence(after);
  const hope = HOPE_CLAUSE.test(full);
  const kind = globalKind(sentence.text);
  if (kind === "exception") return "ambiguous";
  if (forGoodIsPermanent(sentence.text) || permanentlyAttached(sentence.text) || venueIsClosing(full)) return "opt_out";
  // An unlimited quantifier is global. A limiter makes it one set of dates.
  if (kind === "unlimited" && !hope) return "opt_out";
  if (kind === "limited" && !hope) return "schedule";
  const tail = sentence.text.match(/\bfor\b([\s\S]*)$/i)?.[1];
  if (tail === undefined) return occasionAttached(sentence.text) ? (/\bnot\s+booking\b/i.test(full) ? "ambiguous" : "schedule") : "opt_out";
  const cleaned = stripListWords(tail);
  if (!cleaned) return "opt_out";
  if (temporaryTail(cleaned)) return "ambiguous";
  if (tailHasOccasionScope(tail)) {
    if (/\bnot\s+booking\b/i.test(full) || hope) return "ambiguous";
    return "schedule";
  }
  if (allowlistTail(cleaned)) {
    if (sentence.question || hope) return "ambiguous";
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
  // "Why not take us off" and "Don't not take us off" are not refusals.
  if (/\bwhy\s+not\s+$/i.test(clause)) return false;
  if (/\b(?:don't|do not|dont)\s+not\s+$/i.test(clause)) return false;
  if (GOVERNING_NEGATION.test(clause)) return true;
  return /\bnot\s+$/i.test(clause) && /^take\s+(?:us|me)\s+off\b/i.test(text.slice(index));
}

/**
 * A reversal after the removal, including the next sentence.
 * "Not kidding" and "no joking" stay serious. The same words before the removal do not.
 */
const REVERSAL_AFTER = /\b(?:just\s+kidding|ha\s*,?\s*kidding|lol\s+jk|just\s+joking|not\s+really|never\s+mind|scratch\s+that|actually\s*,?\s*keep\s+us|kidding|joking|jk)\b/i;

function reversalAfterRemoval(text: string): boolean {
  const at = text.search(/\b(?:take|get|drop|remove|unsubscribe|stop)\b/i);
  if (at < 0) return false;
  const after = text.slice(at).replace(/\b(?:not|no)(?:\s+just)?\s+(?:kidding|joking)\b/gi, " ");
  return REVERSAL_AFTER.test(after);
}

/** A later sentence takes the removal back, or escalates it to "for good". */
function removalReversal(text: string): "escalate" | "retract" | null {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
  let seenRemoval = false;
  for (const sentence of sentences) {
    const removes = /\b(?:take|get|drop)\b[\s\S]{0,48}\boff\b|\b(?:unsubscribe|opt[ -]out|stop (?:emailing|contacting|sending|mailing)|remove (?:me|us)|do not (?:contact|email)|don't (?:contact|email))\b/i.test(sentence);
    const endsForGood = forGoodIsPermanent(sentence);
    if (seenRemoval && removes && endsForGood) return "escalate";
    const later = sentence.replace(/\b(?:not|no)(?:\s+just)?\s+(?:kidding|joking)\b/gi, " ");
    if (seenRemoval && (REVERSAL_AFTER.test(later) || /\b(?:keep us on|on second thought|we(?:'d| would) love to)\b/i.test(later))) return "retract";
    if (seenRemoval && /\bactually\b/i.test(sentence) && /\b(?:just for|only for|keep us)\b/i.test(sentence)) return "retract";
    if (seenRemoval && isScopeCorrection(sentence)) return "retract";
    if (removes) seenRemoval = true;
  }
  return null;
}

const HEDGED_REMOVAL = /\b(?:it'?s |it is )?not that\b[\s\S]{0,120}\b(?:don't|do not|dont)\b|\b(?:can't|cannot|can not) say\b[\s\S]{0,120}\b(?:don't|do not|dont)\b|\b(?:don't|do not|dont) think\b|\bnot asking you to\b|\bnot sure you should\b/i;
const QUOTE_NAME_SKIP = new Set(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun", "we", "i", "us", "our", "my", "me", "the", "a", "an", "and", "at", "am", "pm", "day"]);
const NARROWING_WORD = /^(?:well|i meant|i mean|actually|only|just|no|for)(?:[,:]|\s)+/i;
const OCCASION_JOIN = /\s*(?:,|&|\/|\band\b|\bor\b|\bthrough\b|\bthru\b|\bto\b|[-–—])\s*/i;

/** One occasion, a list of them, or a range. "next week" is the same class as "this weekend". */
function isOccasionSpan(raw: string): boolean {
  const cleaned = stripListWords(raw);
  if (!cleaned) return false;
  if (/^(?:this|next)\s+week$/i.test(cleaned)) return true;
  const tokens = takeOffTokens(cleaned);
  if (tokens.length === 1 && (LIST_MONTH.has(tokens[0] ?? "") || /^(?:spring|summer|fall|autumn|winter|season)$/.test(tokens[0] ?? ""))) return true;
  if (tokens.length === 2 && (tokens[0] === "the" || tokens[0] === "this" || tokens[0] === "next") && (tokens[1] === "season" || LIST_MONTH.has(tokens[1] ?? "") || /^(?:spring|summer|fall|autumn|winter)$/.test(tokens[1] ?? ""))) return true;
  if (occasionGrammar(tokens)) return true;
  const parts = cleaned.split(OCCASION_JOIN).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2 || parts.join(" ") === cleaned) return /^\d{1,2}(?:st|nd|rd|th)?[-–—]\d{1,2}(?:st|nd|rd|th)?$/i.test(cleaned);
  return parts.every((part) => isOccasionSpan(part));
}

/** A later "no / only / just / I mean / actually" that names an occasion, and nothing else. */
function isScopeCorrection(sentence: string): boolean {
  let rest = sentence.replace(/[.!?]+$/g, "").replace(/(?:\s*,\s*|\s+)(?:thanks|thank you|please)\s*$/i, "").trim();
  if (!/^(?:well|no|only|just|i meant|i mean|actually)\b/i.test(rest)) return false;
  if (/\b(?:take|get|drop|unsubscribe|remove|stop)\b/i.test(rest)) return false;
  for (let pass = 0; pass < 8 && NARROWING_WORD.test(rest); pass += 1) rest = rest.replace(NARROWING_WORD, "").trim();
  return isOccasionSpan(rest);
}

/** A quote header names a date, an email, or a person. "On Friday we wrote" does not. */
function realQuoteHeader(span: string): boolean {
  if (/@/.test(span) || /\b(?:19|20)\d{2}\b/.test(span) || /\b\d{1,2}:\d{2}\b/.test(span)) return true;
  if (/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.test(span)) return true;
  const names = span.match(/\b[A-Z][a-zA-Z]+\b/g) ?? [];
  return names.some((word) => !QUOTE_NAME_SKIP.has(word.toLowerCase()));
}

/**
 * "On Dec 1 we wrote:" is the sender, including the ">" lines after it.
 * Those lines are their own earlier words. "You wrote" and a named person are not.
 */
function senderWroteNarration(header: string): boolean {
  return /\b(?:we|i)\s*$/i.test(header.trim());
}

/** A first-person "we/I wrote:" line. The text after the colon, if any, is theirs. */
function firstPersonWroteLine(line: string): { rest: string } | null {
  const wrote = /^(.*?)\bwrote:\s*(.*)$/i.exec(line.trim());
  if (!wrote || !senderWroteNarration((wrote[1] ?? "").replace(/^on\s+/i, ""))) return null;
  return { rest: (wrote[2] ?? "").trim() };
}

function lineEndsRealQuote(line: string, _following = ""): boolean {
  const wrote = /^(.+?)\s+wrote:$/i.exec(line.trim());
  if (!wrote) return false;
  const header = (wrote[1] ?? "").replace(/^on\s+/i, "");
  if (senderWroteNarration(header)) return false;
  return realQuoteHeader(header);
}

/** A line that starts quoted mail: a real "On … wrote:" header, or "On <date>" wrapped onto the next line. */
export function isQuotedReplyLine(line: string, next = ""): boolean {
  if (lineEndsRealQuote(line, next)) return true;
  return /^on\b/i.test(line.trim()) && lineEndsRealQuote(next, "");
}

function cutRealQuote(text: string): string {
  const forward = /(?:^|\s)(?:-{2,}\s*)?(?:Original Message|Begin forwarded message|Forwarded message)\b/i.exec(text);
  let end = forward?.index ?? text.length;
  for (const match of text.matchAll(/(?:^|\s)On\s+([\s\S]{0,300}?)\s+wrote:/gi)) {
    const at = match.index ?? 0;
    if (at >= end) continue;
    const rest = text.slice(at + match[0].length);
    const header = match[1] ?? "";
    if (senderWroteNarration(header)) continue;
    if (!realQuoteHeader(header)) continue;
    const trimmed = rest.replace(/^[ \t]+/, "");
    if (trimmed !== "" && !trimmed.startsWith(">") && !trimmed.startsWith("\n")) continue;
    end = at;
    break;
  }
  return text.slice(0, end);
}

function textHasRemoval(text: string): boolean {
  if (new RegExp(TAKE_OFF_SOURCE, "i").test(text) || new RegExp(OBJECT_OFF_SOURCE, "i").test(text)) return true;
  DIRECT_REMOVAL.lastIndex = 0;
  return DIRECT_REMOVAL.test(text);
}

/** A removal under a short "--" signature is not the sender's sentence, and it is not nothing. */
function shortSignatureRemoval(text: string): boolean {
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex((line) => /^-{2,}\s*$/.test(line.trim()));
  if (cut < 0) return false;
  const signature = lines.slice(cut + 1).map((line) => line.trim()).filter(Boolean);
  return signature.length > 0 && signature.length <= 6 && textHasRemoval(signature.join("\n"));
}

/** "Dana / Owner / Remove me from list?" is a signature question, not a list removal. */
function questionOnSignature(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
  const lineEnd = text.indexOf("\n", index);
  const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
  const mark = line.indexOf("?");
  if (mark < 0 || index - lineStart > mark) return false;
  const above = text.slice(0, lineStart).split(/\n/).map((row) => row.trim()).filter(Boolean);
  const labels: string[] = [];
  for (let cursor = above.length - 1; cursor >= 0 && labels.length < 4; cursor -= 1) {
    const row = above[cursor] ?? "";
    if (/[.!?]$/.test(row) || row.includes(":") || row.split(/\s+/).length > 4 || row.length > 40) break;
    labels.push(row);
  }
  // A name and a title. One short line, or a "Re:" subject, is not a signature.
  return labels.length >= 2;
}

/** "From:" is a header only when Sent, To, Subject, or Date follows within three lines. */
function fromLineIsHeader(line: string, following: readonly string[]): boolean {
  if (!/^from:/i.test(line.trim())) return false;
  return following.slice(0, 3).some((row) => /^(?:sent|date|subject|to):/i.test(row.trim()));
}

/** Band-pitch footer wording. It is not the venue asking to be removed. */
function pitchBoilerplateOnly(text: string): boolean {
  const stripped = text
    .replace(/\breply\s+(?:stop|unsubscribe|remove)\b/gi, " ")
    .replace(/\b(?:stop|unsubscribe|remove)\s+to\b/gi, " ")
    .replace(/\bto\s+unsubscribe\b/gi, " ")
    .replace(/\bwe will take you off\b/gi, " ");
  return !textHasRemoval(stripped);
}

/**
 * A removal under a From/Sent/Subject/To block, wherever that block sits.
 * Quoted ">" lines and "On … wrote:" are not this block. Pitch boilerplate is not a removal.
 */
function headerHiddenRemoval(text: string): boolean {
  const lines = text.split(/\r?\n/);
  const hidden: string[] = [];
  let collecting = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").trim();
    if (line.startsWith(">")) {
      collecting = false;
      continue;
    }
    if (isQuotedReplyLine(line, lines[index + 1] ?? "")) break;
    if (/^(?:sent|date|subject|to):/i.test(line) || fromLineIsHeader(line, lines.slice(index + 1))) {
      collecting = true;
      continue;
    }
    if (collecting && line) hidden.push(line);
  }
  const body = hidden.join("\n");
  if (!body.trim() || pitchBoilerplateOnly(body)) return false;
  return textHasRemoval(body);
}

/** Drop a real quoted reply, a forwarded block, and a signature. The sender's words only. */
export function ownWords(text: string): string {
  return authoredBody(cutRealQuote(text));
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
  const kind = globalKind(after);
  if (kind === "exception") return "ambiguous";
  if (kind === "unlimited" && !HOPE_CLAUSE.test(after)) return "opt_out";
  if (kind === "limited" && !HOPE_CLAUSE.test(after)) return "schedule";
  if (listed.some(scheduleToken)) return "schedule";
  return "ambiguous";
}

function spanVerdict(after: string, matched: string, full: string): Exclude<TakeOffRead, "none"> {
  if (mailingListAtStart(clauseTokens(after))) return mailingListVerdict(after, full);
  if (forGoodIsPermanent(firstSentence(after).text)) return "opt_out";
  return oneTakeOff(after, matched);
}

const SIGN_OFF_LINE = /^(?:thanks|thank you|best(?: regards)?|regards|cheers),$/i;
const SENT_FROM_DEVICE = /^sent from my\b/i;

/**
 * Sender text including a removal under a sign-off, a "--" line, or
 * "Sent from my iPhone". Real quotes and From/Sent headers still stop the scan.
 */
function removalScan(text: string): { sample: string; onlyAfterSignOff: boolean } {
  const source = cutRealQuote(text).split(/\r?\n/).map((line) => line.trim());
  const kept: string[] = [];
  let signed = false;
  let removalBefore = false;
  let removalAfter = false;
  let ownQuote = false;
  for (let index = 0; index < source.length; index += 1) {
    let line = source[index] ?? "";
    if (!line) continue;
    const own = firstPersonWroteLine(line);
    if (own) {
      ownQuote = true;
      line = own.rest;
      if (!line) continue;
    } else if (line.startsWith(">")) {
      if (!ownQuote) continue;
      line = line.replace(/^(?:>\s*)+/, "");
      if (!line) continue;
    } else {
      ownQuote = false;
    }
    if (fromLineIsHeader(line, source.slice(index + 1)) || /^(?:_{3,}|begin forwarded message:|(?:-+\s*)?(?:forwarded|original) message:?(?:\s*-+)?)$/i.test(line) || isQuotedReplyLine(line, source[index + 1] ?? "")) break;
    if (/^-{2,}\s*$/.test(line) || SENT_FROM_DEVICE.test(line)) {
      signed = true;
      continue;
    }
    // "Thanks," starts a signature only when a name follows it. "Please remove me." does not.
    if (SIGN_OFF_LINE.test(line) && nameLikeSignatureLine(followingLine(source, index))) {
      signed = true;
      continue;
    }
    if (textHasRemoval(line)) {
      if (signed) removalAfter = true;
      else removalBefore = true;
    }
    kept.push(line);
  }
  return { sample: kept.join("\n"), onlyAfterSignOff: removalAfter && !removalBefore };
}

/**
 * Opt-out only for a global removal or permanence on that removal.
 * A clean occasion is a reschedule. Anything mixed is for a person.
 */
/** 1–4 capitalized words and no verb: "Dana", "Example Booker". */
function nameLikeSignatureLine(line: string): boolean {
  const words = line.replace(/[.!,]+$/g, "").trim().split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > 4) return false;
  if (!words.every((word) => /^[A-Z][A-Za-z'.-]*$/.test(word))) return false;
  return !words.some((word) => /^(?:take|takes|get|gets|drop|drops|remove|removes|please|stop|unsubscribe|can|could|would|will|is|are|was|were|have|has|do|did|keep|let|make|need|needs)$/i.test(word));
}

function followingLine(lines: readonly string[], index: number): string {
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    const line = (lines[cursor] ?? "").trim();
    if (line && !line.startsWith(">")) return line;
  }
  return "";
}

function applyAsymmetric(verdict: TakeOffRead, sample: string): TakeOffRead {
  if (verdict === "none") return "none";
  const hope = HOPE_CLAUSE.test(sample);
  const hypothetical = HYPOTHETICAL_REMOVAL.test(sample);
  const hedge = HEDGED_REMOVAL.test(sample) || hedgeBeforeRemoval(sample);
  const permanent = removalIsPermanent(sample);
  const question = /\?/.test(sample);
  const kind = globalKind(sample);
  if (kind === "exception" || hypothetical || hedge) return "ambiguous";
  if (verdict === "opt_out" && question) return "ambiguous";
  // Permanence on the removal wins over a hope and over one named night.
  // A negated removal is already unclear; the word "unsubscribe" in it is not a second signal.
  // An unlimited quantifier wins over one named night. A limiter makes it one set of dates.
  // An already-unclear removal (a hold list, a guest list) stays unclear.
  if (permanent && verdict !== "ambiguous") return "opt_out";
  if (kind === "unlimited" && !hope) return verdict === "ambiguous" ? "ambiguous" : "opt_out";
  if (hope) return "ambiguous";
  if (kind === "limited" && verdict !== "ambiguous") return "schedule";
  if (verdict === "opt_out" && scopedRemoval(sample)) return "schedule";
  if (verdict === "opt_out" && occasionAnywhere(sample)) return "ambiguous";
  return verdict;
}

/**
 * How to treat a removal. One function for every reader. Opt-out phrases are
 * cheap, so the whole reply is scanned, including a short sign-off.
 */
export function readTakeOff(text: string): TakeOffRead {
  const scanned = removalScan(text);
  const sample = scanned.sample.normalize("NFKC").replace(/[‘’]/g, "'");
  const hiddenRemoval = headerHiddenRemoval(text);
  // A header block with nothing of the sender's own is not a decision.
  // A real removal inside that block still needs a person. Pitch boilerplate does not.
  if (!sample.trim()) return hiddenRemoval ? "ambiguous" : "none";
  const seen = new Set<number>();
  const verdicts: Array<Exclude<TakeOffRead, "none">> = [];
  let sawNegated = false;
  const consider = (index: number, verdict: Exclude<TakeOffRead, "none">) => {
    if (seen.has(index)) return;
    if (removalIsNegated(sample, index)) {
      sawNegated = true;
      return;
    }
    seen.add(index);
    verdicts.push(questionOnSignature(sample, index) ? "ambiguous" : verdict);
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
  for (const match of sample.matchAll(/(?:^|\n)\s*stop\s*[.!]?\s*(?=\n|$)/gi)) {
    consider(match.index ?? 0, "opt_out");
  }
  const reversal = removalReversal(sample);
  const softened = HOPE_CLAUSE.test(sample) || HYPOTHETICAL_REMOVAL.test(sample) || HEDGED_REMOVAL.test(sample) || hedgeBeforeRemoval(sample);
  if (reversal === "retract" || reversalAfterRemoval(sample) || HEDGED_REMOVAL.test(sample)) return "ambiguous";
  if (reversal === "escalate") return softened || scanned.onlyAfterSignOff ? "ambiguous" : "opt_out";
  let verdict: TakeOffRead;
  if (!verdicts.length) verdict = sawNegated || shortSignatureRemoval(text) ? "ambiguous" : "none";
  // One occasion, and nothing else, is a reschedule. A permanent removal
  // wins over an unclear second span. A mix of opt-out and reschedule stays
  // with a person. A live removal is never "none".
  else if (verdicts.every((item) => item === "schedule")) verdict = "schedule";
  else if (verdicts.some((item) => item === "opt_out") && verdicts.every((item) => item !== "schedule")) verdict = "opt_out";
  else verdict = "ambiguous";
  if (verdict === "none" && venueNamedShutdown(sample)) verdict = "opt_out";
  verdict = applyAsymmetric(verdict, sample);
  // A removal buried in a header, or one that only appears under a sign-off, is at least unclear.
  if (verdict !== "opt_out" && hiddenRemoval) return "ambiguous";
  if (scanned.onlyAfterSignOff && verdict !== "none") return "ambiguous";
  return verdict;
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

const mailBoundary = /^(?:-{2,}|_{3,}|sent from my .+|(?:sent|date|subject|to):.*|begin forwarded message:|(?:-+\s*)?(?:forwarded|original) message:?(?:\s*-+)?)$/i;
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
  let ownQuote = false;
  for (const [index, line] of source.entries()) {
    if (!line) continue;
    const own = firstPersonWroteLine(line);
    if (own) {
      ownQuote = true;
      if (own.rest) lines.push(own.rest);
      continue;
    }
    if (line.startsWith(">")) {
      if (ownQuote) {
        const stripped = line.replace(/^(?:>\s*)+/, "");
        if (stripped) lines.push(stripped);
      }
      continue;
    }
    ownQuote = false;
    if (fromLineIsHeader(line, source.slice(index + 1)) || mailBoundary.test(line) || isQuotedReplyLine(line, source[index + 1] ?? "") || (lines.length && signOff.test(line))) break;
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
  const autoResponse = /^\s*auto(?:matic)?[- ]?(?:reply|response)\s*:/i.test(content) || /(?:^|[.!]\s+)this is an? (?:auto(?:matic)?[- ]?(?:reply|response))/i.test(content);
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
  const readable = dropReaderInstructions(authored.normalize("NFKC").replace(/[‘’]/g, "'"));
  // The shared decision sees the reversal. Stripping "Ha, kidding" first would
  // leave the removal and the readers would not agree.
  const full = dropTakenBackClaims(readable);
  const removal = readTakeOff([header, readable].filter(Boolean).join("\n"));
  const takenBack = readTakeOff([header, full].filter(Boolean).join("\n"));
  // A removal that is not a clean opt-out is for a person. It is not a question and not a date offer.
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
  if (removal === "opt_out") return result("opt_out", 1);
  // A reversal that erases the removal leaves the rest of the mail (a later night
  // can still be an offer). A removal that survives the joke stays with a person.
  if (removal === "ambiguous" && takenBack !== "none") return result("unknown", 0.4);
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
      return `Target venue capacity: ${targetCapacityMin}-${targetCapacityMax}`;
    }
    return null;
  });
  return answers.length && answers.every(Boolean) ? [...new Set(answers)].join("\n") : null;
}
