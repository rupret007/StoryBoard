import {
  isBookingOptedOut, isDuplicateFirstPitch, renderBookingPitchText, splitPitchTemplate,
  starterPitchTemplates, type BookingOptOut
} from "@storyboard/shared";
import type { ArtistBookingProfile, Prisma } from "../generated/prisma/client";
import { pitchFacts } from "../booking/pitch-facts";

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

export function composeFirstPitch(artistName: string, profile: ArtistBookingProfile, prospect: Prospect,
  saved?: string, facts?: ReturnType<typeof pitchFacts>) {
  return composePitch(artistName, profile, prospect, saved, "pitch_first", facts);
}

export function composePitch(artistName: string, profile: ArtistBookingProfile | null, prospect: Prospect,
  saved?: string, kind: "pitch_first" | "pitch_followup" = "pitch_first", facts = pitchFacts(profile)) {
  const fallback = kind === "pitch_first" ? starterPitchTemplates[0] : starterPitchTemplates[1];
  const values = {
    artistName, contactName: prospect.contact?.fullName ?? "",
    prospectName: prospect.name, market: [prospect.city, prospect.region, prospect.country].filter(Boolean).join(", "),
    bookingPitch: profile?.bookingPitch ?? "", pressKitUrl: profile?.pressKitUrl ?? "", ...facts
  };
  const render = (text: string) => {
    const template = splitPitchTemplate(kind, text);
    return {
      subject: renderBookingPitchText(template.subjectTemplate, values),
      body: renderBookingPitchText(template.bodyTemplate, values)
    };
  };
  if (saved !== undefined) {
    try {
      const message = render(saved);
      if (kind === "pitch_first" || (message.subject && message.body)) return message;
    } catch (error) {
      if (kind === "pitch_first") throw error;
    }
  }
  return render(fallback.bodyTemplate);
}
