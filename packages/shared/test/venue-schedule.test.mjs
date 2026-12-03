// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
import assert from "node:assert/strict";
import test from "node:test";
import shared from "../dist/index.js";

const { programmingWindow, suggestNextContact, venueSchedulingFields } = shared;
const windowFor = (months, date, zone = "UTC") => programmingWindow(months, new Date(date), zone);

test("the programming window wraps into a new year and includes day 60", () => {
  assert.deepEqual(windowFor([2, 11], "2026-11-29"), { state: "open_now", nextOpenMonth: 11, monthsUntil: 0 });
  assert.deepEqual(windowFor([2, 11], "2026-12-02"), { state: "closed", nextOpenMonth: 2, monthsUntil: 2 });
  assert.deepEqual(windowFor([2, 11], "2026-12-03"), { state: "opens_soon", nextOpenMonth: 2, monthsUntil: 2 });
  assert.deepEqual(windowFor([], "2026-12-03"), { state: "unknown", nextOpenMonth: null, monthsUntil: null });
});

test("leap day counts toward March and month boundaries use the band's local day", () => {
  assert.equal(windowFor([5], "2028-02-29").state, "closed");
  assert.equal(windowFor([3], "2028-02-29").state, "opens_soon");
  assert.equal(windowFor([3], "2028-03-01T00:30:00Z", "America/Chicago").state, "opens_soon");
  assert.equal(windowFor([3], "2028-03-01T00:30:00Z", "UTC").state, "open_now");
});

test("scheduling fields reject repeat, out-of-range and fractional months and long notes", () => {
  for (const months of [[2, 2], [0], [13], [1.5], Array(13).fill(1)]) {
    assert.equal(venueSchedulingFields.programmingMonths.safeParse(months).success, false);
  }
  assert.equal(venueSchedulingFields.seasonNotes.safeParse("a".repeat(501)).success, false);
});

test("contact suggestions keep the earlier date and suppress terminal stages", () => {
  const now = new Date("2030-06-15T12:00:00Z");
  const window = programmingWindow([7], now, "UTC");
  const input = { now, window, lastContactedAt: new Date("2030-06-12T12:00:00Z") };
  assert.equal(suggestNextContact(input).toISOString(), "2030-06-22T12:00:00.000Z");
  assert.equal(suggestNextContact({ ...input, cadenceDays: 4 }).toISOString(), "2030-06-16T12:00:00.000Z");
  assert.equal(suggestNextContact({ ...input, window: programmingWindow([], now, "UTC") }).toISOString(), "2030-07-12T12:00:00.000Z");
  for (const stage of ["confirmed", "declined", "closed", "do-not-contact"]) {
    assert.equal(suggestNextContact({ ...input, stage }), null);
  }
  assert.equal(suggestNextContact({ ...input, lastContactedAt: null, window: programmingWindow([], now, "UTC") }), null);
});
