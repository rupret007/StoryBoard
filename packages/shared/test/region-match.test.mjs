import assert from "node:assert/strict";
import test from "node:test";
import { dateSlate, dateSlatePair, normalizeUsState, rankVenueTargets, regionMatch, sameRegion, tripRoutes } from "../dist/index.js";

const METRO = ["Oklahoma City metro (OKC, Norman, Edmond)"];

test("state codes, names and abbreviations normalize to one code", () => {
  for (const text of ["OK", "ok", "Okla.", "Oklahoma", " oklahoma ", "OKLAHOMA"]) assert.equal(normalizeUsState(text), "OK", text);
  assert.equal(normalizeUsState("Tex."), "TX");
  assert.equal(normalizeUsState("District of Columbia"), "DC");
  assert.equal(normalizeUsState("Oklahoma City"), null);
  assert.equal(normalizeUsState(""), null);
});

test("OK and Oklahoma match both ways", () => {
  assert.deepEqual(regionMatch(["OK"], { city: "Tulsa", region: "Oklahoma" }), { status: "match", via: "state" });
  assert.deepEqual(regionMatch(["Oklahoma"], { city: "Tulsa", region: "OK" }), { status: "match", via: "state" });
  assert.deepEqual(regionMatch(["oklahoma"], { city: "Tulsa", region: "ok" }), { status: "match", via: "state" });
});

test("a metro region matches its cities and aliases, and nothing else in the state", () => {
  assert.deepEqual(regionMatch(METRO, { city: "Norman", region: "OK" }), { status: "match", via: "city" });
  assert.deepEqual(regionMatch(METRO, { city: "Oklahoma City", region: "OK" }), { status: "match", via: "city" });
  assert.deepEqual(regionMatch(METRO, { city: "Edmond", region: "Oklahoma" }), { status: "match", via: "city" });
  assert.deepEqual(regionMatch(METRO, { city: "Tulsa", region: "OK" }), { status: "no_match" });
  assert.deepEqual(regionMatch(["DFW"], { city: "Fort Worth", region: "TX" }), { status: "match", via: "city" });
  assert.deepEqual(regionMatch(["DFW"], { city: "Ft. Worth", region: "TX" }), { status: "match", via: "city" });
});

test("fail-closed: unknown venue regions are unknown, and loose regions do not match", () => {
  assert.deepEqual(regionMatch(["TX"], { city: "Tulsa", region: "OK" }), { status: "no_match" });
  assert.deepEqual(regionMatch(["North Texas"], { city: "Denton", region: "TX" }), { status: "no_match" });
  for (const region of [null, "", "   "]) assert.deepEqual(regionMatch(METRO, { city: "Norman", region }), { status: "unknown" }, "an empty region is not rescued by its city");
  assert.deepEqual(regionMatch([], { city: "Tulsa", region: "OK" }), { status: "no_rules" });
  assert.deepEqual(regionMatch(["  "], { city: "Tulsa", region: null }), { status: "no_rules" });
  assert.equal(regionMatch(["LA"], { city: "Los Angeles", region: "CA" }).status, "no_match", "LA is Louisiana, not Los Angeles");
});

test("sameRegion treats a state's code and name as one region", () => {
  assert.equal(sameRegion("OK", "Oklahoma"), true);
  assert.equal(sameRegion("OK", "TX"), false);
  assert.equal(sameRegion(null, ""), true);
  assert.equal(sameRegion("North Texas", "north texas"), true);
});

const slateVenue = (id, city, region) => ({
  id, name: `Venue ${id}`, city, region, lat: null, lng: null, fitScore: 70, fitSource: "rating", programmingMonths: [],
  driveMinutes: 30, doNotContact: false, activeStage: null
});

test("Best dates ranks metro venues, keeps Tulsa outside, and keeps a no-region venue excluded", () => {
  const slate = dateSlate({
    today: "2026-12-13", dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions: METRO,
    venues: [slateVenue("norman", "Norman", "OK"), slateVenue("tulsa", "Tulsa", "OK"), slateVenue("blank", "Edmond", null)]
  });
  assert.deepEqual([...new Set(slate.entries.map((row) => row.venueId))], ["norman"]);
  const kinds = Object.fromEntries(slate.excluded.filter((row) => row.venueId).map((row) => [row.venueId, row.kind]));
  assert.equal(kinds.tulsa, "outside_region");
  assert.equal(kinds.blank, "unknown_region");
});

