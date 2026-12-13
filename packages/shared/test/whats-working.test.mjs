import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { whatsWorking, wilsonRange95, wilsonRange, funnelStage, funnelImplied, WHATS_WORKING_MIN_SAMPLE, OUTCOME_MIN_PITCHES, OUTCOME_MIN_PITCHES_TO_COMPARE, OUTCOME_Z95, bookingCopyLintViolations } =
  await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const pitch = (patch = {}) => ({ venueType: "venue, under 150", sendWeekday: 2, sendHour: 10, replied: false, held: false, booked: false, ...patch });
const many = (n, patch) => Array.from({ length: n }, (_, index) => pitch(typeof patch === "function" ? patch(index) : patch));
const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 5e-4, `${message ?? ""} ${actual} vs ${expected}`);
const strings = (value, out = []) => {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => strings(item, out));
  else if (value && typeof value === "object") Object.values(value).forEach((item) => strings(item, out));
  return out;
};
const keys = (value, out = new Set()) => {
  if (Array.isArray(value)) value.forEach((item) => keys(item, out));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) { out.add(key); keys(item, out); }
  return out;
};

test("the minimum sample is a named constant that matches the pitch-results card", () => {
  assert.equal(WHATS_WORKING_MIN_SAMPLE, 10);
  assert.equal(WHATS_WORKING_MIN_SAMPLE, OUTCOME_MIN_PITCHES);
  assert.equal(OUTCOME_Z95, 1.96);
});

test("95% Wilson range: n = 0, all successes, all failures, and a known midpoint", () => {
  assert.deepEqual(wilsonRange95(0, 0), { low: 0, high: 1 });
  const all = wilsonRange95(10, 10);
  assert.equal(all.high, 1, "no failures: the top is exactly 100%");
  close(all.low, 10 / (10 + 1.96 ** 2), "all successes low");
  const none = wilsonRange95(0, 10);
  assert.equal(none.low, 0, "no successes: the bottom is exactly 0%");
  close(none.high, 1.96 ** 2 / (10 + 1.96 ** 2), "all failures high");
  const half = wilsonRange95(5, 10);
  close(half.low, 0.2366, "5 of 10 low");
  close(half.high, 0.7634, "5 of 10 high");
  // The 95% range is always at least as wide as the 90% one the ranking uses.
  const ninety = wilsonRange(5, 10);
  assert.ok(half.low < ninety.low && half.high > ninety.high);
  for (let n = 1; n <= 60; n += 1) {
    for (let k = 0; k <= n; k += 1) {
      const { low, high } = wilsonRange95(k, n);
      assert.ok(low >= 0 && high <= 1 && low <= k / n && k / n <= high, `${k}/${n}: ${low}..${high}`);
    }
  }
});

test("below the minimum the snapshot says 'Not enough data yet' and makes no claim", () => {
  const small = whatsWorking(many(WHATS_WORKING_MIN_SAMPLE - 1, { replied: true, held: true, booked: true }));
  assert.equal(small.summary, "Not enough data yet: 9 pitches sent so far. A rate shows after 10.");
  for (const step of [...small.overall.steps, small.overall.pitchToShow, ...small.byVenueType.flatMap((group) => [...group.steps, group.pitchToShow])]) {
    assert.equal(step.enough, false);
    assert.equal(step.rate, null);
    assert.equal(step.reached, null, "not even the count of successes is shown");
    assert.equal(step.low, null);
    assert.equal(step.high, null);
    assert.match(step.text, /Not enough data yet/);
    assert.equal(/%/.test(step.text), false, step.text);
  }
  assert.deepEqual(small.bySendDay, []);
  assert.deepEqual(small.bySendTime, []);
  assert.equal(small.timingNote, "Not enough data yet to compare send days or times.");
  const empty = whatsWorking([]);
  assert.equal(empty.pitches, 0);
  assert.equal(empty.summary, "Not enough data yet: 0 pitches sent so far. A rate shows after 10.");
  assert.equal(whatsWorking([pitch()]).summary, "Not enough data yet: 1 pitch sent so far. A rate shows after 10.");
});

