// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
import { z } from "zod";

export const venueSchedulingFields = {
  programmingMonths: z.array(z.number().int().min(1).max(12)).max(12)
    .refine((months) => new Set(months).size === months.length, "Choose each month once").optional(),
  seasonNotes: z.string().max(500).nullable().optional(),
  nextContactAt: z.iso.datetime({ offset: true }).nullable().optional(),
  nextContactNote: z.string().max(500).nullable().optional()
};

export const programmingLeadDays = 60;
export const venueDayMs = 86_400_000;
export const programmingMonthNames = Array.from({ length: 12 }, (_, index) =>
  new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(Date.UTC(2000, index)));

export function venueCalendarDay(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone, year: "numeric", month: "numeric", day: "numeric"
  }).formatToParts(now);
  const number = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return new Date(Date.UTC(number("year"), number("month") - 1, number("day")));
}

export type ProgrammingWindow = {
  state: "open_now" | "opens_soon" | "closed" | "unknown";
  nextOpenMonth: number | null;
  monthsUntil: number | null;
};

export function programmingWindow(months: readonly number[], now: Date, tz: string): ProgrammingWindow {
  if (!months.length) return { state: "unknown", nextOpenMonth: null, monthsUntil: null };
  const today = venueCalendarDay(now, tz);
  const month = today.getUTCMonth();
  const monthsUntil = Math.min(...months.map((value) => (value - 1 - month + 12) % 12));
  const nextOpenMonth = (month + monthsUntil) % 12 + 1;
  const starts = Date.UTC(today.getUTCFullYear(), month + monthsUntil, 1);
  const state = monthsUntil === 0 ? "open_now" :
    starts - today.getTime() <= programmingLeadDays * venueDayMs ? "opens_soon" : "closed";
  return { state, nextOpenMonth, monthsUntil };
}