test("Best dates treats a night with an open offer as taken", () => {
  const slate = dateSlate({
    today: "2026-12-13", dates: ["2026-12-18", "2026-12-19"], memberBusy: [], taken: [{ date: "2026-12-18", state: "offer" }, { date: "2026-12-19", state: "offer" }, { date: "2026-12-19", state: "held" }],
    shows: [], maxDriveMinutes: null, regions: [], venues: [slateVenue("v", "Norman", "OK")]
  });
  const reasons = Object.fromEntries(slate.excluded.filter((row) => row.date).map((row) => [row.date, row.reason]));
  assert.equal(reasons["2026-12-18"], "Offer pending");
  assert.equal(reasons["2026-12-19"], "Already held", "a hold outranks an offer");
  assert.equal(slate.entries.length, 0);
});

test("venue targets warn on outside or unknown regions, without penalizing a metro match", () => {
  const base = { fitLevel: "strong", fitScore: null, tier: null, doNotContact: false, hasEmail: true, hasWebsite: false, lastContactedOn: null, activeStage: null, season: "unknown", driveMinutes: null };
  const list = rankVenueTargets([
    { ...base, venueId: "norman", name: "Norman room", city: "Norman", region: "OK" },
    { ...base, venueId: "tulsa", name: "Tulsa room", city: "Tulsa", region: "OK" },
    { ...base, venueId: "blank", name: "Blank room", city: "Edmond", region: null }
  ], { maxDriveMinutes: null, regions: METRO }, "2026-12-13");
  const rows = Object.fromEntries([...list.pitch, ...list.callLane].map((row) => [row.venueId, row]));
  assert.deepEqual(rows.norman.ruleWarnings, []);
  assert.deepEqual(rows.tulsa.ruleWarnings, ["OK is outside your regions."]);
  assert.deepEqual(rows.blank.ruleWarnings, ["Region not recorded; check it against your regions."]);
  assert.ok(rows.norman.score > rows.tulsa.score);
});

test("a nurtured venue is in progress, so it is not re-suggested as a fresh target", () => {
  const base = { fitLevel: "strong", fitScore: null, tier: null, doNotContact: false, hasEmail: true, hasWebsite: false, lastContactedOn: null, season: "unknown", driveMinutes: null, city: "Norman", region: "OK" };
  const list = rankVenueTargets([{ ...base, venueId: "n", name: "Nurtured", activeStage: "nurture" }], { maxDriveMinutes: null, regions: [] }, "2026-12-13");
  assert.deepEqual(list.excluded.map((row) => row.reason), ["Already in progress (nurture)"]);
});

test("a known venue state must match the entry or the metro, so a same-named city in another state stays out", () => {
  const dallas = ["Dallas, TX"];
  const input = (regions, venues) => ({
    today: "2026-12-13", dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions, venues
  });
  assert.equal(regionMatch(dallas, { city: "Dallas", region: "GA" }).status, "no_match");
  assert.equal(regionMatch(dallas, { city: "Dallas", region: "TX" }).status, "match");
  assert.equal(regionMatch(METRO, { city: "Oklahoma City", region: "TX" }).status, "no_match");
  assert.equal(regionMatch(METRO, { city: "Norman", region: "Arkansas" }).status, "no_match");
  assert.equal(regionMatch(METRO, { city: "Norman", region: "OK" }).status, "match");
  assert.equal(regionMatch(["DFW"], { city: "Dallas", region: "GA" }).status, "no_match");
  assert.equal(regionMatch(["DFW"], { city: "Fort Worth", region: "TX" }).status, "match");
  assert.equal(regionMatch(["ATX"], { city: "Austin", region: "MN" }).status, "no_match");
  assert.equal(regionMatch(["ATX"], { city: "Austin", region: "TX" }).status, "match");
  assert.equal(regionMatch(["Kansas City, KS"], { city: "Kansas City", region: "MO" }).status, "match", "Kansas City covers both states");
  assert.equal(regionMatch(["Kansas City, MO"], { city: "Kansas City", region: "KS" }).status, "match");
  assert.equal(regionMatch(["Kansas"], { city: "Kansas City", region: "MO" }).status, "no_match", "a state-only Kansas entry does not pull in Missouri");
  assert.equal(regionMatch(["Kansas"], { city: "Lawrence", region: "KS" }).status, "match");
  assert.equal(regionMatch(["Dallas, GA"], { city: "Dallas", region: "TX" }).status, "no_match", "an explicit other state is not widened to the Texas metro");
  const slate = dateSlate(input(dallas, [slateVenue("ga", "Dallas", "GA"), slateVenue("tx", "Dallas", "TX")]));
  assert.deepEqual(slate.entries.map((row) => row.venueId), ["tx"]);
  assert.equal(dateSlatePair(input(dallas, [slateVenue("ga", "Dallas", "GA")]), "ga", "2026-12-18").status, "excluded");
});

