import test from "node:test";
import assert from "node:assert/strict";
import {
  DATE_SLATE_LIMIT, DATE_SLATE_MAX_PER_DATE, DATE_SLATE_MAX_PER_VENUE, DATE_SLATE_WEIGHTS,
  bookingCopyLintViolations, dateSlate, dateSlateNights, dateSlatePair
} from "../dist/index.js";

// Friday Dec 4, 2026. Fictional venues; map points are public city centres.
const TODAY = "2026-12-04";
const venue = (id, patch = {}) => ({
  id, name: `Example ${id}`, city: "Example City", region: "TX", lat: null, lng: null,
  fitScore: null, fitSource: null, programmingMonths: [], driveMinutes: null, doNotContact: false, activeStage: null, ...patch
});
const input = (patch = {}) => ({
  today: TODAY,
  dates: ["2026-12-05", "2026-12-11", "2026-12-12"],
  venues: [venue("hall", { fitScore: 80, fitSource: "rating", driveMinutes: 30 })],
  memberBusy: [], taken: [], shows: [], maxDriveMinutes: 120, regions: [],
  ...patch
});
const pairs = (slate) => slate.entries.map((row) => `${row.date}:${row.venueId}`);

test("a night with any member away is left out for every venue, with who and nothing private", () => {
  const slate = dateSlate(input({
    memberBusy: [{ date: "2026-12-11", name: "Sam" }, { date: "2026-12-11", name: "Alex" }, { date: "2026-12-12", name: "Busy (other band)", otherBand: true }]
  }));
  assert.deepEqual(pairs(slate), ["2026-12-05:hall"]);
  const nights = slate.excluded.filter((row) => row.kind === "member_conflict");
  assert.deepEqual(nights.map((row) => [row.date, row.venueId, row.reason]), [
    ["2026-12-11", null, "Alex, Sam away"],
    ["2026-12-12", null, "A member is busy with another band"]
  ]);
  assert.doesNotMatch(JSON.stringify(slate), /Busy \(other band\)/, "the other band is never named, not even by its label");
  assert.equal(slate.counts.openNights, 1);
});

test("held and booked nights are left out; a conflict on a held night says both", () => {
  const slate = dateSlate(input({
    taken: [{ date: "2026-12-05", state: "held" }, { date: "2026-12-11", state: "booked" }, { date: "2026-12-11", state: "held" }, { date: "2026-12-12", state: "held" }],
    memberBusy: [{ date: "2026-12-12", name: "Sam" }]
  }));
  assert.deepEqual(slate.entries, []);
  assert.deepEqual(slate.excluded.map((row) => [row.date, row.kind, row.reason]), [
    ["2026-12-05", "taken", "Already held"],
    ["2026-12-11", "taken", "Already booked"],
    ["2026-12-12", "member_conflict", "Sam away; already held"]
  ]);
});

test("past the drive limit is left out with the reason, except the night after a nearby show", () => {
  const austin = { lat: 30.2672, lng: -97.7431 };
  const roundRock = { lat: 30.5083, lng: -97.6789 };
  const far = venue("far", { driveMinutes: 200, fitScore: 90, fitSource: "computed", ...roundRock });
  const away = venue("away", { driveMinutes: 200, fitScore: 90, fitSource: "computed" });
  const slate = dateSlate(input({
    venues: [venue("hall", { fitScore: 80, fitSource: "rating", driveMinutes: 30 }), far, away],
    shows: [{ date: "2026-12-11", title: "Example show", venueName: "Example Anchor", ...austin }],
    taken: [{ date: "2026-12-11", state: "booked" }]
  }));
  assert.deepEqual(pairs(slate).sort(), ["2026-12-05:hall", "2026-12-12:far", "2026-12-12:hall"]);
  const routed = slate.entries.find((row) => row.venueId === "far");
  assert.match(routed.reason, /^Night after your Fri show at Example Anchor \(\d+ mi\), fit 90\/100$/);
  assert.equal(routed.factors.routing, DATE_SLATE_WEIGHTS.routing);
  assert.equal(routed.factors.drive, 0, "a routed night does not also score the drive from home");
  const venueRows = slate.excluded.filter((row) => row.kind === "over_drive");
  assert.deepEqual(venueRows.map((row) => [row.venueId, row.date, row.reason]), [
    ["away", null, "200 min drive; your limit is 120"],
    ["far", null, "200 min drive; your limit is 120; kept only the night after a nearby show"]
  ]);
  const unlimited = dateSlate(input({ venues: [away], maxDriveMinutes: null }));
  assert.equal(unlimited.counts.ranked, 3, "no limit set means no drive rule is applied");
  assert.equal(unlimited.entries.length, DATE_SLATE_MAX_PER_VENUE);
});

