import { z } from "zod";

// Older campaign revisions have only an evidence hash. A missing field means
// we cannot tell which fact changed, while null is a known, unlisted venue.
export const campaignHistory = z.array(z.object({
  caption: z.string(), tags: z.array(z.string()), evidence: z.string(), venue: z.string().nullable().optional()
}));

export function campaignVenue(show: { locationName: string | null; venue: { name: string } | null }) {
  return show.locationName?.trim() || show.venue?.name.trim() || null;
}

export function captionVenueChange(previous: string | null | undefined, current: string | null) {
  if (previous === undefined || previous?.toLowerCase() === current?.toLowerCase()) return null;
  return { previous, current };
}
