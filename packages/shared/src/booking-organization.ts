/**
 * Promoters, venue groups, festivals and agencies that book several rooms.
 * Per band. Linking a venue only groups it; nothing is contacted.
 */
import { z } from "zod";

export const BOOKING_ORGANIZATION_KINDS = ["promoter", "venue_group", "festival", "agency", "other"] as const;
export type BookingOrganizationKind = (typeof BOOKING_ORGANIZATION_KINDS)[number];
export const BOOKING_ORGANIZATION_KIND_LABELS: Record<BookingOrganizationKind, string> = {
  promoter: "Promoter",
  venue_group: "Venue group",
  festival: "Festival",
  agency: "Agency",
  other: "Other"
};
export const BOOKING_ORGANIZATION_MAX_VENUES = 50;

const name = z.string().trim().min(1, "Give it a name").max(120);
const notes = z.string().trim().max(1000).nullable();

export const bookingOrganizationCreateSchema = z.object({
  name,
  kind: z.enum(BOOKING_ORGANIZATION_KINDS).default("promoter"),
  notes: notes.optional()
}).strict();
export type BookingOrganizationCreateInput = z.infer<typeof bookingOrganizationCreateSchema>;

export const bookingOrganizationPatchSchema = z.object({
  name: name.optional(),
  kind: z.enum(BOOKING_ORGANIZATION_KINDS).optional(),
  notes: notes.optional()
}).strict().refine((value) => Object.keys(value).length > 0, { message: "Nothing to change" });
export type BookingOrganizationPatchInput = z.infer<typeof bookingOrganizationPatchSchema>;

/** The full list of this band's venues the organization books. Replaces the current list. */
export const bookingOrganizationVenuesSchema = z.object({
  venueIds: z.array(z.string().trim().min(1).max(64)).max(BOOKING_ORGANIZATION_MAX_VENUES)
    .refine((ids) => new Set(ids).size === ids.length, { message: "Each venue once" })
}).strict();
export type BookingOrganizationVenuesInput = z.infer<typeof bookingOrganizationVenuesSchema>;

export type BookingOrganizationSummary = {
  venueCount: number;
  /** Non-cancelled gigs at its rooms that already happened. */
  showsPlayed: number;
  /** Non-cancelled gigs at its rooms still ahead. */
  showsAhead: number;
  /** Bookings at its rooms that are not closed. */
  openBookings: number;
  /** Rooms marked do not contact. */
  doNotContact: number;
};

export function bookingOrganizationSummary(venues: readonly {
  doNotContact: boolean;
  gigs: readonly { startsAt: Date | string | null; status: string }[];
  bookings: readonly { stage: string }[];
}[], now: Date): BookingOrganizationSummary {
  let showsPlayed = 0;
  let showsAhead = 0;
  let openBookings = 0;
  for (const venue of venues) {
    for (const gig of venue.gigs) {
      if (gig.status === "cancelled" || !gig.startsAt) continue;
      const at = gig.startsAt instanceof Date ? gig.startsAt.getTime() : Date.parse(gig.startsAt);
      if (!Number.isFinite(at)) continue;
      if (at <= now.getTime()) showsPlayed += 1; else showsAhead += 1;
    }
    openBookings += venue.bookings.filter((booking) => booking.stage !== "closed").length;
  }
  return { venueCount: venues.length, showsPlayed, showsAhead, openBookings, doNotContact: venues.filter((venue) => venue.doNotContact).length };
}
