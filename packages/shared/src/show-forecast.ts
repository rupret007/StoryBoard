/**
 * Show economics forecaster v1: a low / likely / high range for paid draw and
 * band take-home, worked out only from the band's own comparable past shows.
 *
 * Internal and read-only. The repo-wide rule is `forecast: false` (goals, plan
 * health, drafts, sends). This module is the one narrow exception, named by
 * SHOW_FORECAST_POLICY. Its text and numbers never go into any outbound draft,
 * pitch, counter, email, campaign or manager text; `assertNoShowForecastText`
 * guards the draft builders.
 *
 * Pure and deterministic: no clock, no randomness, inputs sorted before use.
 * Dates are band-local calendar days (YYYY-MM-DD) worked out by the caller.
 */

/** Fewer comparable past shows than this gives no forecast at all. */
export const SHOW_FORECAST_MIN_COMPARABLES = 3;
/** The most comparables one forecast uses (best matches first). */
export const SHOW_FORECAST_MAX_COMPARABLES = 12;
/**
 * Below this many values a range is widened to the lowest and highest
 * comparable, and the card says the sample is small. In simulation the
 * 10th-90th percentile range held the next show only about 42% of the time
 * at n = 3 (63% at n = 7); lowest to highest holds it (n - 1) / (n + 1) of
 * the time, 50% at n = 3 and 75% at n = 7.
 */
export const SHOW_FORECAST_SMALL_SAMPLE = 8;

/** The only place forecast data is allowed. Everything else keeps `forecast: false`. */
export const SHOW_FORECAST_POLICY = {
  policyVersion: "show_forecast_internal_v1",
  surface: "internal_read_only",
  outbound: false
} as const;

/**
 * Whether forecast text may go into outbound drafts. The guards call this on
 * every check, so they follow the policy object as it is at that moment.
 * Anything other than an explicit `true` keeps forecasts out.
 */
export function showForecastOutboundAllowed(policy: { readonly outbound: unknown } = SHOW_FORECAST_POLICY): boolean {
  return policy.outbound === true;
}

/** Forecaster copy. The outbound guard matches these exact phrases. */
export const SHOW_FORECAST_COPY = {
  heading: "Show forecast",
  notEnough: "Not enough past shows to forecast yet",
  draw: "Forecast paid draw",
  bandNet: "Forecast band take-home",
  scale: "low / likely / high",
  basis: "comparable past shows",
  rough: "Rough estimate",
  smallSample: "Few past shows, so the real result can easily land outside this range."
} as const;

export type ShowForecastPastShow = {
  id: string;
  artistId: string;
  /** Band-local show day, YYYY-MM-DD. */
  date: string;
  venueId: string | null;
  venueArtistId: string | null;
  capacity: number | null;
  /** Paid attendance recorded after the show. */
  attendance: number | null;
  settlement: {
    artistId: string;
    status: string;
    currency: string;
    /** Gross minus recorded band expenses. Can be negative. */
    netMinor: number;
    doorGrossMinor: number | null;
  } | null;
};

export type ShowForecastTarget = {
  artistId: string;
  /** Band-local show day, YYYY-MM-DD, when known. */
  date: string | null;
  venueId: string | null;
  capacity: number | null;
  currency: string | null;
  ticketPriceMinor: number | null;
  /** Past shows with this id are left out (the offer's own show). */
  excludeShowId?: string | null;
};

export type ShowForecastRange = { low: number; likely: number; high: number; n: number };

export type ShowForecastComparable = {
  /** Season and year, e.g. "Fall 2025" or "Winter 2025-26". Never the exact date. */
  when: string;
  night: "weekend" | "weeknight";
  room: "same venue" | "other venue";
  capacity: string;
};

export type ShowForecast =
  | { policy: typeof SHOW_FORECAST_POLICY.policyVersion; status: "not_enough"; comparables: number; minimum: number; message: string }
  | {
    policy: typeof SHOW_FORECAST_POLICY.policyVersion;
    status: "ready";
    method: string;
    currency: string | null;
    draw: ShowForecastRange | null;
    bandNet: ShowForecastRange | null;
    comparables: ShowForecastComparable[];
  };

