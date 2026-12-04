import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { tripRoutes, tripMiles, bookingCopyLintViolations, TRIP_ROUTING_MAX_MILES } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

// Austin, about 75 miles to San Antonio and 190 to Dallas.
const AUSTIN = { lat: 30.2672, lng: -97.7431 };
const SAN_ANTONIO = { lat: 29.4241, lng: -98.4936 };
const DALLAS = { lat: 32.7767, lng: -96.797 };
const hall = { id: "v-hall", name: "Example Hall", city: "Austin", region: "TX", ...AUSTIN };
const venue = (id, patch = {}) => ({ id, name: `Example ${id}`, city: "Austin", region: "TX", lat: null, lng: null, doNotContact: false, activeStage: null, fitScore: null, ...patch });
const anchor = (patch = {}) => ({ id: "event:e1", kind: "confirmed", date: "2027-03-13", title: "Spring show", venue: hall, ...patch });
const base = (patch = {}) => ({ today: "2027-03-01", anchors: [anchor()], busyDates: ["2027-03-13"], away: {}, venues: [], ...patch });

test("miles are straight-line and rounded", () => {
  assert.ok(Math.abs(tripMiles(AUSTIN, SAN_ANTONIO) - 74) <= 2);
  assert.ok(tripMiles(AUSTIN, DALLAS) > TRIP_ROUTING_MAX_MILES);
  assert.equal(tripMiles(AUSTIN, AUSTIN), 0);
});

test("open nights either side of a confirmed show get nearby venues, closest first, each with a reason", () => {
  const { routes } = tripRoutes(base({
    venues: [
      venue("sa", { city: "San Antonio", ...SAN_ANTONIO, fitScore: 80 }),
      venue("dallas", { city: "Dallas", ...DALLAS }),
      venue("same-city"),
      venue("near", { lat: 30.3, lng: -97.75 }),
      venue("dnc", { lat: 30.27, lng: -97.74, doNotContact: true }),
      venue("busy", { lat: 30.27, lng: -97.74, activeStage: "conversation" }),
      venue("other-region", { region: "OK" }),
      { ...venue("v-hall"), ...hall, doNotContact: false, activeStage: null, fitScore: null }
    ]
  }));
  assert.equal(routes.length, 1);
  const route = routes[0];
  assert.deepEqual(route.openNights.map((night) => [night.date, night.offset]), [["2027-03-11", -2], ["2027-03-12", -1], ["2027-03-14", 1], ["2027-03-15", 2]]);
  const friday = route.openNights[1];
  assert.equal(friday.reason, "The night before your confirmed show at Example Hall");
  assert.deepEqual(friday.venues.map((row) => row.venueId), ["near", "sa", "same-city"], "nearest first; far, DNC, in-progress, other region and the anchor venue left out");
  assert.match(friday.venues[0].reason, /^\d+ miles from Example Hall$/);
  assert.match(friday.venues[1].reason, /miles from Example Hall; your rating 80\/100/);
  assert.equal(friday.venues[2].reason, "Same city as Example Hall (Austin); no map point to measure");
  assert.equal(friday.venues[2].miles, null);
  const words = JSON.stringify(routes);
  assert.deepEqual(bookingCopyLintViolations(words), []);
});

test("booked, held or away nights are skipped with a reason; past nights and far-off or past anchors are left out", () => {
  const { routes } = tripRoutes(base({
    today: "2027-03-12",
    busyDates: ["2027-03-13", "2027-03-14"],
    away: { "2027-03-15": ["Sam", "Alex"] },
    anchors: [anchor(), anchor({ id: "booking:o2", kind: "held", date: "2027-12-01" }), anchor({ id: "event:old", date: "2027-03-01" })]
  }));
  assert.deepEqual(routes.map((route) => route.anchorId), ["event:e1"]);
  const route = routes[0];
  assert.deepEqual(route.openNights.map((night) => night.date), ["2027-03-12"], "the 11th is already past");
  assert.deepEqual(route.skipped.map((night) => [night.date, night.reason]), [["2027-03-14", "Already booked or held"], ["2027-03-15", "Alex, Sam away"]]);
});

test("two anchors close together never suggest each other's night, and held dates say so", () => {
  const { routes } = tripRoutes(base({ anchors: [anchor(), anchor({ id: "booking:o2", kind: "held", date: "2027-03-14", title: "Held show" })], busyDates: [] }));
  assert.ok(!routes[0].openNights.some((night) => night.date === "2027-03-14"));
  assert.ok(!routes[1].openNights.some((night) => night.date === "2027-03-13"));
  assert.match(routes[1].openNights.find((night) => night.offset === 1).reason, /The night after your held date at Example Hall/);
});

test("same inputs give the same routes", () => {
  const input = base({ venues: [venue("a", { lat: 30.3, lng: -97.75 }), venue("b")] });
  assert.deepEqual(tripRoutes(input), tripRoutes(structuredClone(input)));
});
