import assert from "node:assert/strict";
import { test } from "node:test";
import { rehearsalEndsAt, rsvpSummary } from "../src/lib/rehearsals.ts";

test("duration is elapsed time across midnight and offset changes", () => {
  assert.equal(rehearsalEndsAt("2042-06-05T23:30:00Z", 1.5), "2042-06-06T01:00:00.000Z");
  assert.equal(rehearsalEndsAt("2026-03-08T01:30:00-06:00", 2), "2026-03-08T09:30:00.000Z");
});

test("RSVP summary counts every invited response", () => {
  assert.equal(rsvpSummary({ available: 3, unavailable: 0, tentative: 1, unknown: 1 }), "3 of 5 in");
  assert.equal(rsvpSummary({ available: 0, unavailable: 0, tentative: 0, unknown: 0 }), "0 of 0 in");
});
