/**
 * Best dates: this band's venues × open nights, ranked, each with one plain
 * line saying why. Pure and deterministic. A night with any member away is
 * left out, as is a night already booked or held. A venue past the band's
 * drive limit or outside its regions is left out unless it is the night after
 * a nearby show on the same trip. When the band has a drive limit or regions,
 * a venue with no recorded drive time or region is left out too, with no
 * exception: an unknown never passes a limit. Do-not-contact venues never appear.
 * Ranking only: nothing here holds a date, drafts, sends or contacts anyone.
 */
import { bookingStageLabel } from "./booking-stage-labels";
import { regionMatch } from "./region-match";
import { tripMiles, TRIP_ROUTING_MAX_MILES } from "./trip-routing";
import { programmingWindow, type ProgrammingWindow } from "./venue-season";

/** Points per factor. Frozen so a ranking change is a code change with a test. */
export const DATE_SLATE_WEIGHTS = Object.freeze({
  /** A 0–100 fit score scales to at most this many points. */
  fitMax: 50,
  /** Points for a venue with no fit score yet. */
  fitUnknown: 15,
  /** A venue at home scores this; a venue at the drive limit scores 0. */
  driveMax: 20,
  /** The night after a nearby show on the same trip. */
  routing: 15,
  season: Object.freeze({ open_now: 15, opens_soon: 8, unknown: 0, closed: -15 } satisfies Record<ProgrammingWindow["state"], number>)
});
/** Rows shown on the slate. */
export const DATE_SLATE_LIMIT = 10;
/** A venue appears on at most this many nights, so one room cannot fill the slate. */
export const DATE_SLATE_MAX_PER_VENUE = 2;
/** At most this many venues per night. */
export const DATE_SLATE_MAX_PER_DATE = 3;
/** Booking stages that mean the venue is already being worked (nurture: they asked to hear from you later). */
export const DATE_SLATE_IN_PROGRESS_STAGES: readonly string[] = Object.freeze(["outreach", "conversation", "nurture", "offer", "hold", "confirmed"]);

export type DateSlateTakenState = "booked" | "held" | "offer";
const TAKEN_RANK: Record<DateSlateTakenState, number> = { booked: 0, held: 1, offer: 2 };
const TAKEN_REASON: Record<DateSlateTakenState, string> = { booked: "Already booked", held: "Already held", offer: "Offer pending" };

export type DateSlateVenue = {
  id: string;
  name: string;
  city: string;
  region: string | null;
  lat: number | null;
  lng: number | null;
  /** 0–100, or null when there are not enough facts. */
  fitScore: number | null;
  /** "rating" is the band's own number; "computed" is the six-factor score. */
  fitSource: "rating" | "computed" | null;
  /** Months (1–12) the venue books its calendar. */
  programmingMonths: readonly number[];
  /** Drive from the band's home base, if recorded. */
  driveMinutes: number | null;
  /** Marked do not contact, or one of its contacts is on the band's opt-out list. */
  doNotContact: boolean;
  /** Stage of the venue's open booking, if any. */
  activeStage: string | null;
};

/** A booked or held show this band already has, used for "the night after" routing. */
export type DateSlateShow = { date: string; title: string; venueName: string; lat: number | null; lng: number | null };

export type DateSlateInput = {
  /** YYYY-MM-DD in the band's zone. */
  today: string;
  /** Candidate nights, YYYY-MM-DD. */
  dates: readonly string[];
  venues: readonly DateSlateVenue[];
  /** One row per member away on a night. `otherBand` hides who and why. */
  memberBusy: readonly { date: string; name: string; otherBand?: boolean }[];
  /** Nights already booked or held (any venue). */
  /** "offer": a live offer is on the table for the night, so it is not open to pitch. */
  taken: readonly { date: string; state: DateSlateTakenState }[];
  shows: readonly DateSlateShow[];
  /** The band's drive limit from home, if set. */
  maxDriveMinutes: number | null;
  /** The band's regions, if set. */
  regions: readonly string[];
};

export type DateSlateFactors = { fit: number; drive: number; season: number; routing: number };