test("a city-and-state entry limits that city, and a bare city stays inside states named elsewhere", () => {
  const input = (regions, venues) => ({
    today: "2026-12-13", dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions, venues
  });
  assert.equal(regionMatch(["Dallas, TX"], { city: "El Paso", region: "TX" }).status, "no_match");
  assert.equal(regionMatch(["Dallas, TX"], { city: "Dallas", region: "TX" }).status, "match");
  assert.equal(regionMatch(["TX"], { city: "El Paso", region: "TX" }).status, "match", "a state-only entry still covers the state");
  assert.equal(regionMatch(["Texas"], { city: "El Paso", region: "TX" }).status, "match");
  assert.equal(regionMatch(["Oklahoma City, OK"], { city: "Guymon", region: "OK" }).status, "no_match");
  assert.equal(regionMatch(["Oklahoma City, OK"], { city: "Oklahoma City", region: "OK" }).status, "match");
  assert.equal(regionMatch(["TX", "Denton"], { city: "Denton", region: "MD" }).status, "no_match");
  assert.equal(regionMatch(["TX", "Denton"], { city: "Denton", region: "TX" }).status, "match");
  assert.equal(regionMatch(["Dallas, TX", "Denton"], { city: "Denton", region: "MD" }).status, "no_match");
  assert.equal(regionMatch(["Denton"], { city: "Denton", region: "MD" }).status, "match", "a lone city still matches any state");
  const slate = dateSlate(input(["Dallas, TX"], [slateVenue("elpaso", "El Paso", "TX"), slateVenue("dallas", "Dallas", "TX")]));
  assert.deepEqual(slate.entries.map((row) => row.venueId), ["dallas"]);
  assert.equal(dateSlatePair(input(["Dallas, TX"], [slateVenue("elpaso", "El Paso", "TX")]), "elpaso", "2026-12-18").status, "excluded");
  const denton = dateSlate(input(["TX", "Denton"], [slateVenue("md", "Denton", "MD"), slateVenue("tx", "Denton", "TX")]));
  assert.deepEqual(denton.entries.map((row) => row.venueId), ["tx"]);
});

test("trip routing counts OK and Oklahoma in the same city as the same place", () => {
  const plan = tripRoutes({
    today: "2026-12-01", busyDates: [], away: {},
    anchors: [{ id: "a1", kind: "confirmed", date: "2026-12-18", title: "Anchor show", venue: { id: "a", name: "Anchor Hall", city: "Norman", region: "OK", lat: null, lng: null } }],
    venues: [
      { id: "v", name: "Second Room", city: "Norman", region: "Oklahoma", lat: null, lng: null, doNotContact: false, activeStage: null, fitScore: null },
      { id: "t", name: "Texas Norman", city: "Norman", region: "TX", lat: null, lng: null, doNotContact: false, activeStage: null, fitScore: null }
    ]
  });
  const ideas = plan.routes.flatMap((route) => route.openNights.flatMap((night) => night.venues));
  assert.ok(ideas.length > 0, JSON.stringify(plan));
  assert.ok(ideas.every((idea) => idea.venueId === "v" && /Same city/.test(idea.reason)), "a same-named city in another state is not near");
});