test("outside the band's regions is left out, and so is an unrecorded region", () => {
  const slate = dateSlate(input({
    venues: [venue("in", { region: "tx", driveMinutes: 30 }), venue("out", { region: "OK", driveMinutes: 30 }), venue("unknown", { region: null, driveMinutes: 30 })],
    regions: ["TX"]
  }));
  assert.deepEqual([...new Set(slate.entries.map((row) => row.venueId))], ["in"]);
  assert.deepEqual(slate.excluded.map((row) => [row.venueId, row.kind, row.reason]), [
    ["out", "outside_region", "OK is outside your regions"],
    ["unknown", "unknown_region", "Region not recorded; your regions are TX. Add it in Venues to rank this venue"]
  ]);
  const anywhere = dateSlate(input({ venues: [venue("unknown", { region: "  ", driveMinutes: 30 })], regions: [] }));
  assert.equal(anywhere.counts.ranked, 3, "no regions set means no region rule is applied");
});

test("with a drive limit and regions set, an unknown drive time or region never passes, not even the night after a show", () => {
  const austin = { lat: 30.2672, lng: -97.7431 };
  const roundRock = { lat: 30.5083, lng: -97.6789 };
  const rules = { maxDriveMinutes: 90, regions: ["TX"] };
  const venues = [
    venue("known", { fitScore: 80, fitSource: "rating", driveMinutes: 30, region: "TX" }),
    venue("no-drive", { fitScore: 99, fitSource: "rating", driveMinutes: null, region: "TX", ...roundRock }),
    venue("no-region", { fitScore: 99, fitSource: "rating", driveMinutes: 20, region: null, ...roundRock }),
    venue("neither", { fitScore: 99, fitSource: "rating", driveMinutes: null, region: "" }),
    venue("bad-drive", { fitScore: 99, fitSource: "rating", driveMinutes: Number.NaN, region: "TX" })
  ];
  const shows = [{ date: "2026-12-11", title: "Example show", venueName: "Example Anchor", ...austin }];
  const slate = dateSlate(input({ ...rules, venues, shows, taken: [{ date: "2026-12-11", state: "booked" }] }));
  assert.deepEqual([...new Set(slate.entries.map((row) => row.venueId))], ["known"]);
  assert.deepEqual(slate.excluded.filter((row) => row.venueId).map((row) => [row.venueId, row.kind, row.reason]), [
    ["bad-drive", "unknown_drive", "Drive time not recorded; your limit is 90 min. Add it in Venues to rank this venue"],
    ["neither", "unknown_drive", "Drive time not recorded; your limit is 90 min; region not recorded; your regions are TX. Add it in Venues to rank this venue"],
    ["no-drive", "unknown_drive", "Drive time not recorded; your limit is 90 min. Add it in Venues to rank this venue"],
    ["no-region", "unknown_region", "Region not recorded; your regions are TX. Add it in Venues to rank this venue"]
  ]);
  for (const id of ["no-drive", "no-region", "neither", "bad-drive"]) {
    for (const date of ["2026-12-05", "2026-12-12"]) {
      const pair = dateSlatePair(input({ ...rules, venues, shows }), id, date);
      assert.equal(pair.status, "excluded", `${id} ${date} cannot be staged`);
      assert.match(pair.reason, /not recorded/);
    }
  }
  assert.doesNotMatch(JSON.stringify(slate.entries), /not recorded/, "no ranked row carries an unknown");
});

test("do-not-contact venues never appear, not even as an exclusion; in-progress venues are listed out", () => {
  const slate = dateSlate(input({
    venues: [venue("closed", { doNotContact: true, fitScore: 100, fitSource: "rating" }), venue("talking", { activeStage: "conversation" }), venue("hall", { driveMinutes: 30 })]
  }));
  const text = JSON.stringify(slate);
  assert.equal(text.includes("closed"), false);
  assert.equal(slate.counts.hiddenDoNotContact, 1);
  assert.deepEqual(slate.excluded.map((row) => [row.venueId, row.reason]), [["talking", "Already in progress (conversation)"]]);
  assert.equal(dateSlatePair(input({ venues: [venue("closed", { doNotContact: true })] }), "closed", "2026-12-05").status, "excluded");
});

