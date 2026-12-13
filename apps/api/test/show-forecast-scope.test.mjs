import assert from "node:assert/strict";
import { test } from "node:test";

const contextModule = await import("../dist/booking/offer-coach-context.js");
const { loadOfferContexts } = contextModule.default ?? contextModule;

function fakeDb(rows) {
  const calls = [];
  const none = async () => null;
  const list = async () => [];
  return {
    calls,
    bandBookingRules: { findUnique: none },
    artistBookingProfile: { findUnique: none },
    bandMember: { findMany: list },
    dealOffer: { findMany: list },
    expense: { findMany: list },
    managerSettings: { findUnique: async (args) => { calls.push(["settings", args.where]); return { timezone: "America/Chicago" }; } },
    bandEvent: { findMany: async (args) => { calls.push(["events", args.where]); return rows; } }
  };
}

const row = (id, patch = {}) => ({
  id, artistId: "band-a", startsAt: new Date("2026-03-15T02:30:00Z"), timezone: null, venueId: "room-1", attendance: 100,
  venue: { artistId: "band-a", capacity: 200 },
  settlement: { artistId: "band-a", status: "finalized", currency: "USD", netMinor: 40000, doorGrossMinor: 150000 },
  ...patch
});
const source = { venue: null, eventId: null, opportunityId: null, date: null, currency: "USD", terms: null };
const now = new Date("2026-12-01T00:00:00Z");

test("the forecast reads only the active band's past shows and ignores rows from another band", async () => {
  const db = fakeDb([row("a"), row("b"), row("other", { artistId: "band-b" }), row("other-venue", { venue: { artistId: "band-b", capacity: 200 } })]);
  const [result] = await loadOfferContexts(db, "band-a", [source], now);
  const events = db.calls.find(([name]) => name === "events");
  assert.equal(events[1].artistId, "band-a");
  assert.deepEqual(db.calls.find(([name]) => name === "settings")[1], { artistId: "band-a" });
  assert.deepEqual(result.forecast, {
    policy: "show_forecast_internal_v1", status: "not_enough", comparables: 2, minimum: 3, message: "Not enough past shows to forecast yet"
  });
  assert.equal("forecast" in result.context, false);
});

test("three own shows give a range, using band-local show days", async () => {
  const db = fakeDb([row("a", { attendance: 80 }), row("b"), row("c", { attendance: 140 })]);
  const [result] = await loadOfferContexts(db, "band-a", [source], now);
  assert.equal(result.forecast.status, "ready");
  // Below SHOW_FORECAST_SMALL_SAMPLE the range runs from the lowest to the highest comparable.
  assert.deepEqual(result.forecast.draw, { low: 80, likely: 100, high: 140, n: 3 });
  // 02:30 UTC on Sunday is Saturday night in the band's Chicago zone.
  assert.equal(result.forecast.comparables[0].night, "weekend");
  assert.equal(result.forecast.comparables[0].when, "Spring 2026");
});
