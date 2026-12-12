import assert from "node:assert/strict";
import test from "node:test";
import {
  formatBandLocalDate,
  formatBandLocalDateTime,
  nextBandShowTimeZone,
  safeTimeZone
} from "../src/lib/band-local-time.ts";

const evening = "2026-12-13T01:30:00.000Z";

test("band-local dates stay on the Central evening and reject bad values", () => {
  assert.equal(formatBandLocalDate(evening, "America/Chicago"), "Dec 12, 2026");
  assert.equal(formatBandLocalDate(evening), "Dec 12, 2026");
  assert.equal(formatBandLocalDate(evening, "UTC"), "Dec 13, 2026");
  assert.equal(formatBandLocalDate(evening, "Not/AZone"), "Dec 12, 2026");
  assert.equal(formatBandLocalDate(evening, ""), "Dec 12, 2026");
  assert.equal(safeTimeZone("America/Chicago"), "America/Chicago");
  assert.equal(safeTimeZone("Not/AZone"), "America/Chicago");
  assert.equal(formatBandLocalDate("not-a-date"), "Date unavailable");
  assert.equal(formatBandLocalDate(""), "Date unavailable");
  assert.equal(formatBandLocalDate(null), "Date unavailable");
  assert.equal(formatBandLocalDateTime("not-a-date", "America/Chicago"), "Date unavailable");
  const clock = formatBandLocalDateTime(evening, "America/Chicago");
  assert.match(clock, /Dec 12, 2026/);
  assert.match(clock, /7:30 PM/);
  assert.equal(clock.includes("Dec 13"), false);
});

test("invite dates follow the next confirmed show timezone", () => {
  const now = new Date("2026-12-12T18:00:00.000Z");
  const events = [
    { type: "gig", status: "completed", startsAt: "2026-12-12T01:00:00.000Z", timezone: "Pacific/Honolulu" },
    { type: "gig", status: "cancelled", startsAt: "2026-12-13T01:00:00.000Z", timezone: "UTC" },
    { type: "rehearsal", status: "confirmed", startsAt: "2026-12-13T00:00:00.000Z", timezone: "UTC" },
    { type: "gig", status: "confirmed", startsAt: "2026-12-20T02:00:00.000Z", timezone: "America/New_York" },
    { type: "gig", status: "confirmed", startsAt: "2026-12-18T02:00:00.000Z", timezone: "  America/Denver  " }
  ];
  assert.equal(nextBandShowTimeZone(events, now), "America/Denver");
  assert.equal(nextBandShowTimeZone([{ type: "gig", status: "confirmed", startsAt: "2026-12-20T02:00:00.000Z", timezone: "Not/AZone" }], now), "America/Chicago");
  assert.equal(nextBandShowTimeZone([], now), "America/Chicago");
  assert.equal(nextBandShowTimeZone(null, now), "America/Chicago");
});
