import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { venueFitScore, rankVenueTargets, VENUE_FIT_WEIGHTS, VENUE_FIT_FACTORS } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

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
  const two = venueFitScore({ ...blank, tier: "warm", driveMinutes: 60 });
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

test("near misses score half, and the default drive limit is named when the band has none", () => {
  const result = venueFitScore({ ...full, capacity: 80, typicalDraw: 100, driveMinutes: 150, maxDriveMinutes: null, latestRebook: "maybe" });
  assert.equal(factor(result, "capacity").points, 10);
  assert.match(factor(result, "capacity").reason, /just under/);
  assert.equal(factor(result, "draw").points, 10);
  assert.match(factor(result, "draw").reason, /a bit more than the room holds/);
  assert.match(factor(result, "distance").reason, /inside the default limit of 180/);
  assert.equal(factor(result, "outcomes").reason, "Last show here: maybe rebook");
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
