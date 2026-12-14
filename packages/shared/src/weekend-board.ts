/**
 * Weekend board: the next few Friday and Saturday nights for one band, each
 * marked booked, held, offer pending, someone away, or open. Pure and read-only.
 */
import { z } from "zod";

export const WEEKEND_BOARD_DEFAULT_WEEKS = 8;
export const WEEKEND_BOARD_MAX_WEEKS = 12;
/** Friday and Saturday (UTC weekday numbers of a calendar date). */
export const WEEKEND_NIGHTS = [5, 6] as const;

export const weekendBoardQuerySchema = z.object({
  weeks: z.coerce.number().int().min(1).max(WEEKEND_BOARD_MAX_WEEKS).default(WEEKEND_BOARD_DEFAULT_WEEKS)
}).strict();

const HELD_STAGES = new Set(["hold", "confirmed"]);
/** A booking in the offer stage has a live offer on the table, not a hold. */
const OFFER_STAGES = new Set(["offer"]);
const TALK_STAGES = new Set(["target", "outreach", "conversation"]);
const DAY_MS = 86_400_000;
const label = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export type WeekendGig = { date: string; eventId: string; title: string; venueName: string | null; status: string; opportunityId?: string | null };
export type WeekendBooking = { date: string; opportunityId: string; title: string; stage: string };
export type WeekendAway = { date: string; name: string };
/** An open deal (draft, proposed, negotiating) for a night. `move` is the shared next move, when known. */
export type WeekendOffer = {
  date: string;
  dealId: string;
  title: string;
  opportunityId?: string | null;
  feeMinor: number | null;
  currency: string;
  move?: { action: string; label: string } | null;
};
export type WeekendNightState = "booked" | "held" | "offer_pending" | "away" | "open";
export const WEEKEND_NIGHT_STATE_LABELS: Record<WeekendNightState, string> = {
  booked: "Booked", held: "Held", offer_pending: "Offer pending", away: "Someone away", open: "Open"
};
export type WeekendNight = {
  date: string;
  label: string;
  state: WeekendNightState;
  gigs: Omit<WeekendGig, "date">[];
  holds: Omit<WeekendBooking, "date">[];
  /** Live offers for the night: open deals, and bookings in the offer stage with no deal recorded yet. */
  offers: Omit<WeekendOffer, "date">[];
  talks: Omit<WeekendBooking, "date">[];
  away: string[];
  /** Booked, held or offered while a member is away. */
  conflict: boolean;
};
export type WeekendBoard = {
  from: string;
  to: string;
  weekends: { friday: string; nights: WeekendNight[] }[];
  counts: { open: number; booked: number; held: number; offer_pending: number; away: number; conflicts: number };
};

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Friday and Saturday dates from `today` (inclusive) for `weeks` weeks. */
export function weekendNightDates(today: string, weeks: number) {
  if (!isDate(today)) throw new Error("today must be YYYY-MM-DD");
  const span = Math.max(1, Math.min(WEEKEND_BOARD_MAX_WEEKS, Math.floor(weeks))) * 7;
  const dates: string[] = [];
  for (let offset = 0; offset < span; offset += 1) {
    const date = addDays(today, offset);
    if ((WEEKEND_NIGHTS as readonly number[]).includes(new Date(`${date}T00:00:00Z`).getUTCDay())) dates.push(date);
  }
  return dates;
}

export function weekendBoard(input: {
  today: string; weeks: number; gigs: WeekendGig[]; bookings: WeekendBooking[]; away: WeekendAway[]; offers?: WeekendOffer[];
}): WeekendBoard {
  const dates = weekendNightDates(input.today, input.weeks);
  const counts = { open: 0, booked: 0, held: 0, offer_pending: 0, away: 0, conflicts: 0 };
  const groups = new Map<string, WeekendNight[]>();
  for (const date of dates) {
    const gigs = input.gigs.filter((gig) => gig.date === date)
      .sort((a, b) => a.title.localeCompare(b.title) || a.eventId.localeCompare(b.eventId));
    const linked = new Set(gigs.map((gig) => gig.opportunityId).filter(Boolean));
    const own = input.bookings.filter((row) => row.date === date && !linked.has(row.opportunityId))
      .sort((a, b) => a.title.localeCompare(b.title) || a.opportunityId.localeCompare(b.opportunityId));
    const holds = own.filter((row) => HELD_STAGES.has(row.stage));
    const talks = own.filter((row) => TALK_STAGES.has(row.stage));
    const deals = (input.offers ?? []).filter((row) => row.date === date && !(row.opportunityId && linked.has(row.opportunityId)));
    const dealBookings = new Set(deals.map((row) => row.opportunityId).filter(Boolean));
    const offers: WeekendOffer[] = [
      ...deals,
      // An offer-stage booking with no open deal yet is still a live offer for the night.
      ...own.filter((row) => OFFER_STAGES.has(row.stage) && !dealBookings.has(row.opportunityId))
        .map((row) => ({ date, dealId: "", title: row.title, opportunityId: row.opportunityId, feeMinor: null, currency: "USD", move: null }))
    ].sort((a, b) => a.title.localeCompare(b.title) || a.dealId.localeCompare(b.dealId) || (a.opportunityId ?? "").localeCompare(b.opportunityId ?? ""));
    const away = [...new Set(input.away.filter((row) => row.date === date).map((row) => row.name.trim()).filter(Boolean))].sort();
    const state: WeekendNightState = gigs.length ? "booked" : holds.length ? "held" : offers.length ? "offer_pending" : away.length ? "away" : "open";
    const conflict = (state === "booked" || state === "held" || state === "offer_pending") && away.length > 0;
    counts[state] += 1;
    if (conflict) counts.conflicts += 1;
    const strip = <T extends { date: string }>({ date: _date, ...rest }: T) => rest;
    const night: WeekendNight = {
      date, label: label.format(new Date(`${date}T00:00:00Z`)), state,
      gigs: gigs.map(strip), holds: holds.map(strip), offers: offers.map(strip), talks: talks.map(strip), away, conflict
    };
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    const friday = day === 6 ? addDays(date, -1) : date;
    groups.set(friday, [...(groups.get(friday) ?? []), night]);
  }
  return {
    from: dates[0] ?? input.today,
    to: dates.at(-1) ?? input.today,
    weekends: [...groups].map(([friday, nights]) => ({ friday, nights })),
    counts
  };
}
