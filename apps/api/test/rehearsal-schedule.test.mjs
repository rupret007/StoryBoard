import assert from "node:assert/strict";
import { test } from "node:test";
import schedule from "../dist/operations/rehearsal-schedule.js";
import unavailability from "../dist/operations/member-unavailability.js";

const { eventOverlapConflicts, openRehearsalSlots, overlaps, rehearsalCandidates, rehearsalQuery, rehearsalSuggestionQuery } = schedule;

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

const evening = { from: "2026-10-31", to: "2026-11-02", startTime: "19:00", timezone: "America/Chicago" };

test("suggestions validate the inclusive window, local clock, zone, length, and weekdays", () => {
  const query = { ...evening, from: "2026-11-01", to: "2026-12-01" };
  assert.equal(rehearsalSuggestionQuery.parse(query).durationMinutes, 120);
  assert.deepEqual(rehearsalSuggestionQuery.parse({ ...query, weekdays: "1,2,0", durationMinutes: "30" }).weekdays, [1, 2, 0]);
  for (const invalid of [{ to: "2026-12-02" }, { to: "2026-10-31" }, { timezone: "Test/Invalid" },
    { timezone: "+02:00" }, { startTime: "24:00" }, { startTime: "7:30" }, { durationMinutes: "481" },
    { durationMinutes: "29" }, { durationMinutes: "30.5" }, { weekdays: "1,7" }, { weekdays: "" }]) {
    assert.equal(rehearsalSuggestionQuery.safeParse({ ...query, ...invalid }).success, false, JSON.stringify(invalid));
  }
});

test("suggestion starts keep the local clock time across both Chicago DST boundaries", () => {
  const starts = (query) => rehearsalCandidates(rehearsalSuggestionQuery.parse(query)).map(({ startsAt }) => startsAt.toISOString());
  assert.deepEqual(starts(evening), ["2026-11-01T00:00:00.000Z", "2026-11-02T01:00:00.000Z", "2026-11-03T01:00:00.000Z"]);
  const spring = { ...evening, from: "2027-03-13", to: "2027-03-15" };
  assert.deepEqual(starts(spring), ["2027-03-14T01:00:00.000Z", "2027-03-15T00:00:00.000Z", "2027-03-16T00:00:00.000Z"]);
  assert.deepEqual(starts({ ...evening, startTime: "01:30", weekdays: "0" }), []);
  assert.deepEqual(starts({ ...spring, startTime: "02:30", weekdays: "0" }), []);
  const [acrossGap] = rehearsalCandidates(rehearsalSuggestionQuery.parse({ ...spring, startTime: "01:30", weekdays: "0" }));
  assert.equal(acrossGap.endsAt.toISOString(), "2027-03-14T09:30:00.000Z");
});

test("suggestions count conflicting days across the window and cap the open slots at ten", () => {
  const slots = rehearsalCandidates(rehearsalSuggestionQuery.parse({ ...evening, to: "2026-11-30" }));
  const artistId = "test-band";
  const blocks = [{ bandMemberId: "example-player", bandMember: { name: "Example Player" },
    startsOn: new Date("2026-10-31"), endsOn: new Date("2026-11-01"), note: "Example note" }];
  const gig = { id: "example-gig", artistId, title: "Example Gig", type: "gig", status: "confirmed",
    startsAt: slots[2].startsAt, endsAt: null };
  const conflicts = slots.map((slot) => [
    ...unavailability.schedulingConflicts(artistId, slot.date, blocks),
    ...eventOverlapConflicts(artistId, slot, [gig, { ...gig, id: "example-cancelled", startsAt: slots[3].startsAt, status: "cancelled" },
      { ...gig, id: "example-gig-later", startsAt: slots.at(-1).startsAt }])
  ]);
  const { suggestions, skipped } = openRehearsalSlots(slots, conflicts);
  assert.deepEqual(skipped, { away: 2, busy: 2 });
  assert.equal(suggestions.length, 10);
  assert.deepEqual(suggestions[0], {
    date: "2026-11-03", startsAt: "2026-11-04T01:00:00.000Z", endsAt: "2026-11-04T03:00:00.000Z", timezone: "America/Chicago"
  });
  assert.equal(suggestions.at(-1).date, "2026-11-12");
});
