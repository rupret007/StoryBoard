import { bandToday } from "./booking-holds";
import { instantToDateTimeLocal, isValidIanaTimeZone } from "./zoned-date-time";

const DAY_MS = 86_400_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const RECORDED_CALENDAR_DAY = /T(?:12:00:00|00:00:00)(?:\.000)?Z$/;

export const OFFER_TIMEZONE_UNCERTAIN =
  "The show time has no timezone, so it wasn't called a weeknight or checked against preferred nights.";
export const OFFER_DATE_UNCERTAIN =
  "The band timezone isn't set, so a date this close to today wasn't marked past or current.";

/** First valid IANA zone. Missing and invalid zones stay unknown instead of becoming Central. */
export function knownIanaTimeZone(value: string | null | undefined) {
  const zone = value?.trim();
  return zone && isValidIanaTimeZone(zone) ? zone : null;
}

function shiftDay(day: string, delta: number) {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Calendar day for an offer or show instant.
 * Date-only values and dates stored at noon or midnight UTC stay on that recorded day.
 * A real clock time uses the event or band zone. With neither, the UTC day is kept and marked uncertain.
 */
export function offerCalendarDay(value: Date | string | null | undefined, timeZone?: string | null): {
  day: string | null;
  timezoneUncertain: boolean;
} {
  if (value == null || value === "") return { day: null, timezoneUncertain: false };
  if (typeof value === "string" && DATE_ONLY.test(value)) return { day: value, timezoneUncertain: false };
  const time = typeof value === "string" ? Date.parse(value) : value.getTime();
  if (!Number.isFinite(time)) return { day: null, timezoneUncertain: false };
  const iso = new Date(time).toISOString();
  if (RECORDED_CALENDAR_DAY.test(iso)) return { day: iso.slice(0, 10), timezoneUncertain: false };
  const zone = knownIanaTimeZone(timeZone);
  if (zone) {
    const local = instantToDateTimeLocal(new Date(time), zone);
    return local.ok
      ? { day: local.value.slice(0, 10), timezoneUncertain: false }
      : { day: iso.slice(0, 10), timezoneUncertain: true };
  }
  return { day: iso.slice(0, 10), timezoneUncertain: true };
}

export type ShowDateTiming = "passed" | "current" | "uncertain";

/**
 * Whether a calendar date is already past.
 * A known zone uses that zone's today. With no zone, a date within a day of UTC today is uncertain.
 */
export function showDateTiming(date: string, now: Date, timeZone?: string | null): ShowDateTiming {
  const zone = knownIanaTimeZone(timeZone);
  if (zone) return date < bandToday(now, zone) ? "passed" : "current";
  const utc = bandToday(now, "UTC");
  if (date < shiftDay(utc, -1)) return "passed";
  if (date > shiftDay(utc, 1)) return "current";
  return "uncertain";
}

/**
 * First day that still counts as an active hold.
 * A known zone uses that zone's today. With no zone, yesterday UTC stays active so a hold is not expired by assuming Central.
 */
export function holdActiveFromDay(now: Date, timeZone?: string | null) {
  const zone = knownIanaTimeZone(timeZone);
  if (zone) return bandToday(now, zone);
  return shiftDay(bandToday(now, "UTC"), -1);
}
