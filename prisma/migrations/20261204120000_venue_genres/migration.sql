-- Genres a venue books, so the venue fit score can compare them with the band's genres.
-- Additive with an empty default: existing rows and code are unaffected.
ALTER TABLE "Venue" ADD COLUMN "genres" TEXT[] DEFAULT ARRAY[]::TEXT[];
