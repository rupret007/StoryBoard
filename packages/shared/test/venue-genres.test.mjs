import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { venueGenresSchema, parseVenueGenres, formatVenueGenres, normalizeVenueGenres, VENUE_GENRES_MAX } =
  await import(pathToFileURL(join(dir, "../dist/index.js")).href);

test("genres are trimmed, lowercased, de-duplicated and keep their order", () => {
  assert.deepEqual(normalizeVenueGenres([" Rock ", "punk", "ROCK", "", "Alt  Country"]), ["rock", "punk", "alt country"]);
  assert.deepEqual(parseVenueGenres("Rock, punk; Indie\nrock"), ["rock", "punk", "indie"]);
  assert.deepEqual(parseVenueGenres("  "), []);
  assert.equal(formatVenueGenres(["rock", "punk"]), "rock, punk");
  assert.equal(formatVenueGenres(undefined), "");
});

test("the schema normalizes and limits count and length", () => {
  assert.deepEqual(venueGenresSchema.parse(["Jazz", "jazz ", "Blues"]), ["jazz", "blues"]);
  assert.equal(venueGenresSchema.safeParse(Array.from({ length: VENUE_GENRES_MAX + 1 }, (_, i) => `g${i}`)).success, false);
  assert.equal(venueGenresSchema.safeParse(Array.from({ length: 12 }, () => "same")).success, true, "repeats collapse before the count");
  assert.equal(venueGenresSchema.safeParse(["x".repeat(41)]).success, false);
  assert.equal(venueGenresSchema.safeParse("rock").success, false);
});
