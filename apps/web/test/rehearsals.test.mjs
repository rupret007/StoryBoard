import assert from "node:assert/strict";
import { test } from "node:test";
import { formatRehearsalSuggestion, rehearsalEndsAt, rehearsalQueryRange, rsvpSummary, suggestionWeekdays } from "../src/lib/rehearsals.ts";

test("duration is elapsed time across midnight and offset changes", () => {
  assert.equal(rehearsalEndsAt("2042-06-05T23:30:00Z", 1.5), "2042-06-06T01:00:00.000Z");
  assert.equal(rehearsalEndsAt("2026-03-08T01:30:00-06:00", 2), "2026-03-08T09:30:00.000Z");
});

test("RSVP summary counts every invited response", () => {
  assert.equal(rsvpSummary({ available: 3, unavailable: 0, tentative: 1, unknown: 1 }), "3 of 5 in");
  assert.equal(rsvpSummary({ available: 0, unavailable: 0, tentative: 0, unknown: 0 }), "0 of 0 in");
});

test("labels display the weekday and times in the rehearsal timezone", () => {
  assert.equal(formatRehearsalSuggestion({
    date: "2026-12-08", startsAt: "2026-12-09T01:00:00Z", endsAt: "2026-12-09T03:00:00Z", timezone: "America/Chicago"
  }), "Tue, Dec 8 · 7:00 PM–9:00 PM");
});

test("a rehearsal window opened at 7 PM Central starts on that Central day", () => {
  const sevenPmCentral = new Date("2026-12-13T01:00:00.000Z");
  assert.deepEqual(rehearsalQueryRange(sevenPmCentral, "America/Chicago", 14), {
    from: "2026-12-12",
    to: "2026-12-26"
  });
  assert.equal(rehearsalQueryRange(sevenPmCentral, "UTC", 0).from, "2026-12-13");
});

test("weekday form values keep Monday through Sunday numbering with Sunday as zero", () => {
  const data = new FormData();
  assert.equal(suggestionWeekdays(data), "");
  for (const day of ["1", "3", "0"]) data.append("weekdays", day);
  assert.equal(suggestionWeekdays(data), "1,3,0");
});
