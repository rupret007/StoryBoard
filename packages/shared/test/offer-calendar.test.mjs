import assert from "node:assert/strict";
import { test } from "node:test";
import { holdActiveFromDay, offerCalendarDay, showDateTiming } from "../dist/index.js";

const boundary = new Date("2027-03-12T04:30:00.000Z");

test("a clock time uses the event or band zone and does not assume Central", () => {
  assert.deepEqual(offerCalendarDay("2027-03-13", null), { day: "2027-03-13", timezoneUncertain: false });
  assert.deepEqual(offerCalendarDay(new Date("2027-03-13T12:00:00.000Z"), null), { day: "2027-03-13", timezoneUncertain: false });
  const instant = new Date("2027-03-12T04:30:00.000Z");
  assert.deepEqual(offerCalendarDay(instant, null), { day: "2027-03-12", timezoneUncertain: true });
  assert.deepEqual(offerCalendarDay(instant, "America/Chicago"), { day: "2027-03-11", timezoneUncertain: false });
  assert.deepEqual(offerCalendarDay(instant, "UTC"), { day: "2027-03-12", timezoneUncertain: false });
  assert.deepEqual(offerCalendarDay(instant, "Not/AZone"), { day: "2027-03-12", timezoneUncertain: true });
});

test("a missing zone leaves the boundary day uncertain and does not expire a hold as if it were Central", () => {
  assert.equal(showDateTiming("2027-03-11", boundary, null), "uncertain");
  assert.equal(showDateTiming("2027-03-11", boundary, "America/Chicago"), "current");
  assert.equal(showDateTiming("2027-03-11", boundary, "UTC"), "passed");
  assert.equal(showDateTiming("2027-03-09", boundary, null), "passed");
  assert.equal(showDateTiming("2027-03-14", boundary, null), "current");
  assert.equal(holdActiveFromDay(boundary, "America/Chicago"), "2027-03-11");
  assert.equal(holdActiveFromDay(boundary, "UTC"), "2027-03-12");
  const afternoon = new Date("2027-03-12T18:00:00.000Z");
  assert.equal(holdActiveFromDay(afternoon, null), "2027-03-11");
  assert.equal(holdActiveFromDay(afternoon, "America/Chicago"), "2027-03-12");
});
