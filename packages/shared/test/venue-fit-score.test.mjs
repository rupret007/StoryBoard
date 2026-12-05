import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { venueFitScore, rankVenueTargets, VENUE_FIT_WEIGHTS, VENUE_FIT_FACTORS, OUTCOME_RANK_POINTS } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const blank = {
  capacity: null, targetCapacityMin: null, targetCapacityMax: null, typicalDraw: null, driveMinutes: null, maxDriveMinutes: null,
  bandGenres: [], venueGenres: [], showsPlayed: 0, paidAsAgreed: 0, notPaidAsAgreed: 0, latestRebook: null, tier: null
};
const full = {
  ...blank, capacity: 200, targetCapacityMin: 100, targetCapacityMax: 300, typicalDraw: 120, driveMinutes: 40, maxDriveMinutes: 180,
  bandGenres: ["Rock", "Punk"], venueGenres: [" punk "], showsPlayed: 2, paidAsAgreed: 2, latestRebook: "yes", tier: "regular"
};
const factor = (result, name) => result.factors.find((row) => row.factor === name);

test("weights cover six factors and sum to 100", () => {
  assert.deepEqual([...VENUE_FIT_FACTORS], ["capacity", "draw", "distance", "genre", "outcomes", "tier"]);
  assert.equal(Object.values(VENUE_FIT_WEIGHTS).reduce((a, b) => a + b, 0), 100);
});

test("a venue that fits on every factor scores 100, and each factor says why", () => {
  const result = venueFitScore(full);
  assert.equal(result.score, 100);
  assert.equal(result.basedOn, 6);
  assert.equal(result.summary, "Fit score 100/100 from 6 of 6 factors");
  assert.match(factor(result, "capacity").reason, /Capacity 200 fits your 100–300 target/);
  assert.match(factor(result, "draw").reason, /fills about 60% of the room/);
  assert.match(factor(result, "distance").reason, /40 min drive, well inside your limit of 180/);
  assert.equal(factor(result, "genre").reason, "Shared genre: punk");
  assert.equal(factor(result, "outcomes").reason, "Last show here: you would rebook");
  assert.equal(factor(result, "tier").reason, "A regular room for you");
  assert.deepEqual(result.inputs, full, "inputs are echoed for explanation");
});

test("missing facts are left out, never guessed; too few known factors gives no score", () => {
  const none = venueFitScore(blank);
  assert.equal(none.score, null);
  assert.equal(none.basedOn, 0);
  assert.match(none.summary, /Not enough facts/);
  assert.ok(none.factors.every((row) => !row.known && row.points === 0));
  const one = venueFitScore({ ...blank, tier: "warm" });
  assert.equal(one.score, null, "one factor is not enough");
  assert.equal(venueFitScore({ ...blank, tier: "warm", driveMinutes: 60 }).score, null, "a drive time with no band limit is not a known fact");
  const two = venueFitScore({ ...blank, tier: "warm", driveMinutes: 60, maxDriveMinutes: 120 });
  // tier 12/15 + distance 15/15 over 30 known points
  assert.equal(two.score, 90);
  assert.equal(two.basedOn, 2);
  assert.equal(factor(two, "genre").reason, "Your genres are not set");
  assert.equal(factor(venueFitScore({ ...full, venueGenres: [] }), "genre").reason, "The venue's genres are not recorded");
});

test("bad signals pull the score down with plain reasons", () => {
  const result = venueFitScore({
    ...full, capacity: 1000, typicalDraw: 60, driveMinutes: 400, venueGenres: ["jazz"], notPaidAsAgreed: 1, tier: "cold"
  });
  assert.equal(factor(result, "capacity").points, 0);
  assert.match(factor(result, "capacity").reason, /well over/);
  assert.match(factor(result, "draw").reason, /only about 6% of the room/);
  assert.match(factor(result, "distance").reason, /far past your limit of 180/);
  assert.equal(factor(result, "genre").reason, "No shared genre with this venue");
  assert.equal(factor(result, "outcomes").reason, "Not paid as agreed 1 time here");
  assert.equal(factor(result, "tier").reason, "Relationship gone cold");
  assert.equal(result.score, 5);
});

test("near misses score half", () => {
  const result = venueFitScore({ ...full, capacity: 80, typicalDraw: 100, driveMinutes: 150, latestRebook: "maybe" });
  assert.equal(factor(result, "capacity").points, 10);
  assert.match(factor(result, "capacity").reason, /just under/);
  assert.equal(factor(result, "draw").points, 10);
  assert.match(factor(result, "draw").reason, /a bit more than the room holds/);
  assert.match(factor(result, "distance").reason, /inside your limit of 180/);
  assert.equal(factor(result, "outcomes").reason, "Last show here: maybe rebook");
});

