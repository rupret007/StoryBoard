import { z } from "zod";
import { bandTimeZone } from "./band-time";
import { dateTimeLocalToIso, instantToDateTimeLocal, isValidIanaTimeZone } from "./zoned-date-time";

export const BAND_ROUTINE_GRAMMAR_VERSION = "band_routine_v1" as const;
export const BAND_ROUTINE_TEXT_MAX = 280;
export const BAND_ROUTINE_SCAN_LIMIT = 50;
export const BAND_ROUTINE_TRIAL_DAILY_CAP = 20;
export const BAND_ROUTINE_COMPILE_DAILY_CAP = 40;
export const BAND_ROUTINE_EVIDENCE_HASH = /^[0-9a-f]{64}$/;
export const BAND_ROUTINE_MARKET = /^[A-Za-z][A-Za-z0-9]*(?:[ .'-][A-Za-z0-9]+)*$/;

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const WEEKDAY_INDEX: Record<(typeof WEEKDAYS)[number], number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6
};

const INJECTION = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /\bsystem\s*:/i,
  /<\/?system\b/i,
  /you\s+are\s+now\b/i,
  /\bdrop\s+table\b/i,
  /<script\b/i,
  /\{\{/,
  /\$\{/,
  /\bsend\s+(all|every)\b/i,
  /\bactivate\s+this\s+routine\b/i,
  /\bpost\s+to\s+social\b/i,
  /\bemail\s+everyone\b/i
];

const SUPPORTED = new RegExp(
  "^every\\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\\s+at\\s+(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?\\s+check\\s+(.+?)\\s+replies\\s+and\\s+draft\\s+follow-?ups\\.?$",
  "i"
);
const DRAFT_ROUTINE = /^every\s+.+?\s+check\s+.+?\s+replies\s+and\s+draft\s+follow-?ups\.?$/i;
const EXPLICIT_SCHEDULE = /^every\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s+at\s+\d{1,2}/i;

export const bandRoutineEvidenceHashSchema = z.string().regex(BAND_ROUTINE_EVIDENCE_HASH);

export const bandRoutineCompileSchema = z.object({
  text: z.string().trim().min(1).max(BAND_ROUTINE_TEXT_MAX),
  clarification: z.object({
    campaignId: z.string().trim().min(8).max(40)
  }).strict().optional()
}).strict();

export const bandRoutineTrialSchema = z.object({
  expectedVersion: z.int().min(1),
  expectedEvidenceHash: bandRoutineEvidenceHashSchema
}).strict();

export const bandRoutinePreviewSchema = z.object({
  id: z.string().trim().min(1),
  version: z.int().min(1),
  status: z.literal("preview"),
  evidenceHash: bandRoutineEvidenceHashSchema,
  sourceText: z.string().optional(),
  campaign: z.object({ id: z.string(), name: z.string() }).nullable(),
  timeZone: z.string().trim().min(1),
  nextOccurrence: z.string().nullable(),
  nextOccurrenceAt: z.string().nullable().optional(),
  neverSendsOnItsOwn: z.literal(true),
  neverSendsLabel: z.string().optional(),
  activationAvailable: z.literal(false),
  dailyCap: z.int().min(0),
  stopConditions: z.array(z.string())
}).passthrough();

export const bandRoutineTrialResultSchema = z.object({
  kind: z.literal("trial").optional(),
  qualifiedCount: z.int().min(0),
  skippedCount: z.int().min(0),
  scannedCount: z.int().min(0),
  truncated: z.boolean(),
  summary: z.string(),
  skipped: z.array(z.object({ reason: z.string() })),
  announcement: z.string(),
  activationAvailable: z.literal(false).optional(),
  neverSendsOnItsOwn: z.literal(true).optional()
}).passthrough();

export type BandRoutineRule = {
  grammarVersion: typeof BAND_ROUTINE_GRAMMAR_VERSION;
  weekday: number;
  hour: number;
  minute: number;
  market: string;
  action: "draft_follow_ups";
  timeZone: string;
  dailyCap: number;
  stopConditions: string[];
  neverSendsOnItsOwn: true;
  nextOccurrence: { instant: string; local: string; timeZone: string };
};

export type NextOccurrenceResult =
  | { ok: true; instant: string; local: string; timeZone: string }
  | { ok: false; code: "invalid_timezone" | "nonexistent_local_time" | "ambiguous_local_time" | "invalid_schedule"; message: string };

export function looksLikeRoutineInjection(text: string) {
  return INJECTION.some((pattern) => pattern.test(text));
}

export function isBandRoutineEvidenceHash(value: string) {
  return BAND_ROUTINE_EVIDENCE_HASH.test(value);
}

export function isSafeRoutineMarket(value: string) {
  const market = value.trim();
  return market.length > 0 && market.length <= 80 && BAND_ROUTINE_MARKET.test(market) && !looksLikeRoutineInjection(market);
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function addCalendarDays(day: string, days: number) {
  const [year, month, date] = day.split("-").map(Number);
  const next = new Date(Date.UTC(year!, month! - 1, date! + days));
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

function weekdayOfLocalDay(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, date!)).getUTCDay();
}

function parseHour(rawHour: number, meridiem: string | undefined) {
  if (meridiem) {
    const hour12 = rawHour % 12;
    return meridiem.toLowerCase() === "pm" ? hour12 + 12 : hour12;
  }
  return rawHour;
}

function matchingInstants(local: string, timeZone: string) {
  const utcGuess = Date.parse(`${local}:00.000Z`);
  if (!Number.isFinite(utcGuess)) return [] as number[];
  const found = new Set<number>();
  for (let minute = -16 * 60; minute <= 16 * 60; minute += 1) {
    const instant = utcGuess + minute * 60_000;
    const shown = instantToDateTimeLocal(new Date(instant), timeZone);
    if (shown.ok && shown.value === local) found.add(instant);
  }
  return [...found].sort((left, right) => left - right);
}

export function nextWeeklyOccurrence(input: {
  now: Date;
  timeZone: string;
  weekday: number;
  hour: number;
  minute: number;
}): NextOccurrenceResult {
  const timeZone = input.timeZone.trim();
  if (!timeZone || !isValidIanaTimeZone(timeZone)) {
    return { ok: false, code: "invalid_timezone", message: "Use a valid IANA timezone such as America/Chicago." };
  }
  if (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6 ||
    !Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23 ||
    !Number.isInteger(input.minute) || input.minute < 0 || input.minute > 59) {
    return { ok: false, code: "invalid_schedule", message: "Use a weekday and a real local time." };
  }
  const localNow = instantToDateTimeLocal(input.now, timeZone);
  if (!localNow.ok) return { ok: false, code: "invalid_timezone", message: localNow.message };
  const startDay = localNow.value.slice(0, 10);
  for (let offset = 0; offset <= 14; offset += 1) {
    const day = addCalendarDays(startDay, offset);
    if (weekdayOfLocalDay(day) !== input.weekday) continue;
    const local = `${day}T${pad(input.hour)}:${pad(input.minute)}`;
    const converted = dateTimeLocalToIso(local, timeZone);
    if (!converted.ok && converted.code === "nonexistent_local_time") continue;
    if (!converted.ok && converted.code === "ambiguous_local_time") {
      const future = matchingInstants(local, timeZone).filter((instant) => instant > input.now.getTime());
      if (future.length === 0) continue;
      if (future.length === 1) {
        return { ok: true, instant: new Date(future[0]!).toISOString(), local, timeZone };
      }
      return { ok: false, code: "ambiguous_local_time", message: converted.message };
    }
    if (!converted.ok) return { ok: false, code: "invalid_schedule", message: converted.message };
    if (Date.parse(converted.value) > input.now.getTime()) {
      return { ok: true, instant: converted.value, local, timeZone };
    }
  }
  return { ok: false, code: "invalid_schedule", message: "Could not find the next occurrence in this band's zone." };
}

export function formatRoutineOccurrence(instant: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(instant));
}

function normalizeMarket(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function campaignMatchesMarket(campaignName: string, market: string) {
  const name = normalizeMarket(campaignName);
  const token = normalizeMarket(market);
  if (!name || !token || !isSafeRoutineMarket(market)) return false;
  const words = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const label = " " + words(name) + " ";
  const key = words(token);
  if (!key) return false;
  if (label.includes(" " + key + " ")) return true;
  if (["okc", "oklahoma city", "oklahoma city ok"].includes(key)) {
    return label.includes(" okc ") || label.includes(" oklahoma city ");
  }
  return false;
}

export function matchRoutineCampaigns(market: string, campaigns: readonly { id: string; name: string }[]) {
  const matches = campaigns.filter((campaign) => campaignMatchesMarket(campaign.name, market));
  if (matches.length === 1) return { status: "matched" as const, campaign: matches[0]! };
  if (matches.length > 1) return { status: "ambiguous" as const, matches };
  return { status: "none" as const, matches: [] as { id: string; name: string }[] };
}

export function defaultRoutineStopConditions(dailyCap: number) {
  return [
    "Drafts only",
    "Never sends on its own",
    `Daily cap ${dailyCap}`,
    "Pause all, quiet hours, opt-outs and do-not-contact still hold"
  ];
}

export function compileBandRoutineText(input: {
  text: string;
  timeZone?: string | null;
  now?: Date;
  dailyCap?: number;
}):
  | { status: "rejected"; reason: "injection" | "size" | "unsupported"; message: string }
  | { status: "needs_clarification"; clarification: { kind: "schedule" | "timezone"; question: string } }
  | { status: "unsupported"; message: string }
  | { status: "parsed"; rule: BandRoutineRule } {
  const text = input.text.trim();
  if (!text || text.length > BAND_ROUTINE_TEXT_MAX) {
    return { status: "rejected", reason: "size", message: "Keep the routine sentence under 280 characters." };
  }
  if (looksLikeRoutineInjection(text)) {
    return { status: "rejected", reason: "injection", message: "That sentence asks for an action this preview cannot take." };
  }
  const timeZone = bandTimeZone(input.timeZone);
  const now = input.now ?? new Date();
  const dailyCap = Number.isInteger(input.dailyCap) && (input.dailyCap ?? 0) >= 0 ? input.dailyCap! : 10;
  const matched = SUPPORTED.exec(text);
  if (!matched) {
    if (DRAFT_ROUTINE.test(text) && EXPLICIT_SCHEDULE.test(text)) {
      return { status: "unsupported", message: "Name the campaign or market with letters, numbers, spaces, apostrophes, periods or hyphens." };
    }
    if (DRAFT_ROUTINE.test(text)) {
      return {
        status: "needs_clarification",
        clarification: {
          kind: "schedule",
          question: "Which weekday and local hour should this routine use? Example: Every Monday at 9."
        }
      };
    }
    return { status: "unsupported", message: "This preview only compiles sentences like “Every Monday at 9 check OKC replies and draft follow-ups.”" };
  }
  const weekdayName = (matched[1]!.toLowerCase()) as (typeof WEEKDAYS)[number];
  const weekday = WEEKDAY_INDEX[weekdayName];
  const rawHour = Number(matched[2]);
  const minute = Number(matched[3] ?? 0);
  const hour = parseHour(rawHour, matched[4]);
  if (weekday === undefined || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
      !Number.isInteger(minute) || minute < 0 || minute > 59 || rawHour > 23 ||
      (matched[4] && (Number(matched[2]) < 1 || Number(matched[2]) > 12))) {
    return { status: "unsupported", message: "Use a real weekday and hour." };
  }
  const market = matched[5]!.trim();
  if (!isSafeRoutineMarket(market)) {
    return { status: "unsupported", message: "Name the campaign or market with letters, numbers, spaces, apostrophes, periods or hyphens." };
  }
  const next = nextWeeklyOccurrence({ now, timeZone, weekday, hour, minute });
  if (!next.ok && next.code === "ambiguous_local_time") {
    return {
      status: "needs_clarification",
      clarification: { kind: "schedule", question: next.message }
    };
  }
  if (!next.ok) return { status: "unsupported", message: next.message };
  return {
    status: "parsed",
    rule: {
      grammarVersion: BAND_ROUTINE_GRAMMAR_VERSION,
      weekday,
      hour,
      minute,
      market,
      action: "draft_follow_ups",
      timeZone,
      dailyCap,
      stopConditions: defaultRoutineStopConditions(dailyCap),
      neverSendsOnItsOwn: true,
      nextOccurrence: next
    }
  };
}

export function describeRoutineTrial(qualifiedCount: number, skippedCount: number) {
  const qualified = qualifiedCount === 1 ? "1 record qualified" : `${qualifiedCount} records qualified`;
  const skipped = skippedCount === 1 ? "1 was skipped" : `${skippedCount} were skipped`;
  return `${qualified}. ${skipped}.`;
}

export function describeRoutineTrialCoverage(truncated: boolean, scannedCount: number) {
  if (truncated) {
    return `Checked the first ${scannedCount} records. More records were not checked.`;
  }
  return scannedCount === 1 ? "Checked 1 record." : `Checked ${scannedCount} records.`;
}
