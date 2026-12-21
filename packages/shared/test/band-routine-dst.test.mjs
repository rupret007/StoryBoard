import assert from "node:assert/strict";
import test from "node:test";
import shared from "../dist/index.js";

const { nextWeeklyOccurrence, compileBandRoutineText, BAND_ROUTINE_GRAMMAR_VERSION } = shared;

test("Monday 9:00 America/Chicago keeps the recorded zone across the 2026 spring-forward week", () => {
  // Friday 6 Mar 2026 15:00 UTC is 09:00 CST. Next Monday is 9 Mar, after clocks move forward on 8 Mar.
  const before = nextWeeklyOccurrence({
    now: new Date("2026-03-06T15:00:00Z"),
    timeZone: "America/Chicago",
    weekday: 1,
    hour: 9,
    minute: 0
  });
  assert.equal(before.ok, true);
  assert.equal(before.instant, "2026-03-09T14:00:00.000Z");
  assert.equal(before.local, "2026-03-09T09:00");
  assert.equal(before.timeZone, "America/Chicago");
});

test("Monday 9:00 America/Chicago keeps the recorded zone across the 2026 fall-back week", () => {
  // Friday 30 Oct 2026 14:00 UTC is 09:00 CDT. Next Monday is 2 Nov, after clocks move back on 1 Nov.
  const after = nextWeeklyOccurrence({
    now: new Date("2026-10-30T14:00:00Z"),
    timeZone: "America/Chicago",
    weekday: 1,
    hour: 9,
    minute: 0
  });
  assert.equal(after.ok, true);
  assert.equal(after.instant, "2026-11-02T15:00:00.000Z");
  assert.equal(after.local, "2026-11-02T09:00");
});

test("a nonexistent spring-forward local hour is skipped instead of silently moved", () => {
  const skipped = nextWeeklyOccurrence({
    now: new Date("2026-03-07T12:00:00Z"),
    timeZone: "America/Chicago",
    weekday: 0,
    hour: 2,
    minute: 30
  });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.local, "2026-03-15T02:30");
  assert.notEqual(skipped.local.slice(0, 10), "2026-03-08");
});

test("an ambiguous fall-back local hour asks for clarification instead of picking an instant", () => {
  const ambiguous = nextWeeklyOccurrence({
    now: new Date("2026-10-31T12:00:00Z"),
    timeZone: "America/Chicago",
    weekday: 0,
    hour: 1,
    minute: 0
  });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.code, "ambiguous_local_time");
});

test("a fall-back hour that has already passed twice rolls to the following week", () => {
  // Sunday 1 Nov 2026 noon America/Chicago is 18:00 UTC. Both 01:30 occurrences have passed.
  const next = nextWeeklyOccurrence({
    now: new Date("2026-11-01T18:00:00Z"),
    timeZone: "America/Chicago",
    weekday: 0,
    hour: 1,
    minute: 30
  });
  assert.equal(next.ok, true);
  assert.equal(next.local, "2026-11-08T01:30");
  assert.equal(next.instant, "2026-11-08T07:30:00.000Z");
  const compiled = compileBandRoutineText({
    text: "Every Sunday at 1:30 check OKC replies and draft follow-ups.",
    timeZone: "America/Chicago",
    now: new Date("2026-11-01T18:00:00Z")
  });
  assert.equal(compiled.status, "parsed");
  assert.equal(compiled.rule.nextOccurrence.local, "2026-11-08T01:30");
});

test("one remaining fall-back occurrence is used instead of asking again", () => {
  // 01:45 CDT on 1 Nov 2026 is 06:45 UTC. The first 01:30 has passed; the repeated 01:30 has not.
  const remaining = nextWeeklyOccurrence({
    now: new Date("2026-11-01T06:45:00Z"),
    timeZone: "America/Chicago",
    weekday: 0,
    hour: 1,
    minute: 30
  });
  assert.equal(remaining.ok, true);
  assert.equal(remaining.instant, "2026-11-01T07:30:00.000Z");
  assert.equal(remaining.local, "2026-11-01T01:30");
});

test("the phone-check sentence compiles to Monday 09:00 in the supplied band zone", () => {
  const compiled = compileBandRoutineText({
    text: "Every Monday at 9 check OKC replies and draft follow-ups.",
    timeZone: "America/Chicago",
    now: new Date("2026-03-06T15:00:00Z")
  });
  assert.equal(compiled.status, "parsed");
  assert.equal(compiled.rule.grammarVersion, BAND_ROUTINE_GRAMMAR_VERSION);
  assert.equal(compiled.rule.weekday, 1);
  assert.equal(compiled.rule.hour, 9);
  assert.equal(compiled.rule.minute, 0);
  assert.equal(compiled.rule.market, "OKC");
  assert.equal(compiled.rule.action, "draft_follow_ups");
  assert.equal(compiled.rule.nextOccurrence.instant, "2026-03-09T14:00:00.000Z");
  assert.equal(compiled.rule.neverSendsOnItsOwn, true);
});
