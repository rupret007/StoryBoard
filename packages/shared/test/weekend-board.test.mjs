import assert from "node:assert/strict";
import test from "node:test";
import { WEEKEND_BOARD_MAX_WEEKS, weekendBoard, weekendBoardQuerySchema, weekendNightDates } from "../dist/index.js";

test("weekend nights are Fridays and Saturdays from today, inclusive", () => {
  assert.deepEqual(weekendNightDates("2026-12-04", 2), ["2026-12-04", "2026-12-05", "2026-12-11", "2026-12-12"]);
  assert.deepEqual(weekendNightDates("2026-12-05", 1), ["2026-12-05", "2026-12-11"], "a Saturday start keeps tonight");
  assert.deepEqual(weekendNightDates("2026-12-06", 1), ["2026-12-11", "2026-12-12"]);
  assert.equal(weekendNightDates("2026-12-04", 99).length, WEEKEND_BOARD_MAX_WEEKS * 2, "capped");
  assert.deepEqual(weekendNightDates("2026-12-27", 1), ["2027-01-01", "2027-01-02"], "crosses the year");
  assert.throws(() => weekendNightDates("12/04/2026", 1));
});

test("the query takes 1 to 12 weeks and defaults to 8", () => {
  assert.equal(weekendBoardQuerySchema.parse({}).weeks, 8);
  assert.equal(weekendBoardQuerySchema.parse({ weeks: "3" }).weeks, 3);
  for (const weeks of ["0", "13", "x", "2.5"]) assert.equal(weekendBoardQuerySchema.safeParse({ weeks }).success, false, weeks);
  assert.equal(weekendBoardQuerySchema.safeParse({ weeks: "2", artistId: "x" }).success, false);
});

test("each night is booked, held, someone away, or open, with conflicts flagged", () => {
  const board = weekendBoard({
    today: "2026-12-04", weeks: 2,
    gigs: [{ date: "2026-12-04", eventId: "e1", title: "Example Hall", venueName: "Example Hall", status: "confirmed", opportunityId: "o1" }],
    bookings: [
      { date: "2026-12-04", opportunityId: "o1", title: "Example Hall show", stage: "confirmed" },
      { date: "2026-12-05", opportunityId: "o2", title: "Example Room show", stage: "hold" },
      { date: "2026-12-11", opportunityId: "o3", title: "Example Bar show", stage: "conversation" },
      { date: "2026-12-12", opportunityId: "o4", title: "Old show", stage: "closed" },
      { date: "2026-12-18", opportunityId: "o5", title: "Outside", stage: "hold" }
    ],
    away: [{ date: "2026-12-05", name: "Sam" }, { date: "2026-12-05", name: "Sam" }, { date: "2026-12-12", name: "Alex" }, { date: "2026-12-12", name: " " }]
  });
  assert.equal(board.from, "2026-12-04");
  assert.equal(board.to, "2026-12-12");
  assert.deepEqual(board.weekends.map((weekend) => [weekend.friday, weekend.nights.map((night) => [night.date, night.state, night.conflict])]), [
    ["2026-12-04", [["2026-12-04", "booked", false], ["2026-12-05", "held", true]]],
    ["2026-12-11", [["2026-12-11", "open", false], ["2026-12-12", "away", false]]]
  ]);
  const [first, second] = board.weekends;
  assert.equal(first.nights[0].holds.length, 0, "a booking already on the calendar is not listed twice");
  assert.deepEqual(first.nights[0].gigs, [{ eventId: "e1", title: "Example Hall", venueName: "Example Hall", status: "confirmed", opportunityId: "o1" }]);
  assert.deepEqual(first.nights[1].away, ["Sam"]);
  assert.deepEqual(second.nights[0].talks.map((row) => row.title), ["Example Bar show"], "talks do not take the night");
  assert.equal(second.nights[1].holds.length + second.nights[1].talks.length, 0, "closed bookings are ignored");
  assert.equal(first.nights[0].label, "Fri, Dec 4");
  assert.deepEqual(board.counts, { open: 1, booked: 1, held: 1, offer_pending: 0, away: 1, conflicts: 1 });
});

test("a night with a live offer is Offer pending, not Open", () => {
  const offer = (date, dealId, title, extra = {}) => ({ date, dealId, title, feeMinor: 60000, currency: "USD", opportunityId: null, move: null, ...extra });
  const board = weekendBoard({
    today: "2026-12-04", weeks: 3,
    gigs: [{ date: "2026-12-04", eventId: "e1", title: "Booked Hall", venueName: null, status: "confirmed", opportunityId: "o1" }],
    bookings: [
      { date: "2026-12-05", opportunityId: "o2", title: "Held Room", stage: "hold" },
      { date: "2026-12-12", opportunityId: "o6", title: "Offer stage, no deal yet", stage: "offer" },
      { date: "2026-12-18", opportunityId: "o7", title: "Rusty Amp booking", stage: "offer" }
    ],
    away: [{ date: "2026-12-11", name: "Sam" }],
    offers: [
      offer("2026-12-04", "d1", "Linked to the booked gig", { opportunityId: "o1" }),
      offer("2026-12-05", "d2", "Offer on a held night"),
      offer("2026-12-11", "d3", "Offer while Sam is away"),
      offer("2026-12-18", "d5", "Zeta offer"),
      offer("2026-12-18", "d4", "Rusty Amp $600", { opportunityId: "o7", move: { action: "accept", label: "Accept" } })
    ]
  });
  const nights = Object.fromEntries(board.weekends.flatMap((weekend) => weekend.nights.map((night) => [night.date, night])));
  assert.equal(nights["2026-12-04"].state, "booked", "a gig beats an offer");
  assert.equal(nights["2026-12-04"].offers.length, 0, "a deal linked to the gig on that night is not listed again");
  assert.equal(nights["2026-12-05"].state, "held", "a hold beats an offer");
  assert.equal(nights["2026-12-11"].state, "offer_pending");
  assert.equal(nights["2026-12-11"].conflict, true, "an offer with someone away is a conflict");
  assert.equal(nights["2026-12-12"].state, "offer_pending", "an offer-stage booking with no deal is a live offer, not a hold");
  assert.equal(nights["2026-12-12"].holds.length, 0);
  assert.equal(nights["2026-12-18"].state, "offer_pending");
  assert.deepEqual(nights["2026-12-18"].offers.map((row) => [row.title, row.move?.label ?? null]), [["Rusty Amp $600", "Accept"], ["Zeta offer", null]],
    "a deal for an offer-stage booking is listed once, sorted by title");
  assert.equal(nights["2026-12-19"].state, "open");
  assert.equal(board.counts.offer_pending, 3);
});

test("a Saturday start groups tonight under its Friday", () => {
  const board = weekendBoard({ today: "2026-12-05", weeks: 1, gigs: [], bookings: [], away: [] });
  assert.deepEqual(board.weekends.map((weekend) => [weekend.friday, weekend.nights.map((night) => night.date)]), [["2026-12-04", ["2026-12-05"]], ["2026-12-11", ["2026-12-11"]]]);
  assert.equal(board.counts.open, 2);
});
