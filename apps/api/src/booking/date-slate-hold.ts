import type { DateSlateEntry, DateSlateInput, DateSlateShow, DateSlateVenue } from "@storyboard/shared";

/**
 * A hold request staged from the best-dates slate. It is a pending approval
 * for a person to decide; it is not an executable action, so approving it
 * places no hold, writes no calendar, drafts nothing and sends nothing.
 */
export const DATE_SLATE_HOLD_ACTION = "booking_hold_request";
export const DATE_SLATE_HOLD_POLICY_VERSION = "date_slate_hold_v1";
const SOURCE_PREFIX = `${DATE_SLATE_HOLD_POLICY_VERSION}:`;

/**
 * One key per venue, night and attempt. The first ask uses the bare key; asking
 * again after a rejected or expired request adds `:r<n>`, so a past "no" never
 * blocks a new ask and a pending one is never duplicated.
 */
export function dateSlateHoldSourceKey(venueId: string, date: string, attempt = 0) {
  const base = `${SOURCE_PREFIX}${venueId}:${date}`;
  return attempt > 0 ? `${base}:r${attempt}` : base;
}

/** The venue and night a saved hold request asks about, or null when the payload is not one. */
export function dateSlateHoldTarget(payload: unknown): { venueId: string; date: string } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const row = payload as Record<string, unknown>;
  if (row.policyVersion !== DATE_SLATE_HOLD_POLICY_VERSION || typeof row.venueId !== "string" || !row.venueId) return null;
  return typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? { venueId: row.venueId, date: row.date } : null;
}

export function dateSlateHoldApproval(entry: DateSlateEntry, actor: { actorLabel: string; actorOperatorId: string }, attempt = 0) {
  return {
    title: `Hold request · ${entry.label} · ${entry.venueName}`,
    actionType: DATE_SLATE_HOLD_ACTION,
    status: "pending" as const,
    sourceKey: dateSlateHoldSourceKey(entry.venueId, entry.date, attempt),
    payload: {
      policyVersion: DATE_SLATE_HOLD_POLICY_VERSION,
      venueId: entry.venueId,
      venueName: entry.venueName,
      date: entry.date,
      reason: entry.reason,
      holdPlaced: false,
      sendsNothing: true,
      nextStep: "If you approve, ask the venue for the date yourself and record the hold in Booking. StoryBoard does not place it. Approving re-checks the night and the venue first."
    },
    proposedBy: actor.actorLabel,
    actorOperatorId: actor.actorOperatorId
  };
}

type Place = { name: string; lat: number | null; lng: number | null } | null;

/** Rows the service read. Each carries its band so the builder can drop anything from another band. */
export type DateSlateRows = {
  today: string;
  dates: readonly string[];
  rules: { maxDriveMinutes: number | null; regions: readonly string[] } | null;
  venues: readonly (Omit<DateSlateVenue, "driveMinutes"> & { artistId: string; driveMinutesFromBase: number | null })[];
  /** `date` is the night a show starts; `nights` lists every night it covers when it runs past midnight. */
  shows: readonly { artistId: string; date: string; nights?: readonly string[]; state: "booked" | "held" | "offer"; title: string; venue: Place }[];
  away: readonly { artistId: string; date: string; name: string }[];
  /** Nights a shared member gave to another band. Dates only; nothing about that band. */
  otherBandDates: readonly string[];
};

export function dateSlateInputFromRows(artistId: string, rows: DateSlateRows): DateSlateInput {
  const own = <T extends { artistId: string }>(list: readonly T[]) => list.filter((row) => row.artistId === artistId);
  const shows = own(rows.shows);
  return {
    today: rows.today,
    dates: rows.dates,
    venues: own(rows.venues).map((venue) => ({
      id: venue.id, name: venue.name, city: venue.city, region: venue.region, lat: venue.lat, lng: venue.lng,
      fitScore: venue.fitScore, fitSource: venue.fitSource, programmingMonths: venue.programmingMonths,
      driveMinutes: venue.driveMinutesFromBase, doNotContact: venue.doNotContact, activeStage: venue.activeStage
    })),
    memberBusy: [
      ...own(rows.away).map(({ date, name }) => ({ date, name })),
      ...rows.otherBandDates.map((date) => ({ date, name: "", otherBand: true }))
    ],
    taken: shows.flatMap(({ date, nights, state }) => [...new Set([date, ...(nights ?? [])])].map((night) => ({ date: night, state }))),
    shows: shows.flatMap((show): DateSlateShow[] => show.venue
      ? [{ date: show.date, title: show.title, venueName: show.venue.name, lat: show.venue.lat, lng: show.venue.lng }]
      : []),
    maxDriveMinutes: rows.rules?.maxDriveMinutes ?? null,
    regions: rows.rules?.regions ?? []
  };
}
