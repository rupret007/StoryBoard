/**
 * The band's clock. Every "today", "next show" and "which night" decision is a
 * calendar day in the band's zone, never the server's UTC day. Missing or
 * invalid zones use America/Chicago, the product default.
 */
import { bandToday } from "./booking-holds";
import { offerCalendarDay } from "./offer-calendar";
import { instantToDateTimeLocal, isValidIanaTimeZone } from "./zoned-date-time";

export const BAND_DEFAULT_TIME_ZONE = "America/Chicago";

const DAY_MS = 86_400_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function bandTimeZone(value: string | null | undefined): string {
  const zone = value?.trim();
  return zone && isValidIanaTimeZone(zone) ? zone : BAND_DEFAULT_TIME_ZONE;
}

/** Today in the band's zone, YYYY-MM-DD. */
export function bandDay(now: Date, timeZone: string | null | undefined) {
  return bandToday(now, bandTimeZone(timeZone));
}

/**
 * Calendar day of a date-like field (offer performance date, booking target date,
 * hold end): date-only values and noon/midnight-UTC dates keep their recorded day;
 * any other clock time is read in the band's zone.
 */
export function bandCalendarDay(value: Date | string | null | undefined, timeZone: string | null | undefined): string | null {
  return offerCalendarDay(value, bandTimeZone(timeZone)).day;
}

/**
 * Calendar day of a real instant (an event start, a reply's arrival), always read in
 * the event's own zone or the band's. Unlike bandCalendarDay, midnight UTC is not
 * special: a 6 PM CST show is stored at 00:00Z the next day and still lands on its night.
 */
export function bandInstantDay(
  value: Date | string | null | undefined, timeZone: string | null | undefined, eventZone?: string | null
): string | null {
  if (value == null || value === "") return null;
  if (typeof value === "string" && DATE_ONLY.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const zone = eventZone?.trim() && isValidIanaTimeZone(eventZone.trim()) ? eventZone.trim() : bandTimeZone(timeZone);
  const local = instantToDateTimeLocal(date, zone);
  return local.ok ? local.value.slice(0, 10) : date.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function bandDaysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

export function bandAddDays(day: string, days: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

const DAY_LABEL = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const SHORT_DAY_LABEL = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** "Tue, Dec 15, 2026" for a YYYY-MM-DD calendar day. */
export function bandDayLabel(day: string) {
  return DAY_LABEL.format(new Date(`${day}T12:00:00Z`));
}

/** "Dec 15, 2026" for a YYYY-MM-DD calendar day. */
export function bandShortDayLabel(day: string) {
  return SHORT_DAY_LABEL.format(new Date(`${day}T12:00:00Z`));
}

/** "Tue, Dec 15, 2026, 7:00 PM CST" for a real show instant, in the event's zone or the band's. */
export function bandShowTimeLabel(instant: Date | string, eventZone: string | null | undefined, bandZone: string | null | undefined) {
  const date = instant instanceof Date ? instant : new Date(instant);
  if (!Number.isFinite(date.getTime())) return null;
  const zone = eventZone?.trim() && isValidIanaTimeZone(eventZone.trim()) ? eventZone.trim() : bandTimeZone(bandZone);
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone, timeZoneName: "short"
  }).format(date);
}
