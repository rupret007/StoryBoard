import {
  isBookingOptedOut, isDuplicateFirstPitch, renderBookingTemplate, splitPitchTemplate,
  starterPitchTemplates, type BookingOptOut
} from "@storyboard/shared";
import type { ArtistBookingProfile, Prisma } from "../generated/prisma/client";

export const pitchProspectInclude = {
  contact: { select: { id: true, email: true, fullName: true } },
  venue: { select: { capacity: true } }
} as const;

export const qualifiedPitchProspect = (artistId: string): Prisma.BookingProspectWhereInput => ({
  artistId, status: "qualified", contact: { artistId, email: { not: null } },
  OR: [{ venueId: null }, { venue: { artistId } }]
});

type Prospect = Prisma.BookingProspectGetPayload<{ include: typeof pitchProspectInclude }>;
export type PitchIdentity = { venueId: string; email: string };

const normalize = (value: string) => value.trim().toLowerCase();

// Qualified records can lack capacity or genre evidence. Reject known mismatches,
// and use the home city when a region is unavailable on either side.
export function fitsBookingProfile(prospect: Prospect, profile: ArtistBookingProfile) {
  const { homeCity, homeRegion, homeCountry, targetCapacityMin, targetCapacityMax } = profile;
  const matches = (left: string, right: string) => normalize(left) === normalize(right);
  if (homeCountry && prospect.country && !matches(homeCountry, prospect.country)) return false;
  if (homeRegion && prospect.region) {
    if (!matches(homeRegion, prospect.region)) return false;
  } else if (homeCity && !matches(homeCity, prospect.city)) return false;

  const capacity = prospect.capacity ?? prospect.venue?.capacity;
  if (capacity != null && (capacity < (targetCapacityMin ?? 0) || capacity > (targetCapacityMax ?? Infinity))) return false;
  const metadata = prospect.sourceMetadata;
  const genres = metadata && typeof metadata === "object" && !Array.isArray(metadata) && metadata.genres;
  const knownGenres = Array.isArray(genres) ? genres.filter((genre): genre is string => typeof genre === "string" && !!genre.trim()) : [];
  return !knownGenres.length || !profile.genres.length ||
    knownGenres.some((genre) => profile.genres.some((target) => matches(genre, target)));
}

export function selectFirstPitchTargets(prospects: Prospect[], profile: ArtistBookingProfile,
  history: readonly PitchIdentity[], optOuts: readonly BookingOptOut[], limit: number) {
  const selected = [];
  const seen = [...history];
  for (const prospect of prospects) {
    if (selected.length >= limit) break;
    const email = normalize(prospect.contact?.email ?? "");
    const target = { email, venueId: prospect.venueId ?? prospect.id };
    const prospectIdentity = { email, venueId: prospect.id };
    if (!email || !fitsBookingProfile(prospect, profile) || isBookingOptedOut(email, optOuts) ||
      isDuplicateFirstPitch(target, seen) || isDuplicateFirstPitch(prospectIdentity, seen)) continue;
    selected.push({ prospect, target });
    seen.push(target, prospectIdentity);
  }
  return selected;
}

export function composeFirstPitch(artistName: string, profile: ArtistBookingProfile, prospect: Prospect, saved?: string) {
  const template = splitPitchTemplate("pitch_first", saved ?? starterPitchTemplates[0].bodyTemplate);
  // TODO: Wire in verified EPK facts when the builder lands. See docs/booking-agent.md.
  const values = {
    artistName, contactName: prospect.contact?.fullName ?? "",
    prospectName: prospect.name, market: [prospect.city, prospect.region, prospect.country].filter(Boolean).join(", "),
    bookingPitch: profile.bookingPitch ?? "", pressKitUrl: profile.pressKitUrl ?? ""
  };
  return {
    subject: renderBookingTemplate(template.subjectTemplate, values).trim(),
    body: renderBookingTemplate(template.bodyTemplate, values).trim()
  };
}
