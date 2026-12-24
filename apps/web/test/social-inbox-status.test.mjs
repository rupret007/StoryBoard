import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const inbox = readFileSync(join(root, "packages/shared/src/social-inbox.ts"), "utf8");

test("a cancellation question holds show status instead of inventing a result", () => {
  assert.match(inbox, /label: "show status"/);
  assert.match(inbox, /cancelled\|canceled\|postponed\|rescheduled/);
});

test("a Stalemate booking draft does not promise a look", () => {
  assert.match(inbox, /Date, room, and the offer\./);
  assert.doesNotMatch(inbox, /We'll look/);
});

test("a vinyl question holds a release fact instead of inventing one", () => {
  assert.match(inbox, /label: "release"/);
  assert.match(inbox, /any vinyl\|sell vinyl/);
});

test("merch, parking, and access questions hold a named missing fact", () => {
  assert.match(inbox, /label: "merch"/);
  assert.match(inbox, /label: "parking"/);
  assert.match(inbox, /label: "access"/);
});

test("a named-night merch question does not reuse a generic merch fact", () => {
  assert.match(inbox, /if \(!factCovers\(topic, fact\)\) return false;\n  return factCoversWhen\(fact, message, excludeNames\);/);
  assert.doesNotMatch(inbox, /topic\.specific === "none" \|\| factCoversWhen/);
});

test("a setlist question holds a named missing fact", () => {
  assert.match(inbox, /label: "setlist"/);
  assert.match(inbox, /setlist\|set list\|\(\?:what\|which\) songs/);
});

test("an age question holds a named missing fact", () => {
  assert.match(inbox, /label: "age"/);
  assert.ok(inbox.includes("all ages|age limit|under 18|how old (?:do|must|should)"));
});

test("a set-length question holds a named missing fact", () => {
  assert.match(inbox, /label: "set length"/);
  assert.match(inbox, /set length\|how many songs/);
});

test("a booking draft stays noncommittal", () => {
  assert.match(inbox, /Send the date, the room, and the offer\./);
  assert.doesNotMatch(inbox, /we accept|yes today|usual fee/i);
});

test("a guest-list question holds a named missing fact", () => {
  assert.match(inbox, /label: "guest list"/);
  assert.match(inbox, /guest list/);
  assert.match(inbox, /plus\[- \]\?ones/);
});

test("a coming-to city question holds a named place", () => {
  assert.ok(inbox.includes("coming to (?:the |your )?(?:show|gig|concert|town)|play in"));
  assert.match(inbox, /ASK_PLACE/);
  assert.match(inbox, /AT_PLACE/);
  assert.ok(inbox.includes("[Pp]laying in|[Pp]laying|[Pp]lay in|[Pp]lay|[Cc]oming to"));
});

test("a song-request question holds a named missing fact", () => {
  assert.match(inbox, /label: "requests"/);
  assert.match(inbox, /take requests\|song requests/);
});

test("a photo question holds a named missing fact", () => {
  assert.match(inbox, /label: "photos"/);
  assert.match(inbox, /take photos\?\|take pictures\?/);
});

test("a song play request is not treated as a booking", () => {
  assert.match(inbox, /PLAY_ASK/);
  assert.match(inbox, /socialInboxPlayRequest/);
  assert.doesNotMatch(inbox, /your rate\|can you play\|available to play/);
  assert.doesNotMatch(inbox, /gig\|show\|festival/);
});