test("the minimum applies to each step's own tries, not to the bucket's pitch count", () => {
  // 40 pitches, 12 replies, 3 holds, 1 show.
  const rows = many(40, (i) => ({ replied: i < 12, held: i < 3, booked: i < 1 }));
  const { overall } = whatsWorking(rows);
  const [reply, hold, show] = overall.steps;
  assert.deepEqual([reply.tries, reply.reached, reply.enough], [40, 12, true]);
  assert.deepEqual([hold.tries, hold.reached, hold.enough], [12, 3, true]);
  assert.deepEqual([show.tries, show.reached, show.enough], [3, null, false]);
  assert.equal(show.text, "Holds that became a show: Not enough data yet (3 so far, needs 10).");
  assert.equal(reply.text, "Pitches that got a reply: 12 of 40, 30% (likely 18% to 45%).");
  assert.equal(overall.pitchToShow.text, "Pitches that became a show: 1 of 40, 3% (likely 0% to 13%).");
});

test("steps are cumulative: a show counts as a hold and a reply even when those were not recorded", () => {
  const rows = many(10, (i) => ({ replied: false, held: false, booked: i < 4 }));
  const [reply] = whatsWorking(rows).overall.steps;
  assert.equal(reply.reached, 4);
  const snapshot = whatsWorking(many(30, (i) => ({ replied: i < 20, held: i < 12 || i === 29, booked: i < 10 || i === 28 })));
  const [r, h, s] = snapshot.overall.steps;
  assert.deepEqual([r.tries, r.reached, h.tries, h.reached, s.tries, s.reached], [30, 22, 22, 14, 14, 11], "each step's tries are the step before's successes");
  for (const step of [r, h, s, snapshot.overall.pitchToShow]) assert.ok(step.reached <= step.tries);
});

test("every claim cites its count and range, and only clear differences stand out", () => {
  const rows = [
    ...many(30, (i) => ({ venueType: "venue, under 150", replied: i < 18, held: i < 12, booked: i < 9 })),
    ...many(60, (i) => ({ venueType: "venue, over 500", replied: i < 6, held: i < 2, booked: i < 1, sendWeekday: 5, sendHour: 19 })),
    ...many(4, { venueType: "festival", replied: true, held: true, booked: true })
  ];
  const snapshot = whatsWorking(rows);
  assert.deepEqual(snapshot.byVenueType.map((group) => group.key), ["venue, over 500", "venue, under 150", "festival"]);
  const small = snapshot.byVenueType.find((group) => group.key === "venue, under 150");
  const big = snapshot.byVenueType.find((group) => group.key === "venue, over 500");
  const festival = snapshot.byVenueType.find((group) => group.key === "festival");
  assert.equal(small.heading, "venue, under 150 · 30 pitches");
  assert.equal(small.steps[0].vsOverall, "above");
  assert.equal(small.standout, "above");
  assert.equal(big.standout, "below");
  assert.equal(festival.standout, null, "4 pitches that all became shows is still too few to say anything");
  assert.equal(festival.pitchToShow.rate, null);
  for (const step of [...snapshot.byVenueType, snapshot.overall].flatMap((group) => [...group.steps, group.pitchToShow])) {
    if (!step.enough) continue;
    assert.match(step.text, new RegExp(`\\b${step.reached} of ${step.tries}\\b`), "the count is cited");
    assert.match(step.text, /likely \d+% to \d+%/, "the range is cited");
  }
  assert.deepEqual(snapshot.bySendDay.map((group) => group.label), ["Sent on Friday", "Sent on Tuesday"]);
  assert.deepEqual(snapshot.bySendTime.map((group) => group.label), ["Sent in the evening (after 5)", "Sent in the morning (before noon)"]);
  assert.equal(snapshot.timingNote, "Days and times with fewer than 10 pitches are left out.");
  for (const text of strings(snapshot)) assert.deepEqual(bookingCopyLintViolations(text), [], text);
});

test("the snapshot is read-only data: no actions, links or send wording, and it is deterministic", () => {
  const rows = many(25, (i) => ({ replied: i % 3 === 0, held: i % 6 === 0, booked: i % 12 === 0, sendWeekday: i % 7, sendHour: i % 24 }));
  const snapshot = whatsWorking(rows);
  assert.deepEqual(snapshot, whatsWorking(structuredClone(rows)));
  for (const key of ["action", "actions", "href", "approval", "approvalId", "draft", "send", "campaignId"]) assert.equal(keys(snapshot).has(key), false, key);
  for (const text of strings(snapshot)) {
    assert.equal(/\b(?:send|pitch|email|post|draft|schedule)\s+(?:it|them|now|this|these|those|to|more|again|another)\b/i.test(text), false, text);
    assert.equal(/\b(?:you should|try|consider|we will|we'll|i will|i'll)\b/i.test(text), false, text);
  }
  assert.match(snapshot.note, /95% range/);
  assert.match(snapshot.note, /nothing here sends or drafts anything/);
});

