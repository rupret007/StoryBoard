import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calendarMonthRange, calendarMonthWeeks, calendarToday, groupCalendarEvents, isCalendarMonth, shiftCalendarMonth } from "../src/lib/calendar.ts";

const dateKey = (date) => date.toISOString().slice(0, 10);

test("month weeks start on Sunday and include leap day and adjacent dates", () => {
  const weeks = calendarMonthWeeks("2040-02");
  assert.equal(weeks.length, 5);
  assert.ok(weeks.every((week) => week.length === 7 && week[0].getUTCDay() === 0));
  assert.deepEqual(weeks[0].map(dateKey), [
    "2040-01-29", "2040-01-30", "2040-01-31", "2040-02-01", "2040-02-02", "2040-02-03", "2040-02-04"
  ]);
  assert.deepEqual(weeks.at(-1).map(dateKey), [
    "2040-02-26", "2040-02-27", "2040-02-28", "2040-02-29", "2040-03-01", "2040-03-02", "2040-03-03"
  ]);
  assert.deepEqual(calendarMonthRange("2040-02"), { from: "2040-02-01", to: "2040-02-29" });
  assert.equal(calendarMonthWeeks("2026-02").length, 4);
  assert.equal(calendarMonthWeeks("2026-05").length, 6);
  assert.equal(shiftCalendarMonth("2040-01", -1), "2039-12");
  assert.equal(shiftCalendarMonth("2040-12", 1), "2041-01");
  assert.ok(isCalendarMonth("2040-12"));
  assert.ok(!isCalendarMonth("2040-13"));
});

test("today at 7 PM Central is the Central date, including when the band zone is missing", () => {
  const sevenPmCentral = new Date("2026-12-13T01:00:00.000Z");
  assert.equal(calendarToday(sevenPmCentral, "America/Chicago"), "2026-12-12");
  assert.equal(calendarToday(sevenPmCentral, null), "2026-12-12");
  assert.equal(calendarToday(sevenPmCentral, "UTC"), "2026-12-13");
  const page = readFileSync(new URL("../src/app/(app)/calendar/page.tsx", import.meta.url), "utf8");
  assert.match(page, /const today = calendarToday\(/);
  assert.match(page, /min-h-11 items-center rounded-md/);
  assert.doesNotMatch(page, /const today = new Date\(\)\.toISOString\(\)/);
});

test("agenda groups by recorded local day and preserves event order within a day", () => {
  const events = [
    { id: "a", startsAt: "2042-06-05T06:00:00Z", localDate: "2042-06-05" },
    { id: "b", startsAt: "2042-06-05T06:15:00Z", localDate: "2042-06-04" },
    { id: "c", startsAt: "2042-06-06T06:00:00Z", localDate: "2042-06-05" }
  ];
  assert.deepEqual([...groupCalendarEvents(events)], [
    ["2042-06-04", [events[1]]],
    ["2042-06-05", [events[0], events[2]]]
  ]);
  assert.equal(groupCalendarEvents([]).size, 0);
});
