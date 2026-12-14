import assert from "node:assert/strict";
import test from "node:test";
import {
  BAND_DEFAULT_TIME_ZONE, bandAddDays, bandCalendarDay, bandDay, bandDayLabel, bandDaysBetween, bandInstantDay, bandShortDayLabel,
  bandShowTimeLabel, bandTimeZone
} from "../dist/index.js";

test("the band zone defaults to America/Chicago for missing or invalid zones", () => {
  assert.equal(BAND_DEFAULT_TIME_ZONE, "America/Chicago");
  assert.equal(bandTimeZone(null), "America/Chicago");
  assert.equal(bandTimeZone(""), "America/Chicago");
  assert.equal(bandTimeZone("Mars/Base"), "America/Chicago");
  assert.equal(bandTimeZone(" America/New_York "), "America/New_York");
});

test("today is the band's calendar day around midnight, not the UTC day", () => {
  // 11:30 PM CST on Dec 15 is already Dec 16 in UTC.
  assert.equal(bandDay(new Date("2026-12-16T05:30:00Z"), null), "2026-12-15");
  assert.equal(bandDay(new Date("2026-12-16T06:00:00Z"), null), "2026-12-16", "midnight Chicago starts the next day");
  assert.equal(bandDay(new Date("2026-12-16T05:30:00Z"), "UTC"), "2026-12-16");
});

test("a 7 PM Central rehearsal reads as its own night, not the next UTC day", () => {
  const rehearsal = new Date("2026-12-16T01:00:00Z"); // Dec 15, 7:00 PM CST
  assert.equal(bandInstantDay(rehearsal, null), "2026-12-15");
  assert.equal(bandCalendarDay(rehearsal, null), "2026-12-15");
  assert.match(bandShowTimeLabel(rehearsal, null, null), /Tue, Dec 15, 2026, 7:00\s?PM CST/);
});

test("a 6 PM Central show stored at exactly midnight UTC stays on its night as an instant", () => {
  const show = new Date("2026-12-16T00:00:00Z"); // Dec 15, 6:00 PM CST
  assert.equal(bandInstantDay(show, "America/Chicago"), "2026-12-15");
  // A date-like field saved at midnight UTC is a recorded calendar day and keeps it.
  assert.equal(bandCalendarDay(show, "America/Chicago"), "2026-12-16");
  assert.equal(bandCalendarDay(new Date("2026-12-18T12:00:00Z"), "Pacific/Honolulu"), "2026-12-18", "noon UTC keeps its day in every US zone");
});

test("days stay whole across DST changes", () => {
  // US DST began Mar 8, 2026 and ends Nov 1, 2026.
  assert.equal(bandDay(new Date("2026-03-08T07:30:00Z"), null), "2026-03-08", "1:30 AM CST on the spring-forward day");
  assert.equal(bandDay(new Date("2026-03-09T04:59:00Z"), null), "2026-03-08", "11:59 PM CDT the same day");
  assert.equal(bandDay(new Date("2026-11-02T05:30:00Z"), null), "2026-11-01", "11:30 PM CST after fall-back");
  assert.equal(bandDaysBetween("2026-03-07", "2026-03-09"), 2);
  assert.equal(bandDaysBetween("2026-10-31", "2026-11-02"), 2);
  assert.equal(bandAddDays("2026-03-07", 2), "2026-03-09");
  assert.equal(bandAddDays("2026-12-31", 1), "2027-01-01");
  assert.match(bandShowTimeLabel(new Date("2026-07-04T00:30:00Z"), null, null), /Fri, Jul 3, 2026, 7:30\s?PM CDT/);
});

test("an event's own zone wins over the band's", () => {
  assert.equal(bandInstantDay(new Date("2026-12-16T05:30:00Z"), "America/Chicago", "America/New_York"), "2026-12-16");
  assert.equal(bandInstantDay(new Date("2026-12-16T05:30:00Z"), "America/Chicago", "bad/zone"), "2026-12-15");
  assert.equal(bandInstantDay(null, null), null);
  assert.equal(bandInstantDay("2026-12-15", null), "2026-12-15");
});

test("day labels read the calendar day as written", () => {
  assert.equal(bandDayLabel("2027-03-01"), "Mon, Mar 1, 2027");
  assert.equal(bandShortDayLabel("2026-12-15"), "Dec 15, 2026");
});
