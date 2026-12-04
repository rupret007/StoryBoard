import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { learnOutcomes, outcomeBooked, wilsonRange, outcomeVenueType, outcomeVenueTypeSignal, sendTimeBucket, rankVenueTargets, bookingCopyLintViolations,
  OUTCOME_MIN_PITCHES, OUTCOME_MIN_PITCHES_TO_COMPARE } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const pitch = (patch = {}) => ({ templateKey: "t1", templateLabel: 'Subject "Hello"', venueType: "venue, under 150", sendWeekday: 2, sendHour: 10, replied: false, booked: false, ...patch });
const many = (n, patch) => Array.from({ length: n }, (_, index) => pitch(typeof patch === "function" ? patch(index) : patch));
const group = (learning, dimension, key) => learning.groups.find((row) => row.dimension === dimension && row.key === key);

test("guards: fewer than 10 pitches shows no rate at all", () => {
  assert.equal(OUTCOME_MIN_PITCHES, 10);
  assert.equal(OUTCOME_MIN_PITCHES_TO_COMPARE, 20);
  const small = learnOutcomes(many(9, { replied: true, booked: true }));
  assert.deepEqual(small.overall, { reply: null, booking: null });
  assert.equal(small.summary, "9 pitches sent so far; too few to learn from yet (needs 10).");
  assert.ok(small.groups.every((row) => row.reply.rate === null && row.reply.vsOverall === "too_few"));
  assert.match(group(small, "template", "t1").reason, /too few to say \(needs 10\)/);
  assert.equal(learnOutcomes([]).summary, "0 pitches sent so far; too few to learn from yet (needs 10).");
});

test("a group between 10 and 19 pitches shows its rate but is never called better or worse", () => {
  const rows = [...many(15, (i) => ({ venueType: "festival", replied: true, booked: i < 10 })), ...many(40, { venueType: "venue, over 500" })];
  const learning = learnOutcomes(rows);
  const festival = group(learning, "venue_type", "festival");
  assert.equal(festival.reply.rate, 1);
  assert.equal(festival.reply.vsOverall, "too_few", "15 pitches is not enough to compare, however good it looks");
  assert.match(festival.reason, /not enough to compare replies/);
  assert.equal(outcomeVenueTypeSignal(learning, "festival"), null, "no ranking points without a clear difference");
});

test("a clear difference with enough pitches is called out, and only then moves the ranking", () => {
  const rows = [
    ...many(30, (i) => ({ venueType: "venue, under 150", replied: i < 18, booked: i < 9 })),
    ...many(60, (i) => ({ venueType: "venue, over 500", replied: i < 6, booked: i < 1 }))
  ];
  const learning = learnOutcomes(rows);
  assert.equal(learning.pitches, 90);
  assert.equal(Math.round(learning.overall.reply * 100), 27);
  const small = group(learning, "venue_type", "venue, under 150");
  assert.equal(small.reply.vsOverall, "above");
  assert.equal(small.booking.vsOverall, "above");
  assert.match(small.reason, /30 pitches, 60% replied and 30% booked; replies clearly above your overall, bookings clearly above your overall\./);
  const big = group(learning, "venue_type", "venue, over 500");
  assert.equal(big.reply.vsOverall, "below");
  assert.deepEqual(outcomeVenueTypeSignal(learning, "venue, under 150"), {
    points: 5, reason: "Past pitches to this kind of room (venue, under 150): bookings clearly above your overall (30 pitches)"
  });
  assert.equal(outcomeVenueTypeSignal(learning, "venue, over 500").points, -5);
  assert.equal(outcomeVenueTypeSignal(learning, "festival"), null);
  for (const row of learning.groups) assert.deepEqual(bookingCopyLintViolations(row.reason), []);

  const target = (id, learned) => ({
    venueId: id, name: `Example ${id}`, city: "Example City", region: "TX", fitLevel: "possible", fitScore: null, tier: null,
    doNotContact: false, hasEmail: true, hasWebsite: false, lastContactedOn: null, activeStage: null, season: "unknown", driveMinutes: null, learned
  });
  const list = rankVenueTargets([target("a", outcomeVenueTypeSignal(learning, "venue, over 500")), target("b", null), target("c", outcomeVenueTypeSignal(learning, "venue, under 150"))],
    { maxDriveMinutes: null, regions: [] }, "2026-12-04");
  assert.deepEqual(list.pitch.map((row) => row.venueId), ["c", "b", "a"]);
  assert.ok(list.pitch[0].reasons.some((reason) => reason.startsWith("Past pitches to this kind of room")));
});

