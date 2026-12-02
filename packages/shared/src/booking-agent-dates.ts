import { z } from "zod";
import type { BookingAgentSettings } from "./booking-agent-policy";
import { instantToDateTimeLocal } from "./zoned-date-time";

export const BOOKING_MIN_NOTICE_DAYS = 14;
const dayMs = 86_400_000;
const isoDate = z.iso.date();
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10);
type DateRange = { start: string; end?: string | undefined };

export function inferLikelyOpenDates(input: {
  recentShows: readonly string[];
  dateWindow: { start: string; end: string };
  blackoutDates: readonly string[];
  today: string;
}) {
  const { recentShows, dateWindow, blackoutDates, today } = input;
  if (![dateWindow.start, dateWindow.end, today].every((date) => isoDate.safeParse(date).success)) return [];
  const weekday = (date: string) => new Date(date).getUTCDay();
  const listed = new Set(recentShows.filter((date) => isoDate.safeParse(date).success));
  const recentStart = addDays(today, -90);
  const weekdays = new Set([...listed].filter((date) => date >= recentStart && date <= today).map(weekday));
  if (!weekdays.size) return [];
  const candidates = [];
  for (let date = dateWindow.start > today ? dateWindow.start : addDays(today, 1); date <= dateWindow.end; date = addDays(date, 1)) {
    if (weekdays.has(weekday(date)) && !listed.has(date) && !blackoutDates.some((range) => {
      const [start = "", end = start] = range.split("..");
      return start <= date && date <= end;
    })) candidates.push(date);
    if (date === dateWindow.end) break;
  }
  return candidates;
}

export function evaluateBookingAgentDates(input: {
  settings: Pick<BookingAgentSettings, "timeZone" | "blackoutDates" | "minFeeMinor" | "maxDistanceKm">;
  now: Date;
  occupied: readonly DateRange[];
  offeredDates?: readonly string[];
  window?: { start?: string | undefined; end?: string | undefined };
  feeMinor?: number | null | undefined;
  distanceKm?: number | null | undefined;
}) {
  const { settings, now, occupied, offeredDates = [], window, feeMinor, distanceKm } = input;
  const local = instantToDateTimeLocal(now, settings.timeZone);
  const earliest = local.ok ? addDays(local.value.slice(0, 10), BOOKING_MIN_NOTICE_DAYS) : null;
  const blackouts = settings.blackoutDates.map((range) => {
    const [start = "", end = start] = range.split("..");
    return { start, end };
  });
  const includesDate = (date: string, ranges: readonly DateRange[]) =>
    ranges.some(({ start, end = start }) => start <= date && date <= end);
  const start = window?.start;
  const end = window?.end;
  const common: string[] = [];
  if (feeMinor != null && (!Number.isSafeInteger(feeMinor) || feeMinor < (settings.minFeeMinor ?? 0))) common.push("minimum_fee");
  if (distanceKm != null && (!Number.isFinite(distanceKm) || distanceKm < 0 || distanceKm > (settings.maxDistanceKm ?? Infinity))) common.push("maximum_distance");
  function reasonsFor(date: string) {
    if (!isoDate.safeParse(date).success) return ["invalid_date"];
    const reasons = [...common];
    if (!earliest || date < earliest) reasons.push("minimum_notice");
    if (includesDate(date, blackouts)) reasons.push("blackout_date");
    if (includesDate(date, occupied)) reasons.push("already_booked");
    if ((start && date < start) || (end && date > end)) reasons.push("outside_window");
    return reasons;
  }

  const acceptable: string[] = [], rejected: { date: string; reasons: string[] }[] = [], proposal: string[] = [];
  for (const date of [...new Set(offeredDates)].sort()) {
    const reasons = reasonsFor(date);
    if (reasons.length) rejected.push({ date, reasons });
    else acceptable.push(date);
  }
  if (!acceptable.length && !common.length && earliest &&
    (!start || isoDate.safeParse(start).success) && (!end || isoDate.safeParse(end).success)) {
    const first = start && start > earliest ? start : earliest;
    const last = end ?? addDays(first, 89);
    for (let date = first; date <= last && proposal.length < 3; date = addDays(date, 1)) {
      if (!reasonsFor(date).length) proposal.push(date);
      if (date === last) break;
    }
  }
  return { acceptable, rejected, proposal };
}
