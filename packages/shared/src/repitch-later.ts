/**
 * "Try us again in the spring": a soft no with a time to come back. Read into a
 * re-pitch day so the booking moves to nurture instead of being dropped.
 * Pure and deterministic; the received day is the band-local day the reply came.
 * Nothing here schedules a send: a re-pitch is still a draft a person approves.
 */
import { bandAddDays, bandDayLabel } from "./band-time";

export type RepitchLater = {
  /** The words that set the date, lowercased, e.g. "in the spring". */
  phrase: string;
  /** First band-local day to pitch again, YYYY-MM-DD, always after the received day. */
  repitchOn: string;
};

/** Generic "later" with no season or month: come back after this many days. */
export const REPITCH_LATER_DEFAULT_DAYS = 60;
export const REPITCH_NEXT_SEASON_DAYS = 90;

const SEASON_START: Record<string, number> = { spring: 3, summer: 6, fall: 9, autumn: 9, winter: 12 };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMBER_WORDS: Record<string, number> = { a: 1, one: 1, two: 2, couple: 2, three: 3, few: 3, four: 4, six: 6 };

const SEASON = /\b(in|for|during|around|by|next|this|come|until|after)\s+(?:the\s+)?(?:early\s+|late\s+)?(spring|summer|fall|autumn|winter)\b/gi;
/** "Full this winter" or "booked during the summer" says when they are busy, not when to come back. */
const BUSY_BEFORE = /\b(?:full|booked|busy|packed|slammed|closed|no\s+(?:room|openings|dates))\b(?:(?!\b(?:try|reach|ask|check|circle|hit|contact|email|ping)\b)[^.!?\n,;]){0,20}$/i;
const NEXT_SEASON = /\bnext\s+season\b/i;
const NEW_YEAR = /\b(?:in|after|around|until)\s+(?:the\s+)?(?:new\s+year|holidays)\b|\bnext\s+year\b/i;
const MONTH = /\b(?:in|after|around|until|come|by)\s+(?:early\s+|late\s+|mid-?)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?!\s+\d)/i;
const IN_SPAN = /\bin\s+(?:about\s+|another\s+)?(?:a\s+)?(couple|few|one|two|three|four|six|\d{1,2}|a)\s*(?:of\s+)?(weeks?|months?)\b/i;
const LATER_THIS_YEAR = /\blater\s+(?:this|in\s+the)\s+year\b/i;
const LATER = /\b(?:try|check|reach\s+out|circle\s+back|ask|hit\s+us\s+up|get\s+back\s+to\s+us|follow\s+up|touch\s+base)\b[^.!?\n]{0,30}\b(?:later|down\s+the\s+road|another\s+time|in\s+a\s+bit)\b|\bmaybe\s+(?:later|another\s+time|down\s+the\s+road)\b/i;

function monthStartAfter(today: string, month: number) {
  const year = Number(today.slice(0, 4));
  const start = (y: number) => `${y}-${String(month).padStart(2, "0")}-01`;
  return start(year) > today ? start(year) : start(year + 1);
}

function addMonths(today: string, months: number) {
  const date = new Date(`${today}T12:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date.toISOString().slice(0, 10);
}

/** The re-pitch day a reply asks for, or null when it does not ask to be contacted later. */
export function readRepitchLater(text: string, receivedOn: string): RepitchLater | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) return null;
  const body = text.normalize("NFKC").replace(/[‘’]/g, "'");
  const found = (match: { 0: string } | null | undefined, repitchOn: string | null): RepitchLater | null =>
    match && repitchOn && repitchOn > receivedOn ? { phrase: match[0].trim().toLowerCase().replace(/\s+/g, " "), repitchOn } : null;

  const seasons = [...body.matchAll(SEASON)];
  const season = seasons.filter((match) => !BUSY_BEFORE.test(body.slice(0, match.index))).at(-1);
  if (season) return found(season, monthStartAfter(receivedOn, SEASON_START[season[2]!.toLowerCase()]!));
  const month = MONTH.exec(body);
  if (month) return found(month, monthStartAfter(receivedOn, MONTHS.indexOf(month[1]!.slice(0, 3).toLowerCase()) + 1));
  const newYear = NEW_YEAR.exec(body);
  if (newYear) return found(newYear, `${Number(receivedOn.slice(0, 4)) + 1}-01-05`);
  const nextSeason = NEXT_SEASON.exec(body);
  if (nextSeason) return found(nextSeason, bandAddDays(receivedOn, REPITCH_NEXT_SEASON_DAYS));
  const span = IN_SPAN.exec(body);
  if (span) {
    const raw = span[1]!.toLowerCase();
    const count = NUMBER_WORDS[raw] ?? Number(raw);
    if (count > 0 && count <= 24) {
      return found(span, span[2]!.toLowerCase().startsWith("week") ? bandAddDays(receivedOn, count * 7) : addMonths(receivedOn, count));
    }
  }
  const laterThisYear = LATER_THIS_YEAR.exec(body);
  if (laterThisYear) return found(laterThisYear, bandAddDays(receivedOn, REPITCH_NEXT_SEASON_DAYS));
  const later = LATER.exec(body);
  if (later) return found(later, bandAddDays(receivedOn, REPITCH_LATER_DEFAULT_DAYS));
  return null;
}

export function repitchLaterCopy(later: RepitchLater) {
  return `They passed for now but asked to hear from you later (“${later.phrase}”). Re-pitch on ${bandDayLabel(later.repitchOn)}; the booking moves to nurture, not drop.`;
}