const SEASONS = ["Winter", "Winter", "Spring", "Spring", "Spring", "Summer", "Summer", "Summer", "Fall", "Fall", "Fall", "Winter"] as const;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(date: string | null) {
  const match = date ? DAY.exec(date) : null;
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/**
 * "Spring 2026", or for winter the span it crosses: December 2026 and
 * January 2027 are both "Winter 2026-27".
 */
export function showForecastSeasonLabel(year: number, month: number) {
  const season = SEASONS[month - 1];
  if (season !== "Winter") return `${season} ${year}`;
  const start = month === 12 ? year : year - 1;
  return `Winter ${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** Friday and Saturday nights. */
const weekend = (weekday: number) => weekday === 5 || weekday === 6;

function capacityBucket(capacity: number | null) {
  if (!capacity || capacity <= 0) return "capacity not recorded";
  if (capacity < 100) return "under 100";
  if (capacity < 250) return "100-249";
  if (capacity < 500) return "250-499";
  if (capacity < 1000) return "500-999";
  return "1,000+";
}

/**
 * Quantile by linear interpolation between closest ranks (Hyndman-Fan type 7,
 * the same as Excel PERCENTILE.INC): h = (n - 1) * p, value = x[floor h] +
 * (h - floor h) * (x[floor h + 1] - x[floor h]). Rounded to a whole number.
 */
export function showForecastQuantile(values: readonly number[], p: number): number {
  if (!values.length) throw new RangeError("A quantile needs at least one value.");
  if (!(p >= 0 && p <= 1)) throw new RangeError("p must be between 0 and 1.");
  const sorted = [...values].sort((a, b) => a - b);
  const h = (sorted.length - 1) * p;
  const lower = Math.floor(h);
  const upper = Math.min(lower + 1, sorted.length - 1);
  return Math.round(sorted[lower]! + (h - lower) * (sorted[upper]! - sorted[lower]!));
}

function range(values: number[]): ShowForecastRange | null {
  if (values.length < SHOW_FORECAST_MIN_COMPARABLES) return null;
  const outer = values.length < SHOW_FORECAST_SMALL_SAMPLE ? [0, 1] : [0.1, 0.9];
  return { low: showForecastQuantile(values, outer[0]!), likely: showForecastQuantile(values, 0.5), high: showForecastQuantile(values, outer[1]!), n: values.length };
}

const count = (value: number | null): value is number => value !== null && Number.isSafeInteger(value) && value >= 0;

/** Low / likely / high from the band's own comparable past shows, or "not enough" with the count. */
export function showForecast(target: ShowForecastTarget, history: readonly ShowForecastPastShow[]): ShowForecast {
  const targetDay = parts(target.date);
  const currency = target.currency?.toUpperCase() ?? null;
  const targetCapacity = target.capacity && target.capacity > 0 ? target.capacity : null;
  const scored = history.flatMap((show) => {
    // Band separation: every part of the record must belong to the same band.
    if (show.artistId !== target.artistId || (show.venueArtistId !== null && show.venueArtistId !== target.artistId)) return [];
    if (show.settlement && show.settlement.artistId !== target.artistId) return [];
    if (target.excludeShowId && show.id === target.excludeShowId) return [];
    const day = parts(show.date);
    if (!day) return [];
    const capacity = show.capacity && show.capacity > 0 ? show.capacity : null;
    if (targetCapacity && capacity && (capacity < targetCapacity / 2 || capacity > targetCapacity * 2)) return [];
    const settled = show.settlement?.status === "finalized" && Number.isSafeInteger(show.settlement.netMinor) ? show.settlement : null;
    const net = settled && currency && settled.currency.toUpperCase() === currency ? settled.netMinor : null;
    const attendance = count(show.attendance) ? show.attendance : null;
    if (attendance === null && net === null) return [];
    const sameVenue = Boolean(target.venueId && show.venueId === target.venueId);
    let score = sameVenue ? 3 : 0;
    if (targetDay && weekend(targetDay.weekday) === weekend(day.weekday)) score += 1;
    if (targetDay && SEASONS[targetDay.month - 1] === SEASONS[day.month - 1]) score += 1;
    const door = settled && count(settled.doorGrossMinor) ? settled.doorGrossMinor : null;
    if (count(target.ticketPriceMinor) && target.ticketPriceMinor > 0 && door !== null && attendance) {
      const implied = door / attendance;
      if (Math.abs(implied - target.ticketPriceMinor) <= target.ticketPriceMinor * 0.3) score += 1;
    }
    return [{ show, day, capacity, attendance, net, sameVenue, score }];
  });
  scored.sort((a, b) => b.score - a.score || b.show.date.localeCompare(a.show.date) || a.show.id.localeCompare(b.show.id));
  const used = scored.slice(0, SHOW_FORECAST_MAX_COMPARABLES);
  const draw = range(used.flatMap((row) => row.attendance ?? []));
  const bandNet = range(used.flatMap((row) => row.net ?? []));
  if (!draw && !bandNet) {
    return {
      policy: SHOW_FORECAST_POLICY.policyVersion, status: "not_enough", comparables: used.length,
      minimum: SHOW_FORECAST_MIN_COMPARABLES, message: SHOW_FORECAST_COPY.notEnough
    };
  }
  return {
    policy: SHOW_FORECAST_POLICY.policyVersion,
    status: "ready",
    method: `10th, 50th and 90th percentile of the band's own comparable past shows (linear interpolation); with fewer than ${SHOW_FORECAST_SMALL_SAMPLE}, the lowest, middle and highest.`,
    currency: bandNet ? currency : null,
    draw,
    bandNet,
    comparables: used.map(({ day, capacity, sameVenue }) => ({
      when: showForecastSeasonLabel(day.year, day.month),
      night: weekend(day.weekday) ? "weekend" : "weeknight",
      room: sameVenue ? "same venue" : "other venue",
      capacity: capacityBucket(capacity)
    }))
  };
}

