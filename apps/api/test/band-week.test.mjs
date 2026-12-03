import assert from "node:assert/strict";
import test from "node:test";
import bandWeek from "../dist/dashboard/band-week.js";

const { bandWeekWindow, upcomingAway } = bandWeek;

test("band week adds 14 local days across a DST change and uses local date labels", () => {
  const now = new Date("2032-03-10T02:30:49.123Z");
  assert.deepEqual(bandWeekWindow(now, "America/Chicago"), {
    until: new Date("2032-03-24T01:30:49.123Z"),
    fromDay: "2032-03-09",
    toDay: "2032-03-23"
  });
  assert.deepEqual(bandWeekWindow(now, "invalid zone"), bandWeekWindow(now));
});

test("away rows start inside the display window, merge in date order, and cap at 20", () => {
  const block = {
    bandMemberId: "member-a", bandMember: { name: "Test Player", email: "player@example.com" },
    startsOn: new Date("2032-03-08"), note: "Example private note"
  };
  const occurrences = Array.from({ length: 23 }, (_, index) => ({
    bandMemberId: `member-${index}`, bandMember: { name: `Test Player ${index}` },
    startsOn: `2032-03-${String(31 - index).padStart(2, "0")}`
  }));
  const rows = upcomingAway([block], occurrences, "2032-03-10");
  assert.equal(rows.length, 20);
  assert.deepEqual(rows[0], { bandMemberId: "member-a", name: "Test Player", date: "2032-03-10", recurring: false });
  assert.equal(rows.at(-1).date, "2032-03-27");
  assert.ok(rows.slice(1).every(({ recurring }) => recurring));
});
