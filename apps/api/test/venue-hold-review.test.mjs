import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";

import review from "../dist/booking/venue-hold-review.js";

const { assertVenueHoldCanConfirm, assertBookingReplyCanAdvance } = review;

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

test("an equally recent decline prevents advancing the original offer but a different opportunity does not", async () => {
  const offer = { id: "reply", opportunityId: opportunity.id, intent: "offer", receivedAt: now };
  const decline = { id: "pass", opportunityId: opportunity.id, artistId: "band", intent: "decline", receivedAt: now };
  const db = { bookingReply: { findFirst: async ({ where, select }) => {
    assert.deepEqual(select, { id: true });
    return where.artistId === decline.artistId && where.opportunityId === decline.opportunityId &&
      where.id.not !== decline.id && where.receivedAt.gte <= decline.receivedAt && where.intent.in.includes(decline.intent)
      ? { id: decline.id } : null;
  } } };
  await assert.rejects(assertBookingReplyCanAdvance(db, "band", offer), /latest replies/);
  await assertBookingReplyCanAdvance(db, "band", { ...offer, opportunityId: "other" });
  await assertBookingReplyCanAdvance(db, "other-band", offer);
});