export type DateSlateEntry = {
  venueId: string;
  venueName: string;
  city: string;
  date: string;
  label: string;
  score: number;
  /** One plain line: why this pair ranks where it does. */
  reason: string;
  factors: DateSlateFactors;
};

export type DateSlateExclusionKind =
  | "past" | "member_conflict" | "taken" | "in_progress" | "over_drive" | "outside_region" | "unknown_drive" | "unknown_region";

/** A null date means every night; a null venue means every venue. */
export type DateSlateExclusion = {
  kind: DateSlateExclusionKind;
  date: string | null;
  label: string | null;
  venueId: string | null;
  venueName: string | null;
  reason: string;
};

export type DateSlate = {
  generatedFor: string;
  entries: DateSlateEntry[];
  excluded: DateSlateExclusion[];
  counts: { nights: number; openNights: number; venues: number; ranked: number; shown: number; hiddenDoNotContact: number };
};

export type DateSlatePair =
  | { status: "ranked"; entry: DateSlateEntry }
  | { status: "excluded"; reason: string };

const DAY_MS = 86_400_000;
const fmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const hasPoint = (place: { lat: number | null; lng: number | null }): place is { lat: number; lng: number } =>
  place.lat !== null && place.lng !== null && Number.isFinite(place.lat) && Number.isFinite(place.lng);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function dateSlateLabel(date: string) {
  return fmt.format(new Date(`${date}T00:00:00Z`));
}

/** Nights from tomorrow through `weeks` weeks out that fall on one of `weekdays` (0 = Sunday). */
export function dateSlateNights(today: string, weeks: number, weekdays: readonly number[]) {
  if (!isDate(today)) throw new Error("today must be YYYY-MM-DD");
  const days = new Set(weekdays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6));
  const span = Math.max(1, Math.floor(weeks)) * 7;
  const nights: string[] = [];
  for (let offset = 1; offset <= span; offset += 1) {
    const date = addDays(today, offset);
    if (days.has(new Date(`${date}T00:00:00Z`).getUTCDay())) nights.push(date);
  }
  return nights;
}

function seasonText(state: ProgrammingWindow["state"]) {
  return state === "open_now" ? "booking now" : state === "opens_soon" ? "books soon" : state === "closed" ? "not booking this time of year" : null;
}

function fitText(venue: DateSlateVenue, score: number | null) {
  if (score === null) return "fit not scored yet";
  return venue.fitSource === "rating" ? `your rating ${score}/100` : `fit ${score}/100`;
}

/** The nearest booked or held show the night before, within trip range of this venue. */
function routedFrom(venue: DateSlateVenue, date: string, showsByDate: ReadonlyMap<string, readonly DateSlateShow[]>) {
  if (!hasPoint(venue)) return null;
  const before = showsByDate.get(addDays(date, -1)) ?? [];
  let best: { show: DateSlateShow; miles: number } | null = null;
  for (const show of before) {
    if (!hasPoint(show)) continue;
    const miles = tripMiles(show, venue);
    if (miles > TRIP_ROUTING_MAX_MILES) continue;
    if (!best || miles < best.miles || (miles === best.miles && show.venueName.localeCompare(best.show.venueName) < 0)) best = { show, miles };
  }
  return best;
}

type Ranked = { ranked: DateSlateEntry[]; excluded: DateSlateExclusion[]; hiddenDoNotContact: number; nights: number; openNights: number; venues: number; doNotContact: Set<string> };