test("only a confirmed or completed show is a booking; draft, hold and cancelled shows are not", () => {
  assert.equal(outcomeBooked("confirmed", null), true, "confirmed stage with no show yet");
  assert.equal(outcomeBooked("hold", null), false);
  assert.equal(outcomeBooked("offer", null), false);
  assert.equal(outcomeBooked(null, null), false);
  assert.equal(outcomeBooked("hold", "confirmed"), true);
  assert.equal(outcomeBooked("confirmed", "completed"), true);
  assert.equal(outcomeBooked("hold", "hold"), false);
  assert.equal(outcomeBooked("offer", "draft"), false);
  assert.equal(outcomeBooked("confirmed", "draft"), false, "the show decides, not the stage");
  assert.equal(outcomeBooked("confirmed", "hold"), false);
  assert.equal(outcomeBooked("confirmed", "cancelled"), false, "a cancelled show is not a booking even at a confirmed stage");
});

test("an interval that only overlaps the overall rate is 'not clearly different', never 'the same', and earns no points", () => {
  const rows = [
    ...many(20, (i) => ({ venueType: "venue, under 150", replied: i < 6, booked: i < 2 })),
    ...many(20, (i) => ({ venueType: "venue, over 500", replied: i < 6, booked: i < 2 }))
  ];
  const learning = learnOutcomes(rows);
  const small = group(learning, "venue_type", "venue, under 150");
  assert.equal(small.reply.vsOverall, "not_clear");
  assert.equal(small.booking.vsOverall, "not_clear");
  assert.ok(small.reply.low < learning.overall.reply && small.reply.high > learning.overall.reply, "the range overlaps the overall rate");
  assert.equal(small.reason, "venue, under 150: 20 pitches, 30% replied and 10% booked; replies not clearly different from your overall, bookings not clearly different from your overall.");
  for (const row of learning.groups) assert.equal(/same/.test(row.reason), false, row.reason);
  assert.equal(outcomeVenueTypeSignal(learning, "venue, under 150"), null);
});

test("groups by template, venue type, send day and send time; buckets and venue types are plain", () => {
  const learning = learnOutcomes(many(12, (i) => ({ templateKey: i % 2 ? "t2" : "t1", templateLabel: i % 2 ? 'Subject "B"' : 'Subject "A"', sendWeekday: i % 2 ? 1 : 3, sendHour: i % 3 === 0 ? 9 : 14 })));
  assert.deepEqual([...new Set(learning.groups.map((row) => row.dimension))], ["template", "venue_type", "send_day", "send_time"]);
  assert.deepEqual(learning.groups.filter((row) => row.dimension === "send_day").map((row) => row.label).sort(), ["Monday", "Wednesday"]);
  assert.deepEqual([sendTimeBucket(8).key, sendTimeBucket(12).key, sendTimeBucket(17).key], ["morning", "afternoon", "evening"]);
  assert.deepEqual([outcomeVenueType("venue", 100), outcomeVenueType("venue", 300), outcomeVenueType("venue", 900), outcomeVenueType("venue", null), outcomeVenueType("private_event", 50)],
    ["venue, under 150", "venue, 150 to 500", "venue, over 500", "venue, size not recorded", "private event"]);
});

test("the Wilson range is sane and the result is deterministic", () => {
  const { low, high } = wilsonRange(5, 10);
  assert.ok(low > 0.2 && low < 0.5 && high > 0.5 && high < 0.8);
  assert.deepEqual(wilsonRange(0, 0), { low: 0, high: 1 });
  const rows = many(25, (i) => ({ replied: i % 3 === 0 }));
  assert.deepEqual(learnOutcomes(rows), learnOutcomes(structuredClone(rows)));
});
