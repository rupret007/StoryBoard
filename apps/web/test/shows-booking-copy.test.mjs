import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/app/(app)/operations/operations-show-control.tsx", import.meta.url), "utf8");

test("Shows omits the preamble above the Show, Set and Booking cards", () => {
  const copy = source.replaceAll("&apos;", "'").replace(/\s+/g, " ");
  assert.ok(!/>\s*what's recorded\s*</i.test(copy), "Unexpected What's recorded heading");
  assert.ok(!/why this action is first/i.test(copy), "Unexpected action heading");
  assert.ok(!/show, set, and booking records support the priority above/i.test(copy), "Unexpected priority explanation");
  assert.ok(!/these cards are evidence, not extra action choices/i.test(copy), "Unexpected card explanation");
});

test("Booking has no standalone pitch disclaimer before the record", () => {
  const card = source.match(/>Booking<\/p>(.*?)<\/SurfaceCard>/s)?.[1];
  assert.ok(card, "Expected the Booking card");
  const title = card.indexOf("{control.booking.title}");
  assert.ok(title >= 0, "Expected the booking title");
  assert.doesNotMatch(card.slice(0, title), /NO_AUTO_PITCH_COPY|BandDuder will not send a pitch/i);
});