function rank(input: DateSlateInput): Ranked {
  const today = input.today;
  if (!isDate(today)) throw new Error("today must be YYYY-MM-DD");
  const excluded: DateSlateExclusion[] = [];
  const nights = [...new Set(input.dates.filter(isDate))].sort();

  const away = new Map<string, { names: Set<string>; otherBand: boolean }>();
  for (const row of input.memberBusy) {
    const entry = away.get(row.date) ?? { names: new Set<string>(), otherBand: false };
    if (row.otherBand) entry.otherBand = true;
    else if (row.name.trim()) entry.names.add(row.name.trim());
    away.set(row.date, entry);
  }
  const taken = new Map<string, DateSlateTakenState>();
  for (const row of input.taken) {
    const current = taken.get(row.date);
    if (!current || TAKEN_RANK[row.state] < TAKEN_RANK[current]) taken.set(row.date, row.state);
  }

  const open: string[] = [];
  for (const date of nights) {
    const label = dateSlateLabel(date);
    const base = { date, label, venueId: null, venueName: null };
    if (date <= today) { excluded.push({ ...base, kind: "past", reason: "Tonight or earlier" }); continue; }
    const busy = away.get(date);
    const conflict = busy && (busy.names.size > 0 || busy.otherBand);
    const state = taken.get(date);
    if (conflict) {
      const who = [...busy.names].sort();
      const parts = [
        ...(who.length ? [`${who.join(", ")} away`] : []),
        ...(busy.otherBand ? ["a member is busy with another band"] : []),
        ...(state ? [TAKEN_REASON[state].toLowerCase()] : [])
      ];
      const reason = parts.join("; ");
      excluded.push({ ...base, kind: "member_conflict", reason: reason.charAt(0).toUpperCase() + reason.slice(1) });
      continue;
    }
    if (state) { excluded.push({ ...base, kind: "taken", reason: TAKEN_REASON[state] }); continue; }
    open.push(date);
  }

  const showsByDate = new Map<string, DateSlateShow[]>();
  for (const show of input.shows) showsByDate.set(show.date, [...(showsByDate.get(show.date) ?? []), show]);
  const regionRules = input.regions.map((region) => region.trim()).filter(Boolean);
  const cap = input.maxDriveMinutes !== null && Number.isFinite(input.maxDriveMinutes) && input.maxDriveMinutes > 0 ? input.maxDriveMinutes : null;
  const seasonAt = new Date(`${today}T12:00:00Z`);
  const doNotContact = new Set<string>();
  const ranked: DateSlateEntry[] = [];
  const venues = [...new Map(input.venues.map((venue) => [venue.id, venue])).values()].sort((a, b) => a.id.localeCompare(b.id));
  let considered = 0;

  for (const venue of venues) {
    if (venue.doNotContact) { doNotContact.add(venue.id); continue; }
    considered += 1;
    const venueBase = { date: null, label: null, venueId: venue.id, venueName: venue.name };
    if (venue.activeStage && DATE_SLATE_IN_PROGRESS_STAGES.includes(venue.activeStage)) {
      excluded.push({ ...venueBase, kind: "in_progress", reason: `Already in progress (${bookingStageLabel(venue.activeStage)})` });
      continue;
    }
    const driveKnown = venue.driveMinutes !== null && Number.isFinite(venue.driveMinutes) && venue.driveMinutes >= 0;
    const region = regionMatch(regionRules, venue);
    const unknown = [
      ...(cap !== null && !driveKnown ? [{ kind: "unknown_drive" as const, text: `drive time not recorded; your limit is ${cap} min` }] : []),
      ...(region.status === "unknown" ? [{ kind: "unknown_region" as const, text: `region not recorded; your regions are ${[...new Set(regionRules)].join(", ")}` }] : [])
    ];
    if (unknown.length) {
      const reason = `${unknown.map((row) => row.text).join("; ")}. Add it in Venues to rank this venue`;
      excluded.push({ ...venueBase, kind: unknown[0]!.kind, reason: reason.charAt(0).toUpperCase() + reason.slice(1) });
      continue;
    }
    const overDrive = cap !== null && venue.driveMinutes! > cap;
    const outsideRegion = region.status === "no_match";
    const score = venue.fitScore === null || !Number.isFinite(venue.fitScore) ? null : Math.max(0, Math.min(100, Math.round(venue.fitScore)));
    const fit = score === null ? DATE_SLATE_WEIGHTS.fitUnknown : Math.round((score * DATE_SLATE_WEIGHTS.fitMax) / 100);
    const seasonState = programmingWindow(venue.programmingMonths, seasonAt, "UTC").state;
    const season = DATE_SLATE_WEIGHTS.season[seasonState];
    let routedNights = 0;

    for (const date of open) {
      const routed = routedFrom(venue, date, showsByDate);
      if ((overDrive || outsideRegion) && !routed) continue;
      if (routed) routedNights += 1;
      const drive = routed || cap === null || !driveKnown
        ? 0 : Math.max(0, Math.round(DATE_SLATE_WEIGHTS.driveMax * (1 - venue.driveMinutes! / cap)));
      const routing = routed ? DATE_SLATE_WEIGHTS.routing : 0;
      const parts = [
        ...(routed ? [`night after your ${weekday.format(new Date(`${routed.show.date}T00:00:00Z`))} show at ${routed.show.venueName} (${routed.miles} mi)`] : []),
        fitText(venue, score),
        ...(!routed && driveKnown ? [`${venue.driveMinutes} min drive`] : []),
        ...(seasonText(seasonState) ? [seasonText(seasonState)!] : [])
      ];
      const reason = parts.join(", ");
      ranked.push({
        venueId: venue.id, venueName: venue.name, city: venue.city, date, label: dateSlateLabel(date),
        score: fit + drive + season + routing,
        reason: reason.charAt(0).toUpperCase() + reason.slice(1),
        factors: { fit, drive, season, routing }
      });
    }

    const keptSome = routedNights > 0 ? "; kept only the night after a nearby show" : "";
    if (overDrive) {
      excluded.push({ ...venueBase, kind: "over_drive", reason: `${venue.driveMinutes} min drive; your limit is ${cap}${keptSome}` });
    } else if (outsideRegion) {
      excluded.push({ ...venueBase, kind: "outside_region", reason: `${venue.region!.trim()} is outside your regions${keptSome}` });
    }
  }

  ranked.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date) || a.venueId.localeCompare(b.venueId));
  excluded.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || (a.venueId ?? "").localeCompare(b.venueId ?? "") || a.kind.localeCompare(b.kind));
  return { ranked, excluded, hiddenDoNotContact: doNotContact.size, nights: nights.length, openNights: open.length, venues: considered, doNotContact };
}