test("ties break by date then venue id, and input order never changes the slate", () => {
  // Both score 55: rating 80 → 40 + 30/120 drive → 15; computed 60 → 30 + 60/120 → 10 + booking now → 15.
  const venues = [
    venue("b-room", { fitScore: 60, fitSource: "computed", driveMinutes: 60, programmingMonths: [12] }),
    venue("a-hall", { fitScore: 80, fitSource: "rating", driveMinutes: 30 })
  ];
  const slate = dateSlate(input({ venues }));
  assert.ok(slate.entries.every((row) => row.score === 55));
  assert.deepEqual(pairs(slate), ["2026-12-05:a-hall", "2026-12-05:b-room", "2026-12-11:a-hall", "2026-12-11:b-room"]);
  const shuffled = dateSlate(input({ venues: [...venues].reverse(), dates: ["2026-12-12", "2026-12-05", "2026-12-11", "2026-12-05"] }));
  assert.deepEqual(shuffled, slate);
  assert.equal(slate.entries[1].reason, "Fit 60/100, 60 min drive, booking now");
  assert.equal(slate.entries[0].reason, "Your rating 80/100, 30 min drive");
});

test("each row explains itself in one clean line, and the slate is capped per venue, per night and overall", () => {
  const venues = Array.from({ length: 8 }, (_, index) => venue(`v${index}`, { fitScore: 90 - index, fitSource: "computed", driveMinutes: 20 }));
  const dates = dateSlateNights(TODAY, 4, [5, 6]);
  assert.deepEqual(dates.slice(0, 3), ["2026-12-05", "2026-12-11", "2026-12-12"], "starts tomorrow");
  const slate = dateSlate(input({ venues, dates }));
  assert.equal(slate.entries.length, DATE_SLATE_LIMIT);
  const byVenue = Map.groupBy(slate.entries, (row) => row.venueId);
  const byDate = Map.groupBy(slate.entries, (row) => row.date);
  assert.ok([...byVenue.values()].every((rows) => rows.length <= DATE_SLATE_MAX_PER_VENUE));
  assert.ok([...byDate.values()].every((rows) => rows.length <= DATE_SLATE_MAX_PER_DATE));
  assert.equal(slate.counts.ranked, 8 * dates.length);
  for (const row of slate.entries) {
    assert.ok(row.reason.length > 0 && row.reason.length <= 120 && !/[\n\r]/.test(row.reason));
    assert.equal(row.score, row.factors.fit + row.factors.drive + row.factors.season + row.factors.routing);
  }
  assert.deepEqual(bookingCopyLintViolations(JSON.stringify(slate)), []);
  assert.match(dateSlate(input({ venues: [venue("x")], maxDriveMinutes: null })).entries[0].reason, /^Fit not scored yet$/);
  assert.deepEqual(dateSlate(input({ venues: [venue("x")] })).entries, [], "no drive time under a limit is not ranked");
});

test("empty inputs give an empty slate, never an error", () => {
  for (const patch of [{ venues: [] }, { dates: [] }, { dates: ["not-a-date"] }, { dates: ["2026-12-04", "2026-11-01"] }]) {
    const slate = dateSlate(input(patch));
    assert.deepEqual(slate.entries, []);
    assert.equal(slate.counts.shown, 0);
  }
  assert.deepEqual(dateSlate(input({ dates: ["2026-12-04"] })).excluded.map((row) => row.kind), ["past"]);
  assert.throws(() => dateSlate(input({ today: "12/04/2026" })), /YYYY-MM-DD/);
});

test("the re-check before staging gives the current reason a pair is out", () => {
  const base = input();
  assert.equal(dateSlatePair(base, "hall", "2026-12-05").status, "ranked");
  assert.deepEqual(dateSlatePair(input({ memberBusy: [{ date: "2026-12-05", name: "Sam" }] }), "hall", "2026-12-05"), { status: "excluded", reason: "Sam away" });
  assert.deepEqual(dateSlatePair(input({ venues: [venue("hall", { driveMinutes: 500 })] }), "hall", "2026-12-05"), { status: "excluded", reason: "500 min drive; your limit is 120" });
  assert.match(dateSlatePair(base, "hall", "2027-03-05").reason, /not one of the nights/);
  assert.equal(dateSlatePair(base, "missing", "2026-12-05").status, "excluded");
});

test("scoring weights are frozen named constants", () => {
  assert.ok(Object.isFrozen(DATE_SLATE_WEIGHTS) && Object.isFrozen(DATE_SLATE_WEIGHTS.season));
  assert.throws(() => { "use strict"; DATE_SLATE_WEIGHTS.fitMax = 99; }, TypeError);
  assert.deepEqual({ ...DATE_SLATE_WEIGHTS, season: { ...DATE_SLATE_WEIGHTS.season } }, {
    fitMax: 50, fitUnknown: 15, driveMax: 20, routing: 15, season: { open_now: 15, opens_soon: 8, unknown: 0, closed: -15 }
  });
});
