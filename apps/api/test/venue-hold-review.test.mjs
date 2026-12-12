import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";

const { assertVenueHoldCanConfirm } = await import("../dist/booking/venue-hold-review.js");

function tx(timezone) {
  return {
    bookingReply: { findMany: async () => [{ evidence: [{ venueHolds: [{ date: "2027-03-11", position: 1, challenged: true }] }] }] },
    managerSettings: { findUnique: async () => ({ timezone }) }
  };
}

const opportunity = {
  id: "opp", stage: "hold",
  targetDate: new Date("2027-03-11T12:00:00.000Z"),
  holdExpiresOn: new Date("2027-03-11T12:00:00.000Z")
};
const now = new Date("2027-03-12T04:30:00.000Z");

test("a challenged hold is not expired by assuming America/Chicago when the band timezone is missing", async () => {
  await assert.rejects(assertVenueHoldCanConfirm(tx(null), "band", opportunity, "2027-03-11", now), /Set the band timezone/);
  await assertVenueHoldCanConfirm(tx("America/Chicago"), "band", opportunity, "2027-03-11", now);
  await assert.rejects(assertVenueHoldCanConfirm(tx("UTC"), "band", opportunity, "2027-03-11", now), /challenge deadline/);
});

test("the band timezone is asked for only when the deadline timing is the one thing missing", async () => {
  for (const unrecorded of [
    { ...opportunity, stage: "offer" },
    { ...opportunity, targetDate: new Date("2027-03-12T12:00:00.000Z") },
    { ...opportunity, holdExpiresOn: null }
  ]) {
    await assert.rejects(
      assertVenueHoldCanConfirm(tx(null), "band", unrecorded, "2027-03-11", now),
      (error) => /challenge deadline/.test(error.message) && !/timezone/.test(error.message)
    );
  }
});
