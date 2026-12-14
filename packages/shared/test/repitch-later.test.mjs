import assert from "node:assert/strict";
import test from "node:test";
import { REPITCH_LATER_DEFAULT_DAYS, UNSETTLED_HINT_LIMIT, readRepitchLater, repitchLaterCopy, unsettledShowsHint } from "../dist/index.js";

const RECEIVED = "2026-12-13";

test("a season to come back in becomes the first day of that season", () => {
  assert.deepEqual(readRepitchLater("Love the tape. Try us again in the spring!", RECEIVED), { phrase: "in the spring", repitchOn: "2027-03-01" });
  assert.equal(readRepitchLater("We're full this winter, try us in spring.", RECEIVED)?.repitchOn, "2027-03-01", "the busy season is not the re-pitch season");
  assert.equal(readRepitchLater("Reach back out in the fall", RECEIVED)?.repitchOn, "2027-09-01");
  assert.equal(readRepitchLater("Hit us up next summer", "2026-07-10")?.repitchOn, "2027-06-01", "a season already under way means next year's");
});

test("a season said while it is still going stays inside this season, and nothing lands more than a year out", () => {
  assert.equal(readRepitchLater("Try us again in the spring", "2026-03-15")?.repitchOn, "2026-04-01");
  assert.equal(readRepitchLater("Try us again in the spring", "2026-05-20")?.repitchOn, "2026-05-31");
  assert.equal(readRepitchLater("Try us again in the winter", "2026-01-15")?.repitchOn, "2026-02-01");
  assert.equal(readRepitchLater("Try us again in the winter", "2026-12-13")?.repitchOn, "2027-01-01");
  assert.equal(readRepitchLater("Hit us up next summer", "2026-07-10")?.repitchOn, "2027-06-01", "next still means next year's season");
  assert.equal(readRepitchLater("Try us in 18 months", "2026-12-13")?.repitchOn, "2027-12-13");
  assert.equal(readRepitchLater("Try us next year", "2026-01-01")?.repitchOn, "2027-01-01");
});

test("spans, months and plain later all give a future day", () => {
  assert.equal(readRepitchLater("Check back in a couple months", RECEIVED)?.repitchOn, "2027-02-13");
  assert.equal(readRepitchLater("Ask again in 3 weeks", RECEIVED)?.repitchOn, "2027-01-03");
  assert.equal(readRepitchLater("Circle back after March", RECEIVED)?.repitchOn, "2027-03-01");
  const later = readRepitchLater("Not right now, maybe later", RECEIVED);
  assert.ok(later && later.repitchOn > RECEIVED);
  assert.equal(later.repitchOn, "2027-02-11", `${REPITCH_LATER_DEFAULT_DAYS} days out`);
});

test("a hard no or a busy season alone is not a re-pitch", () => {
  assert.equal(readRepitchLater("We're fully booked this winter.", RECEIVED), null);
  assert.equal(readRepitchLater("Not a fit for our room, thanks.", RECEIVED), null);
  assert.equal(readRepitchLater("", RECEIVED), null);
});

test("the copy says nurture with the re-pitch day, never drop", () => {
  const copy = repitchLaterCopy({ phrase: "in the spring", repitchOn: "2027-03-01" });
  assert.match(copy, /Re-pitch on Mon, Mar 1, 2027/);
  assert.match(copy, /nurture, not drop/);
});

const show = (id, startsAt, over = {}) => ({ id, title: `Show ${id}`, status: "confirmed", startsAt, settlement: null, guaranteeMinor: 40000, currency: "USD", ...over });

test("unsettled past shows become a settle hint, newest first, on the band's day", () => {
  const now = new Date("2026-12-13T18:00:00Z");
  const hint = unsettledShowsHint([
    show("old", "2026-11-20T02:00:00Z"),
    show("recent", "2026-12-12T00:00:00Z", { attendance: 90 }), // 6 PM CST Dec 11
    show("done", "2026-12-05T02:00:00Z", { settlement: { status: "finalized" } }),
    show("future", "2026-12-20T02:00:00Z"),
    show("ancient", "2026-08-01T02:00:00Z")
  ], now, "America/Chicago");
  assert.equal(hint.total, 2);
  assert.deepEqual(hint.shows.map((row) => [row.eventId, row.date]), [["recent", "2026-12-11"], ["old", "2026-11-19"]]);
  assert.match(hint.shows[0].href, /recent/);
  assert.equal(unsettledShowsHint([show("done", "2026-12-05T02:00:00Z", { settlement: { status: "finalized" } })], now, null), null);
  const many = unsettledShowsHint(Array.from({ length: 5 }, (_, i) => show(`s${i}`, `2026-12-0${i + 1}T02:00:00Z`)), now, null);
  assert.equal(many.total, 5);
  assert.equal(many.shows.length, UNSETTLED_HINT_LIMIT);
});
