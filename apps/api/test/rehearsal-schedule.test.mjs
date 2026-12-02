import assert from "node:assert/strict";
import { test } from "node:test";
import schedule from "../dist/operations/rehearsal-schedule.js";

const { overlaps, rehearsalQuery } = schedule;

test("overlaps compares instants, treats touching edges as free, and defaults both missing ends to two hours", () => {
  const start = new Date("2042-06-05T19:00:00-05:00");
  const before = new Date("2042-06-06T01:59:59Z");
  const edge = new Date("2042-06-06T02:00:00Z");
  assert.equal(overlaps(start, undefined, before, null), true);
  assert.equal(overlaps(start, null, edge, undefined), false);
  assert.equal(overlaps(before, edge, start, before), false);
  assert.equal(overlaps(before, edge, start, edge), true);
  assert.equal(overlaps(before, before, start, edge), false);
});

test("the rehearsal list accepts exactly 92 inclusive days", () => {
  assert.equal(rehearsalQuery.safeParse({ from: "2042-01-01", to: "2042-04-02" }).success, true);
  assert.equal(rehearsalQuery.safeParse({ from: "2042-01-01", to: "2042-04-03" }).success, false);
});