export function dateSlate(input: DateSlateInput): DateSlate {
  const result = rank(input);
  const perVenue = new Map<string, number>();
  const perDate = new Map<string, number>();
  const entries: DateSlateEntry[] = [];
  for (const entry of result.ranked) {
    if (entries.length >= DATE_SLATE_LIMIT) break;
    if ((perVenue.get(entry.venueId) ?? 0) >= DATE_SLATE_MAX_PER_VENUE || (perDate.get(entry.date) ?? 0) >= DATE_SLATE_MAX_PER_DATE) continue;
    perVenue.set(entry.venueId, (perVenue.get(entry.venueId) ?? 0) + 1);
    perDate.set(entry.date, (perDate.get(entry.date) ?? 0) + 1);
    entries.push(entry);
  }
  return {
    generatedFor: input.today,
    entries,
    excluded: result.excluded,
    counts: {
      nights: result.nights, openNights: result.openNights, venues: result.venues,
      ranked: result.ranked.length, shown: entries.length, hiddenDoNotContact: result.hiddenDoNotContact
    }
  };
}

/** Whether one venue and night is still a good pair right now, for re-checking before anything is staged. */
export function dateSlatePair(input: DateSlateInput, venueId: string, date: string): DateSlatePair {
  const result = rank(input);
  const entry = result.ranked.find((row) => row.venueId === venueId && row.date === date);
  if (entry) return { status: "ranked", entry };
  if (result.doNotContact.has(venueId) || !input.venues.some((venue) => venue.id === venueId)) {
    return { status: "excluded", reason: "This venue can't take a hold request." };
  }
  const why = result.excluded.find((row) => (row.date === date && row.venueId === null) || (row.venueId === venueId && row.date === null));
  if (why) return { status: "excluded", reason: why.reason };
  return { status: "excluded", reason: `${dateSlateLabel(date)} is not one of the nights on this slate.` };
}

export function dateSlateSummary(slate: Pick<DateSlate, "counts">) {
  const { counts } = slate;
  return `${plural(counts.shown, "pair")} from ${plural(counts.openNights, "open night")} and ${plural(counts.venues, "venue")}`;
}
