import { outcomeVenueType, outcomeVenueTypeSignal, venueFitScore, venueOutcomeSummary, type OutcomeLearning } from "@storyboard/shared";
import type { Prisma } from "../generated/prisma/client";

export const venueFitProfileSelect = {
  targetCapacityMin: true, targetCapacityMax: true, typicalDraw: true, genres: true
} satisfies Prisma.ArtistBookingProfileSelect;

export function venueFitFields(artistId: string, now: Date) {
  return {
    capacity: true, driveMinutesFromBase: true, relationshipTier: true, genres: true,
    bookingProspects: { where: { artistId }, orderBy: { id: "asc" }, take: 5, select: { websiteUrl: true, kind: true } },
    events: { where: { artistId, status: { not: "cancelled" }, startsAt: { lt: now } }, select: { id: true } },
    touches: {
      where: { artistId, kind: { in: ["call", "in_person", "show_outcome"] } },
      orderBy: [{ occurredOn: "desc" }, { id: "asc" }], take: 50,
      select: { kind: true, occurredOn: true, paidAsAgreed: true, wouldRebook: true }
    }
  } satisfies Prisma.VenueSelect;
}

type FitVenue = Prisma.VenueGetPayload<{ select: ReturnType<typeof venueFitFields> }>;
type FitProfile = Prisma.ArtistBookingProfileGetPayload<{ select: typeof venueFitProfileSelect }>;

export function scoreRecordedVenueFit(venue: FitVenue, profile: FitProfile | null, maxDriveMinutes: number | null, learning: OutcomeLearning | null) {
  const kind = venue.bookingProspects.find((prospect) => prospect.kind !== "venue")?.kind ?? "venue";
  const outcome = venueOutcomeSummary(venue.events.length, venue.touches.filter((row) => row.kind === "show_outcome").map((row) => ({
    paidAsAgreed: row.paidAsAgreed, wouldRebook: row.wouldRebook, occurredOn: row.occurredOn.toISOString().slice(0, 10)
  })));
  return venueFitScore({
    capacity: venue.capacity,
    targetCapacityMin: profile?.targetCapacityMin ?? null,
    targetCapacityMax: profile?.targetCapacityMax ?? null,
    typicalDraw: profile?.typicalDraw ?? null,
    driveMinutes: venue.driveMinutesFromBase,
    maxDriveMinutes,
    bandGenres: profile?.genres ?? [],
    venueGenres: venue.genres,
    ...outcome,
    tier: venue.relationshipTier,
    learned: learning ? outcomeVenueTypeSignal(learning, outcomeVenueType(kind, venue.capacity)) : null
  });
}
