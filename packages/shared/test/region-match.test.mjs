import assert from "node:assert/strict";
import test from "node:test";
import { dateSlate, dateSlatePair, failingRegionFixtures, normalizeUsState, rankVenueTargets, regionMatch, sameCountry, sameRegion, tripRoutes, unconstrainedRegionCities } from "../dist/index.js";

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

test("sameCountry treats the ways to write the United States as one country", () => {
  assert.equal(sameCountry("US", "United States"), true);
  assert.equal(sameCountry("U.S.A.", "usa"), true);
  assert.equal(sameCountry("US", "CA"), false);
  assert.equal(sameCountry("Canada", " canada "), true);
  assert.equal(sameCountry("日本", "中国"), false);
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
  assert.deepEqual(list.excluded.map((row) => row.reason), ["Already in progress (Maybe later)"]);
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

test("a state written with a country, a ZIP, or odd punctuation still limits the city, and an unreadable state does not match", () => {
  const dallas = ["Dallas, TX"];
  const miss = [
    "GA, USA", "Georgia, USA", "Dallas, GA 30132", "Georgia (US)", "ga, usa", "GA,USA", "Georgia, U.S.A.",
    "GA / USA", "Dallas, GA, 30132", "Georgia (U.S.)", "GA 30303", "dallas, georgia, united states",
    "GA, United States", "Georgia — USA", "Ga., USA", "GA 30303-1234", "Dallas, GA USA", "ＧＡ，ＵＳＡ",
    "Georgia (USA)", "GA, US", "Narnia", "USA", "EU", "Georgia, Canada", "GA30132", "Dallas", "??",
    "Washington, DC", "U.S.", "United States of America"
  ];
  for (const region of miss) {
    assert.equal(regionMatch(dallas, { city: "Dallas", region }).status, "no_match", region);
  }
  assert.equal(regionMatch(["DFW"], { city: "Dallas", region: "GA, USA" }).status, "no_match");
  assert.equal(regionMatch(["DFW"], { city: "Fort Worth", region: "ga / usa" }).status, "no_match");
  assert.equal(regionMatch(METRO, { city: "Norman", region: "Arkansas, USA" }).status, "no_match");
  assert.equal(regionMatch(METRO, { city: "Oklahoma City", region: "ARK." }).status, "no_match");
  assert.equal(regionMatch(["ATX"], { city: "Austin", region: "MN, USA" }).status, "no_match");
  assert.equal(regionMatch(["ATX"], { city: "Austin", region: "Austin, MN 55912" }).status, "no_match");
  assert.equal(regionMatch(["Oklahoma City, OK"], { city: "Guymon", region: "OK, USA" }).status, "no_match");
  assert.equal(regionMatch(["Oklahoma City, OK"], { city: "Oklahoma City", region: "Oklahoma City" }).status, "no_match", "a city name is not a state");
  assert.equal(regionMatch(["TX", "Denton"], { city: "Denton", region: "Narnia" }).status, "no_match");
  assert.equal(regionMatch(["GA"], { city: "Atlanta", region: "Georgia, Canada" }).status, "no_match", "Canada does not become Georgia");
  assert.equal(regionMatch(dallas, { city: "El Paso", region: "TX 79901" }).status, "no_match");
  const hit = ["TX, USA", "Texas (US)", "Dallas, TX 75201", "Texas, United States", "tx 75201-1234", "dAlLaS, Tx (US)", "TX / USA", "Tex., U.S.A."];
  for (const region of hit) {
    assert.equal(regionMatch(dallas, { city: "Dallas", region }).status, "match", region);
  }
  assert.equal(regionMatch(["TX"], { city: "El Paso", region: "TX, USA" }).status, "match");
  assert.equal(regionMatch(["Texas"], { city: "El Paso", region: "Texas (US)" }).status, "match");
  assert.equal(regionMatch(["DFW"], { city: "Dallas", region: "TX, USA" }).status, "match");
  assert.equal(regionMatch(["Kansas City, KS"], { city: "Kansas City", region: "Missouri, USA" }).status, "match");
  assert.equal(regionMatch(["NY"], { city: "Buffalo", region: "New York, NY 10001" }).status, "match");
  assert.equal(regionMatch(["NC"], { city: "Durham", region: "North Carolina, USA" }).status, "match");
  assert.equal(regionMatch(["Denton"], { city: "Denton", region: "Narnia" }).status, "match", "a lone city still has no state limit");
  assert.equal(regionMatch(["Denton"], { city: "Denton", region: "MD" }).status, "match");
  assert.equal(regionMatch(["TX", "Denton"], { city: "Denton", region: "TX, USA" }).status, "match");
  assert.equal(regionMatch(dallas, { city: "Dallas", region: null }).status, "unknown");
  assert.equal(regionMatch(dallas, { city: "Dallas", region: "   " }).status, "unknown");
  const slate = dateSlate({
    today: "2026-12-13", dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions: dallas,
    venues: [slateVenue("gausa", "Dallas", "GA, USA"), slateVenue("tx", "Dallas", "TX, USA")]
  });
  assert.deepEqual(slate.entries.map((row) => row.venueId), ["tx"]);
  assert.equal(dateSlatePair({
    today: "2026-12-13", dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null, regions: dallas,
    venues: [slateVenue("gausa", "Dallas", "GA, USA")]
  }, "gausa", "2026-12-18").status, "excluded");
  assert.deepEqual(unconstrainedRegionCities(["Denton"]), ["Denton"]);
  assert.deepEqual(unconstrainedRegionCities(["Dallas, TX"]), []);
  assert.deepEqual(unconstrainedRegionCities(["TX", "Denton"]), []);
  assert.deepEqual(unconstrainedRegionCities(["DFW", "Oklahoma City", "Austin", "Kansas City"]), []);
  assert.deepEqual(unconstrainedRegionCities(["Denton", "Paris"]), ["Denton", "Paris"]);
});

test("region fixtures from every round fail closed", () => {
  assert.deepEqual(failingRegionFixtures(), []);
  const slate = dateSlate({
    today: "2026-12-13", dates: ["2026-12-18"], memberBusy: [], taken: [], shows: [], maxDriveMinutes: null,
    regions: ["LA"],
    venues: [
      slateVenue("greater", "Los Angeles", "Greater LA"),
      slateVenue("east", "Los Angeles", "East LA"),
      slateVenue("real", "Shreveport", "LA")
    ]
  });
  assert.deepEqual(slate.entries.map((row) => row.venueId), ["real"]);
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

test("two different state codes in one region fail closed", () => {
  const cities = [["Bangor", "ME"], ["Tulsa", "OK"], ["Dallas", "TX"], ["Winston-Salem", "NC"]];
  const codes = ["me", "ME", "Me", "ok", "OK", "Ok", "tx", "TX", "Tx", "nc", "NC", "Nc", "la", "LA", "La", "in", "IN", "or", "OR", "ga", "GA"];
  function casings(code) {
    const lower = code.toLowerCase();
    const upper = code.toUpperCase();
    return [lower, upper, `${upper.slice(0, 1)}${lower.slice(1)}`];
  }
  for (const [city, home] of cities) {
    for (const own of casings(home)) {
      assert.equal(regionMatch([home], { city, region: `${city}, ${own}` }).status, "match", `${city}, ${own}`);
      assert.equal(regionMatch([home], { city, region: `${city}, ${own} - ${own}` }).status, "match", `${city}, ${own} - ${own}`);
      for (const other of codes) {
        const otherState = normalizeUsState(other);
        const region = `${city}, ${own} - ${other}`;
        const status = regionMatch([home], { city, region }).status;
        if (!otherState || otherState === home) assert.equal(status, "match", region);
        else assert.equal(status, "no_match", region);
      }
    }
  }
});

test("or before another state code fails closed", () => {
  const cities = [["Bangor", "ME"], ["Tulsa", "OK"], ["Dallas", "TX"], ["Winston-Salem", "NC"]];
  const codes = ["me", "ME", "nh", "NH", "ok", "OK", "tx", "TX", "la", "LA", "ga", "GA", "or", "OR", "in", "IN"];
  const joins = [", or ", " or "];
  for (const [city, home] of cities) {
    for (const own of [home, home.toLowerCase()]) {
      for (const join of joins) {
        const same = `${city}, ${own}${join}${own}`;
        assert.equal(regionMatch([home], { city, region: same }).status, "match", same);
        for (const other of codes) {
          const otherState = normalizeUsState(other);
          const region = `${city}, ${own}${join}${other}`;
          const status = regionMatch([home], { city, region }).status;
          if (!otherState || otherState === home) assert.equal(status, "match", region);
          else assert.equal(status, "no_match", region);
        }
      }
    }
  }
});