test("the funnel rule is explicit: booked implies held, held implies replied", () => {
  assert.equal(funnelStage({ replied: false, held: false, booked: false }), "pitched");
  assert.equal(funnelStage({ replied: true, held: false, booked: false }), "replied");
  assert.equal(funnelStage({ replied: false, held: true, booked: false }), "held");
  assert.equal(funnelStage({ replied: false, held: false, booked: true }), "booked");
  assert.equal(funnelStage({ replied: true, held: true, booked: true }), "booked");
  const rows = [
    pitch({ booked: true }),                              // show with no reply or hold recorded
    pitch({ held: true, booked: true }),                  // show with no reply recorded
    pitch({ replied: true, booked: true }),               // show with no hold recorded
    pitch({ held: true }),                                // hold with no reply recorded
    pitch({ replied: true, held: true, booked: true }),
    pitch({ replied: true }),
    ...many(4)
  ];
  assert.deepEqual(funnelImplied(rows), { replies: 3, holds: 2 });
  const snapshot = whatsWorking(rows);
  const [reply, hold, show] = snapshot.overall.steps;
  // replied-or-further: 6 of 10; held-or-further: 5 of 6; booked: 4 of 5.
  assert.deepEqual([reply.tries, reply.reached, hold.tries, hold.reached, show.tries], [10, 6, 6, null, 5]);
  assert.equal(snapshot.impliedNote, "Counted because the pitch went further, though not recorded: 3 replies and 2 holds.");
  assert.equal(whatsWorking(many(10, (i) => ({ replied: i < 5, held: i < 3, booked: i < 1 }))).impliedNote, null, "nothing implied, nothing said");
  assert.equal(whatsWorking(rows.slice(0, 5)).impliedNote, null, "below the minimum no count is shown at all");
  assert.deepEqual(bookingCopyLintViolations(snapshot.impliedNote), []);
});

test("better or below compares a group with the rest of the band, leaving the group out", () => {
  // 80 small-room pitches at 50% and 20 big-room pitches at 20%. Overall is 44%, inside the small rooms' range,
  // so against an overall that includes them they would not stand out. Against the other 20 pitches they do.
  const rows = [
    ...many(80, (i) => ({ venueType: "venue, under 150", replied: i < 40 })),
    ...many(20, (i) => ({ venueType: "venue, over 500", replied: i < 4 }))
  ];
  const snapshot = whatsWorking(rows);
  const small = snapshot.byVenueType.find((group) => group.key === "venue, under 150");
  const big = snapshot.byVenueType.find((group) => group.key === "venue, over 500");
  const overallRate = snapshot.overall.steps[0].rate;
  assert.equal(overallRate, 0.44);
  assert.ok(small.steps[0].low < overallRate && overallRate < small.steps[0].high, "the overall rate sits inside the small rooms' range");
  assert.equal(small.steps[0].vsOverall, "above", "but the rest of the band (20%) is clearly below it");
  assert.equal(small.standout, "above");
  assert.equal(big.steps[0].vsOverall, "below");
  assert.equal(big.standout, "below");
});

test("no comparison unless the group and the rest each have the comparison minimum", () => {
  assert.equal(OUTCOME_MIN_PITCHES_TO_COMPARE, 20);
  const lopsided = whatsWorking([
    ...many(90, (i) => ({ venueType: "venue, under 150", replied: i < 80 })),
    ...many(19, () => ({ venueType: "festival" }))
  ]);
  const big = lopsided.byVenueType.find((group) => group.key === "venue, under 150");
  const festival = lopsided.byVenueType.find((group) => group.key === "festival");
  assert.equal(big.steps[0].vsOverall, null, "the rest is only 19 pitches");
  assert.equal(festival.steps[0].vsOverall, null, "the group is only 19 pitches");
  assert.equal(festival.steps[0].enough, true, "a rate still shows at 10 or more");
  assert.equal(big.standout, null);
  const balanced = whatsWorking([
    ...many(20, () => ({ venueType: "venue, under 150", replied: true })),
    ...many(20, () => ({ venueType: "festival" }))
  ]);
  assert.equal(balanced.byVenueType.find((group) => group.key === "festival").steps[0].vsOverall, "below");
  assert.equal(whatsWorking(many(40, (i) => ({ replied: i % 2 === 0 }))).overall.steps.every((step) => step.vsOverall === null), true, "the baseline is never compared with itself");
});
