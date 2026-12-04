import { z } from "zod";

/** Genres a venue books. Stored lowercased, trimmed and without repeats, in the order given. */
export const VENUE_GENRES_MAX = 10;
export const VENUE_GENRE_MAX_LENGTH = 40;

export function normalizeVenueGenres(values: readonly string[]) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const genre = value.trim().replace(/\s+/g, " ").toLowerCase();
    if (!genre || seen.has(genre)) continue;
    seen.add(genre);
    out.push(genre);
  }
  return out;
}

export const venueGenresSchema = z
  .array(z.string().max(VENUE_GENRE_MAX_LENGTH, `Keep each genre under ${VENUE_GENRE_MAX_LENGTH} characters`))
  .transform(normalizeVenueGenres)
  .refine((genres) => genres.length <= VENUE_GENRES_MAX, `Up to ${VENUE_GENRES_MAX} genres`);

/** "Rock, punk; Indie" → ["rock", "punk", "indie"]. */
export function parseVenueGenres(text: string) {
  return normalizeVenueGenres(text.split(/[,;\n]/));
}

export function formatVenueGenres(genres: readonly string[] | null | undefined) {
  return (genres ?? []).join(", ");
}
