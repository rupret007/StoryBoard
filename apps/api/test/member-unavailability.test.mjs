import { createRequire } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const { timeOffCreate, timeOffQuery, eventLocalDate, schedulingConflicts } = require("../dist/operations/member-unavailability.js");

test("time off validates actual calendar days, inclusive range length, and note length", () => {
  const input = { bandMemberId: "example-player", startsOn: "2032-01-01", endsOn: "2032-12-31" };
  assert.equal(timeOffCreate.safeParse(input).success, true); // Leap year, 366 inclusive days
  for (const fields of [
    { endsOn: "2033-01-01" }, { endsOn: "2031-12-31" }, { startsOn: "2032-02-30" },
    { startsOn: "2032-1-01" }, { startsOn: "0000-01-01" }, { endsOn: "2032-01-01T00:00:00Z" },
    { note: "x".repeat(201) }
  ]) assert.equal(timeOffCreate.safeParse({ ...input, ...fields }).success, false, JSON.stringify(fields));
  assert.equal(timeOffQuery.safeParse({ from: "2032-01-01" }).success, true);
  assert.equal(timeOffQuery.safeParse({ from: "2032-01-02", to: "2032-01-01" }).success, false);
  assert.equal(timeOffQuery.safeParse({ to: "2031-02-29" }).success, false);
});

test("the recorded event timezone can shift the start date, with UTC fallback", () => {
  const startsAt = new Date("2032-06-06T01:00:00Z");
  assert.equal(eventLocalDate({ startsAt, timezone: "America/Chicago" }), "2032-06-05");
  for (const timezone of [null, "  ", "Invalid/Zone"]) {
    assert.equal(eventLocalDate({ startsAt, timezone }), "2032-06-06");
  }
  assert.equal(eventLocalDate({ startsAt: null }), null);
});

test("inclusive ranges merge with event responses and suppress duplicate warnings", () => {
  const block = { bandMemberId: "player-a", bandMember: { name: "Example Player A" }, startsOn: new Date("2032-06-05"), endsOn: new Date("2032-06-07") };
  const participants = ["player-a", "player-b", "foreign-player"].map((id) => ({
    response: "unavailable", bandMember: { id, name: id, artistId: id === "foreign-player" ? "other-band" : "test-band" }
  }));
  for (const day of ["2032-06-05", "2032-06-06", "2032-06-07"]) {
    assert.deepEqual(schedulingConflicts("test-band", day, [block, block], participants), [
      { bandMemberId: "player-a", memberName: "Example Player A", startsOn: "2032-06-05", endsOn: "2032-06-07", source: "blocked_date" },
      { bandMemberId: "player-b", memberName: "player-b", startsOn: day, endsOn: day, source: "event_response" }
    ]);
  }
  for (const day of ["2032-06-04", "2032-06-08", null]) {
    assert.deepEqual(schedulingConflicts("test-band", day, [block]), []);
    assert.equal(schedulingConflicts("test-band", day, [block], participants).length, 2);
  }
});
