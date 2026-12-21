/**
 * Trip routing: around each confirmed or held date, the open nights just
 * before and after it, and this band's venues near that show to pitch for
 * them. Pure and deterministic; every pairing says why. Advisory only:
 * nothing here holds a date, drafts, or contacts anyone.
 */
import { sameRegion } from "./region-match";

/** How many days either side of a show count as part of the trip. */
export const TRIP_ROUTING_DAYS = 2;
/** A venue this close (straight line) to the anchor show counts as nearby. */
export const TRIP_ROUTING_MAX_MILES = 150;
/** Anchors this far ahead at most. */
export const TRIP_ROUTING_HORIZON_DAYS = 120;
/** Venue ideas per open night. */
export const TRIP_ROUTING_VENUES_PER_NIGHT = 5;

export type TripPlace = { id: string; name: string; city: string; region: string | null; lat: number | null; lng: number | null };

export type TripAnchor = {
  id: string;
  kind: "confirmed" | "held";
  /** YYYY-MM-DD */
  date: string;
  title: string;
  venue: TripPlace;
};

export type TripCandidate = TripPlace & {
  doNotContact: boolean;
  /** Stage of an open booking past `target`, if any. */
  activeStage: string | null;
  fitScore: number | null;
};

export type TripRoutingInput = {
  today: string;
  anchors: readonly TripAnchor[];
  /** Dates already booked or held (any venue). */
  busyDates: readonly string[];
  /** Date → names of members away. */
  away: Readonly<Record<string, readonly string[]>>;
  venues: readonly TripCandidate[];
};

export type TripVenueIdea = { venueId: string; name: string; city: string; miles: number | null; reason: string };
export type TripNight = { date: string; label: string; offset: number; reason: string; venues: TripVenueIdea[] };
export type TripSkippedNight = { date: string; label: string; reason: string };
export type TripRoute = {
  anchorId: string;
  kind: TripAnchor["kind"];
  date: string;
  label: string;
  title: string;
  venueName: string;
  city: string;
  openNights: TripNight[];
  skipped: TripSkippedNight[];
};
export type TripRouting = { routes: TripRoute[]; generatedFor: string };

const DAY_MS = 86_400_000;
const IN_PROGRESS = new Set(["outreach", "conversation", "nurture", "offer", "hold", "confirmed"]);
const fmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const dayLabel = (date: string) => fmt.format(new Date(`${date}T00:00:00Z`));
const norm = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();

/** Straight-line miles between two points, rounded to a whole mile. */
export function tripMiles(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  return Math.round(straightLineMiles(a, b));
}

export function straightLineMiles(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const hasPoint = (place: TripPlace): place is TripPlace & { lat: number; lng: number } =>
  place.lat !== null && place.lng !== null && Number.isFinite(place.lat) && Number.isFinite(place.lng);

/** How near a venue is to the anchor, or null if it is not near (or nearness is unknown). */
function nearness(anchor: TripPlace, venue: TripPlace): { miles: number | null; reason: string } | null {
  if (hasPoint(anchor) && hasPoint(venue)) {
    const miles = tripMiles(anchor, venue);
    return miles <= TRIP_ROUTING_MAX_MILES ? { miles, reason: `${miles} miles from ${anchor.name}` } : null;
  }
  if (norm(anchor.city) && norm(anchor.city) === norm(venue.city) && sameRegion(anchor.region, venue.region)) {
    return { miles: null, reason: `Same city as ${anchor.name} (${venue.city}); no map point to measure` };
  }
  return null;
}

function nightReason(offset: number, anchor: TripAnchor) {
  const what = anchor.kind === "confirmed" ? "your confirmed show" : "your held date";
  const when = offset === -1 ? "The night before" : offset === 1 ? "The night after" : offset < 0 ? `${-offset} nights before` : `${offset} nights after`;
  return `${when} ${what} at ${anchor.venue.name}`;
}

export function tripRoutes(input: TripRoutingInput): TripRouting {
  const busy = new Set(input.busyDates);
  const anchorDates = new Set(input.anchors.map((anchor) => anchor.date));
  const horizon = addDays(input.today, TRIP_ROUTING_HORIZON_DAYS);
  const anchors = input.anchors
    .filter((anchor) => anchor.date >= input.today && anchor.date <= horizon)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const routes: TripRoute[] = anchors.map((anchor) => {
    const openNights: TripNight[] = [];
    const skipped: TripSkippedNight[] = [];
    for (const offset of [-2, -1, 1, 2].filter((value) => Math.abs(value) <= TRIP_ROUTING_DAYS)) {
      const date = addDays(anchor.date, offset);
      const label = dayLabel(date);
      if (date < input.today) continue;
      if (busy.has(date) || anchorDates.has(date)) { skipped.push({ date, label, reason: "Already booked or held" }); continue; }
      const away = input.away[date] ?? [];
      if (away.length) { skipped.push({ date, label, reason: `${[...away].sort().join(", ")} away` }); continue; }
      const ideas = input.venues
        .filter((venue) => venue.id !== anchor.venue.id && !venue.doNotContact && !(venue.activeStage && IN_PROGRESS.has(venue.activeStage)))
        .flatMap((venue) => {
          const near = nearness(anchor.venue, venue);
          return near ? [{ venue, near }] : [];
        })
        .sort((a, b) =>
          (a.near.miles ?? Number.MAX_SAFE_INTEGER) - (b.near.miles ?? Number.MAX_SAFE_INTEGER)
          || (b.venue.fitScore ?? -1) - (a.venue.fitScore ?? -1)
          || a.venue.name.localeCompare(b.venue.name) || a.venue.id.localeCompare(b.venue.id))
        .slice(0, TRIP_ROUTING_VENUES_PER_NIGHT)
        .map(({ venue, near }) => ({
          venueId: venue.id, name: venue.name, city: venue.city, miles: near.miles,
          reason: venue.fitScore !== null ? `${near.reason}; your rating ${venue.fitScore}/100` : near.reason
        }));
      openNights.push({ date, label, offset, reason: nightReason(offset, anchor), venues: ideas });
    }
    return {
      anchorId: anchor.id, kind: anchor.kind, date: anchor.date, label: dayLabel(anchor.date), title: anchor.title,
      venueName: anchor.venue.name, city: anchor.venue.city, openNights, skipped
    };
  });
  return { routes, generatedFor: input.today };
}
