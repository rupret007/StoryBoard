import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { rankVenueTargets, venueContactLaneTaskTitle, VENUE_TARGET_LIMIT } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const TODAY = "2026-12-03";
const NO_RULES = { maxDriveMinutes: null, regions: [] };
const venue = (id, patch = {}) => ({
  venueId: id, name: `Example ${id}`, city: "Example City", region: "TX", fitLevel: "possible", fitScore: null, tier: null,
  doNotContact: false, hasEmail: true, hasWebsite: false, lastContactedOn: null, activeStage: null, season: "unknown",
  driveMinutes: null, ...patch
});
const ids = (rows) => rows.map((row) => row.venueId);

test("do-not-contact, in-progress and recently contacted venues are left out with a reason", () => {
  const list = rankVenueTargets([
    venue("a"),
    venue("dnc", { doNotContact: true, fitLevel: "strong" }),
    venue("busy", { activeStage: "offer" }),
    venue("target-stage", { activeStage: "target" }),
    venue("recent", { lastContactedOn: "2026-11-20" }),
    venue("edge", { lastContactedOn: "2026-11-03" })
  ], NO_RULES, TODAY);
  assert.deepEqual(ids(list.pitch).sort(), ["a", "edge", "target-stage"]);
  assert.deepEqual(list.excluded.map((row) => [row.venueId, row.reason]), [
    ["busy", "Already in progress (offer)"],
    ["dnc", "Marked do not contact"],
    ["recent", "Contacted 13 days ago"]
  ]);
});

test("fit, tier, recency and season order the list, and each row says why", () => {
  const list = rankVenueTargets([
    venue("weak", { fitLevel: "weak" }),
    venue("strong", { fitLevel: "strong" }),
    venue("strong-cold", { fitLevel: "strong", tier: "cold" }),
    venue("possible-regular", { tier: "regular", season: "open_now" }),
    venue("possible-old", { lastContactedOn: "2026-06-01" })
  ], NO_RULES, TODAY);
  assert.deepEqual(ids(list.pitch), ["possible-regular", "strong", "strong-cold", "possible-old", "weak"]);
  assert.deepEqual(list.pitch.map((row) => row.score), [60, 50, 40, 33, 15]);
  assert.deepEqual(list.pitch[0].reasons, ["Possible fit", "A regular room for you", "Never contacted", "Booking season is open"]);
  assert.ok(list.pitch[3].reasons.includes("Last contacted 185 days ago"));
  const closed = rankVenueTargets([venue("x", { season: "closed" }), venue("y")], NO_RULES, TODAY);
  assert.deepEqual(ids(closed.pitch), ["y", "x"], "a closed season ranks lower");
});

test("rules are checked only where set; a broken rule warns and ranks lower but never hides the venue", () => {
  const rows = [venue("far", { fitLevel: "strong", driveMinutes: 300 }), venue("near", { driveMinutes: 60 }), venue("unknown")];
  assert.deepEqual(rankVenueTargets(rows, NO_RULES, TODAY).pitch.flatMap((row) => row.ruleWarnings), []);
  const ranked = rankVenueTargets(rows, { maxDriveMinutes: 120, regions: [] }, TODAY).pitch;
  assert.deepEqual(ids(ranked), ["near", "unknown", "far"]);
  assert.deepEqual(ranked[2].ruleWarnings, ["300 minutes away; your limit is 120."]);
  assert.deepEqual(ranked[1].ruleWarnings, ["Drive time not recorded; check it against your limit."]);
  const regional = rankVenueTargets([venue("ok", { region: "tx" }), venue("out", { region: "OK", fitLevel: "strong" }), venue("blank", { region: null })],
    { maxDriveMinutes: null, regions: [" TX "] }, TODAY).pitch;
  assert.deepEqual(regional.find((row) => row.venueId === "out").ruleWarnings, ["OK is outside your regions."]);
  assert.deepEqual(regional.find((row) => row.venueId === "ok").ruleWarnings, []);
  assert.deepEqual(regional.find((row) => row.venueId === "blank").ruleWarnings, ["Region not recorded; check it against your regions."]);
  assert.ok(regional.findIndex((row) => row.venueId === "ok") < regional.findIndex((row) => row.venueId === "out"), "out of region ranks below in region at the same fit");
});

test("no-email venues go to the call / web-form lane, and each list stops at ten", () => {
  const many = Array.from({ length: 14 }, (_, index) => venue(`e${String(index).padStart(2, "0")}`));
  const lane = [venue("form", { hasEmail: false, hasWebsite: true }), venue("phone", { hasEmail: false })];
  const list = rankVenueTargets([...many, ...lane], NO_RULES, TODAY);
  assert.equal(VENUE_TARGET_LIMIT, 10);
  assert.equal(list.pitch.length, 10);
  assert.ok(list.pitch.every((row) => row.contactPath === "email"));
  assert.deepEqual(list.callLane.map((row) => [row.venueId, row.contactPath]), [["form", "web_form"], ["phone", "call"]]);
  assert.equal(venueContactLaneTaskTitle("Example Hall", "call"), "Call: Example Hall (ask about open dates and how they book)");
  assert.equal(venueContactLaneTaskTitle("Example Hall", "web_form"), "Use the web form: Example Hall (ask about open dates and how they book)");
});