const escape = (phrase: string) => phrase.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/\s+/g, "\\s+");
/** `basis` is left out: a band could write "comparable past shows" in its own pitch. */
export const SHOW_FORECAST_GUARDED_PHRASES = [
  SHOW_FORECAST_COPY.heading, SHOW_FORECAST_COPY.notEnough, SHOW_FORECAST_COPY.draw, SHOW_FORECAST_COPY.bandNet, SHOW_FORECAST_COPY.scale
] as const;
const LEAK_PATTERNS: readonly RegExp[] = [
  ...SHOW_FORECAST_GUARDED_PHRASES.map((phrase) => new RegExp(escape(phrase), "i")),
  new RegExp(escape(SHOW_FORECAST_POLICY.policyVersion), "i")
];

/** Zero-width, soft hyphen, word joiner, BOM, Mongolian vowel separator, and bidi controls. */
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0]/gu;
/** Common Cyrillic, Greek and Latin-extended look-alikes of the Latin letters in the guarded phrases. */
const CONFUSABLES: Readonly<Record<string, string>> = {
  "а": "a", "в": "b", "е": "e", "ё": "e", "һ": "h", "і": "i", "ї": "i", "ј": "j", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p",
  "с": "c", "т": "t", "у": "y", "х": "x", "ѕ": "s", "ԁ": "d", "ԛ": "q", "ԝ": "w", "ӏ": "l", "ɡ": "g", "ı": "i", "ȷ": "j", "ɩ": "i",
  "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "ω": "w",
  "А": "A", "В": "B", "Е": "E", "Ё": "E", "Һ": "H", "І": "I", "Ј": "J", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C",
  "Т": "T", "Х": "X", "Ѕ": "S", "Ԁ": "D", "Ӏ": "l", "Α": "A", "Β": "B", "Ε": "E", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N",
  "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X", "Ζ": "Z"
};
const CONFUSABLE = new RegExp(`[${Object.keys(CONFUSABLES).join("")}]`, "gu");
/** Hyphens and dashes (for "take-home") and slashes (for "low / likely / high"). */
const DASHES = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/gu;
const SLASHES = /[\u2044\u2215\u29F8\uFF0F]/gu;

/**
 * Folds text before matching: NFKC (full-width and styled letters), accents
 * dropped, invisible and bidi characters removed, common look-alike letters,
 * dashes and slashes mapped to plain ASCII, then NFKC again.
 */
export function normalizeShowForecastText(text: string) {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(INVISIBLE, "")
    .replace(CONFUSABLE, (char) => CONFUSABLES[char] ?? char)
    .replace(DASHES, "-")
    .replace(SLASHES, "/")
    .normalize("NFKC");
}

/**
 * Forecaster phrases found in outbound text. Empty means the text is clean.
 *
 * This is a tripwire, not the guard. It catches the forecaster's own copy if
 * it is pasted or templated into a draft, including disguised with Unicode
 * tricks, but it cannot catch every rewording and it never sees numbers. The
 * real guard is structural: the forecast is never an input to any draft
 * builder, is not part of the offer evaluation, and lives only on the
 * internal read-only view.
 */
export function showForecastTextLeaks(text: string): string[] {
  const folded = normalizeShowForecastText(text);
  return LEAK_PATTERNS.flatMap((pattern) => pattern.exec(folded)?.[0] ?? []);
}

/**
 * Throws when outbound text carries forecaster copy, unless
 * SHOW_FORECAST_POLICY allows outbound forecasts (it does not). Drafts and
 * sends never carry a forecast.
 */
export function assertNoShowForecastText(...texts: (string | null | undefined)[]) {
  if (showForecastOutboundAllowed()) return;
  for (const text of texts) {
    if (text && showForecastTextLeaks(text).length) throw new Error("Forecasts are internal only and cannot go into a draft.");
  }
}