test("with no band drive limit, distance is unknown and not counted, never a guessed default", () => {
  const result = venueFitScore({ ...full, driveMinutes: 150, maxDriveMinutes: null });
  const distance = factor(result, "distance");
  assert.equal(distance.known, false);
  assert.equal(distance.points, 0);
  assert.equal(distance.reason, "No drive limit set, so distance is left out");
  assert.equal(result.basedOn, 5);
  assert.equal(result.summary, `Fit score ${result.score}/100 from 5 of 6 factors`);
  // A tier plus a drive time with no limit is one known fact: too few to publish a score.
  const thin = venueFitScore({ ...blank, tier: "regular", driveMinutes: 40, maxDriveMinutes: null });
  assert.equal(thin.basedOn, 1);
  assert.equal(thin.score, null);
  assert.equal(factor(thin, "distance").known, false);
  // The same facts with a real limit do give a score.
  const limited = venueFitScore({ ...blank, tier: "regular", driveMinutes: 40, maxDriveMinutes: 180 });
  assert.equal(limited.basedOn, 2);
  assert.equal(limited.score, 100);
});

test("a clear learned venue-type difference fills the outcomes factor when this venue has no shows of its own", () => {
  const above = { points: OUTCOME_RANK_POINTS, reason: "Past pitches to this kind of room (venue, under 150): bookings clearly above your overall (30 pitches)" };
  const below = { points: -OUTCOME_RANK_POINTS, reason: "Past pitches to this kind of room (venue, over 500): bookings clearly below your overall (60 pitches)" };
  const filled = venueFitScore({ ...blank, tier: "warm", learned: above });
  assert.equal(factor(filled, "outcomes").known, true);
  assert.equal(factor(filled, "outcomes").points, 20);
  assert.equal(factor(filled, "outcomes").reason, above.reason);
  assert.equal(filled.basedOn, 2);
  assert.equal(filled.score, 91, "tier 12/15 + outcomes 20/20 over the 35 known points");
  const poor = venueFitScore({ ...blank, tier: "warm", learned: below });
  assert.equal(factor(poor, "outcomes").points, 0);
  assert.equal(poor.score, 34, "tier 12/15 + outcomes 0/20");
  // This venue's own show outcomes take precedence; a type-level signal is not mixed in.
  const local = venueFitScore({ ...full, learned: below });
  assert.equal(factor(local, "outcomes").reason, "Last show here: you would rebook");
  assert.equal(local.score, 100);
  // Too few other facts: the factor is known but no 0–100 score is published.
  const thin = venueFitScore({ ...blank, learned: above });
  assert.equal(thin.basedOn, 1);
  assert.equal(thin.score, null);
  assert.equal(venueFitScore({ ...blank, learned: null }).factors.find((row) => row.factor === "outcomes").known, false);
});

test("when a published fit score already used the learned signal, ranking does not add the same ±5 again", () => {
  const above = { points: OUTCOME_RANK_POINTS, reason: "Past pitches to this kind of room (venue, under 150): bookings clearly above your overall (30 pitches)" };
  const row = (id, patch) => ({
    venueId: id, name: `Example ${id}`, city: "Example City", region: "TX", fitLevel: "possible", fitScore: null, tier: null,
    doNotContact: false, hasEmail: true, hasWebsite: false, lastContactedOn: null, activeStage: null, season: "unknown",
    driveMinutes: null, ...patch
  });
  const scored = venueFitScore({ ...blank, tier: "warm", learned: above });
  assert.equal(scored.score, 91);
  const list = rankVenueTargets([
    row("with-fit", { computedFit: scored, learned: above }),
    row("nudge-only", { learned: above })
  ], { maxDriveMinutes: null, regions: [] }, "2026-12-04");
  const withFit = list.pitch.find((item) => item.venueId === "with-fit");
  const nudge = list.pitch.find((item) => item.venueId === "nudge-only");
  assert.equal(withFit.reasons.filter((reason) => reason.startsWith("Past pitches")).length, 0, "the ±5 is already inside the fit score");
  assert.ok(withFit.reasons.includes("Fit score 91/100 (2 of 6 factors)"));
  assert.ok(nudge.reasons.some((reason) => reason.startsWith("Past pitches to this kind of room")), "a null fit score still gets the ±5 so the list can move");
});

test("same inputs always give the same score", () => {
  assert.deepEqual(venueFitScore(full), venueFitScore({ ...full }));
});

test("the computed fit score lifts a venue in the pitch ranking and is shown with its reason", () => {
  const row = (id, computedFit) => ({
    venueId: id, name: `Example ${id}`, city: "Example City", region: "TX", fitLevel: "possible", fitScore: null, tier: null,
    doNotContact: false, hasEmail: true, hasWebsite: false, lastContactedOn: null, activeStage: null, season: "unknown",
    driveMinutes: null, computedFit
  });
  const list = rankVenueTargets([row("a", venueFitScore(blank)), row("b", venueFitScore(full))], { maxDriveMinutes: null, regions: [] }, "2026-12-03");
  assert.deepEqual(list.pitch.map((item) => item.venueId), ["b", "a"]);
  assert.ok(list.pitch[0].reasons.includes("Fit score 100/100 (6 of 6 factors)"));
  assert.ok(!list.pitch[1].reasons.some((reason) => reason.startsWith("Fit score")), "no score, no claim");
  assert.equal(list.pitch[0].fit.score, 100);
});
