import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { offerNet, bookingCopyLintViolations, OFFER_TRAVEL_CATEGORY } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

const base = {
  feeMinor: 60000, currency: "USD", floorMinor: 40000, floorCurrency: "USD", pastTravelMinor: null, pastTravelOn: null,
  driveMinutes: null, members: []
};

test("fee minus past travel at this venue, split across members, above the floor", () => {
  const net = offerNet({
    ...base, pastTravelMinor: 8000, pastTravelOn: "2026-10-01", driveMinutes: 90,
    members: [{ name: "Ada", basisPoints: 5000 }, { name: "Bo", basisPoints: null }, { name: "Cy", basisPoints: null }]
  });
  assert.equal(net.travelSource, "past_show", "a real past cost beats the drive estimate");
  assert.equal(net.travelMinor, 8000);
  assert.equal(net.netMinor, 52000);
  assert.deepEqual(net.members.map((row) => [row.name, row.basisPoints, row.amountMinor]), [["Ada", 5000, 26000], ["Bo", 2500, 13000], ["Cy", 2500, 13000]]);
  assert.equal(net.status, "above_floor");
  assert.equal(net.vsFloorMinor, 12000);
  assert.equal(net.counterFeeMinor, null);
  assert.equal(net.travelReason, "Travel $80.00, what you spent at your last show here on 2026-10-01");
  assert.equal(net.summary, "$600.00 fee minus $80.00 travel leaves $520.00; about $130.00 for the smallest share of 3 members. That is $120.00 over your floor of $400.00.");
});

test("below the floor after drive-time travel: counter at floor plus travel, rounded up to the next 25", () => {
  const net = offerNet({ ...base, feeMinor: 40000, driveMinutes: 90 });
  assert.equal(net.travelSource, "drive_estimate");
  assert.equal(net.travelMinor, 12600, "90 min each way at 70 cents a minute");
  assert.equal(net.netMinor, 27400);
  assert.equal(net.status, "below_floor");
  assert.equal(net.vsFloorMinor, -12600);
  assert.equal(net.counterFeeMinor, 55000);
  assert.equal(net.counterReason, "Counter at $550.00: your floor of $400.00 plus $126.00 travel, rounded up to the next 25.");
  assert.match(net.travelReason, /90 min each way at about 70 cents a minute/);
  assert.match(net.summary, /\$126\.00 under your floor of \$400\.00/);
});

test("unknown travel is said, not guessed; the counter says to add it", () => {
  const net = offerNet({ ...base, feeMinor: 30000 });
  assert.equal(net.travelSource, "unknown");
  assert.equal(net.travelMinor, null);
  assert.equal(net.netMinor, 30000);
  assert.match(net.summary, /\(travel not known\)/);
  assert.equal(net.counterFeeMinor, 40000);
  assert.match(net.counterReason, /Travel is not known, so add it if there is any\./);
  const euro = offerNet({ ...base, currency: "EUR", floorCurrency: "EUR", driveMinutes: 60 });
  assert.equal(euro.travelSource, "unknown", "the drive rate is in dollars, so no estimate in another currency");
});

test("no floor, a floor in another currency, and no fee each say so with no counter", () => {
  assert.equal(offerNet({ ...base, floorMinor: null }).status, "no_floor");
  assert.match(offerNet({ ...base, floorMinor: null }).summary, /No fee floor set\./);
  const other = offerNet({ ...base, floorCurrency: "CAD" });
  assert.equal(other.status, "no_floor");
  assert.match(other.summary, /Your floor is in CAD, so it is not compared\./);
  const none = offerNet({ ...base, feeMinor: null, driveMinutes: 30 });
  assert.equal(none.status, "no_fee");
  assert.equal(none.netMinor, null);
  assert.equal(none.counterFeeMinor, null);
});

test("splits that do not add up fall back to equal shares, and cents always sum to net", () => {
  const net = offerNet({ ...base, feeMinor: 10001, floorMinor: null, members: [{ name: "A", basisPoints: 8000 }, { name: "B", basisPoints: 8000 }, { name: "C", basisPoints: null }] });
  assert.deepEqual(net.members.map((row) => row.basisPoints), [3334, 3333, 3333]);
  assert.equal(net.members.reduce((sum, row) => sum + row.amountMinor, 0), 10001);
  const full = offerNet({ ...base, floorMinor: null, members: [{ name: "A", basisPoints: 6000 }, { name: "B", basisPoints: 4000 }] });
  assert.deepEqual(full.members.map((row) => row.amountMinor), [36000, 24000]);
});

test("same inputs give the same answer, inputs are echoed, and the copy passes the booking lint", () => {
  const input = { ...base, feeMinor: 40000, driveMinutes: 90, members: [{ name: "A", basisPoints: null }] };
  assert.deepEqual(offerNet(input), offerNet({ ...input }));
  assert.deepEqual(offerNet(input).inputs, input);
  const net = offerNet(input);
  assert.deepEqual(bookingCopyLintViolations([net.summary, net.travelReason, net.counterReason].join(" ")), []);
  assert.ok(OFFER_TRAVEL_CATEGORY.test("Gas") && OFFER_TRAVEL_CATEGORY.test("van travel") && !OFFER_TRAVEL_CATEGORY.test("Food"));
});
