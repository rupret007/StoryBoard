import assert from "node:assert/strict";
import test from "node:test";
import { venueFit, venueNextStep } from "../dist/index.js";

const venue = { city: "Example City", region: "example state", country: "EXAMPLE COUNTRY", capacity: 250 };
const profile = {
  homeCity: "Test City", homeRegion: " Example State ", homeCountry: "Example Country",
  targetCapacityMin: 150, targetCapacityMax: 300
};
const signals = { venueId: "example-hall", hasBookingEmail: true, hasWebsite: false };
const pitched = new Date("2026-11-03T01:00:00Z");
const fit = (room = {}, evidence = {}, target = profile) => venueFit({ ...venue, ...room }, target, { ...signals, ...evidence });
const reason = (kind, result) => result.reasons.filter((entry) => entry.kind === kind).map(({ ok, text }) => [ok, text]);

test("capacity explains known matches, misses, unknown targets and one-sided targets", () => {
  for (const [capacity, ok, text] of [
    [150, true, "Capacity 150 fits your 150–300 target"],
    [300, true, "Capacity 300 fits your 150–300 target"],
    [80, false, "Capacity 80 is below your 150–300 target"],
    [900, false, "Capacity 900 is above your 150–300 target"],
    [null, null, "Capacity unknown"]
  ]) assert.deepEqual(reason("capacity", fit({ capacity })), [[ok, text]]);
  assert.deepEqual(reason("capacity", fit({}, {}, { ...profile, targetCapacityMin: null, targetCapacityMax: null })),
    [[null, "Capacity unknown"]]);
  assert.deepEqual(reason("capacity", fit({}, {}, { ...profile, targetCapacityMax: null })),
    [[true, "Capacity 250 fits your 150+ target"]]);
});

test("market respects country, uses region first and falls back to city", () => {
  assert.deepEqual(reason("market", fit()), [[true, "In your home region (Example State)"]]);
  assert.deepEqual(reason("market", fit({ country: "Other Example Country" })), [[false, "Outside your home region"]]);
  assert.deepEqual(reason("market", fit({ region: "Other Example State", city: "Test City" })), [[false, "Outside your home region"]]);
  assert.deepEqual(reason("market", fit({ region: null, city: " test CITY ", country: null })),
    [[true, "In your home city (Test City)"]]);
  assert.deepEqual(reason("market", fit({ region: null })), [[false, "Outside your home region"]]);
  assert.deepEqual(reason("market", fit({}, {}, null)), [[null, "Home market unknown"]]);
});

test("drive handles both thresholds and leaves out missing estimates", () => {
  for (const [minutes, expected] of [
    [null, []], [40, [[true, "About 40 min from home"]]], [120, [[true, "About 2 h from home"]]],
    [180, [[true, "About 3 h from home"]]], [181, [[null, "About 3 h drive — pair with nearby dates"]]],
    [300, [[null, "About 5 h drive — pair with nearby dates"]]],
    [360, [[null, "About 6 h drive — pair with nearby dates"]]], [361, [[false, "Over 6 h drive"]]]
  ]) assert.deepEqual(reason("drive", fit({ driveMinutesFromBase: minutes })), expected);
});

test("contact and history show recorded evidence", () => {
  assert.deepEqual(reason("contact", fit()), [[true, "Booking email on file"]]);
  assert.deepEqual(reason("contact", fit({}, { hasBookingEmail: false, hasWebsite: true })),
    [[null, "No booking email yet — check the venue website"]]);
  assert.deepEqual(reason("contact", fit({}, { hasBookingEmail: false })), [[false, "No way to reach the booker yet"]]);
  assert.deepEqual(reason("history", fit()), []);
  assert.deepEqual(reason("history", fit({}, { playedBefore: true, activeStage: "conversation", lastPitchedAt: pitched })),
    [[true, "You've played here"], [null, "In progress: conversation"], [null, "Pitched Nov 3"]]);
});

test("levels use capacity, locality and contact evidence", () => {
  const remote = { city: "Other Test City", region: "Other Example State" };
  assert.equal(fit().level, "strong");
  assert.equal(fit({ ...remote, driveMinutesFromBase: 120 }).level, "strong");
  assert.equal(fit({ ...remote, driveMinutesFromBase: 380 }).level, "weak");
  assert.equal(fit({ capacity: 900 }).level, "weak");
  assert.equal(fit(remote).level, "possible");
  assert.equal(fit({ capacity: null }).level, "possible");
  assert.equal(fit({}, { hasBookingEmail: false }).level, "possible");
  assert.equal(fit({ capacity: 900 }, {}, null).level, "unknown");
});

test("next steps prioritize contact, pipeline, unanswered pitches and then fit", () => {
  for (const [overrides, level, label, href] of [
    [{ hasBookingEmail: false, activeStage: "conversation" }, "strong", "Add a booking contact", "/contacts?venue=example-hall#add-contact"],
    [{ activeStage: "conversation", lastPitchedAt: pitched }, "strong", "Open in pipeline", "/booking"],
    [{ lastPitchedAt: pitched }, "weak", "Follow up", "/booking-loop"],
    [{ lastPitchedAt: pitched, hasReply: true }, "possible", "Add to a pitch batch", "/booking-campaigns?from=venues"],
    [{}, "weak", "Review fit", "/venues#fit-example-hall"]
  ]) assert.deepEqual(venueNextStep({ level, reasons: [] }, { ...signals, ...overrides }), { label, href });
});
