import assert from "node:assert/strict";
import test from "node:test";
import {
  BOOKING_ORGANIZATION_MAX_VENUES, bookingCopyLintViolations, bookingOrganizationCreateSchema, bookingOrganizationPatchSchema,
  bookingOrganizationSummary, bookingOrganizationVenuesSchema, BOOKING_ORGANIZATION_KIND_LABELS
} from "../dist/index.js";

test("create and patch inputs are strict and trimmed", () => {
  assert.deepEqual(bookingOrganizationCreateSchema.parse({ name: "  Example Presents " }), { name: "Example Presents", kind: "promoter" });
  assert.equal(bookingOrganizationCreateSchema.parse({ name: "Example Fest", kind: "festival", notes: null }).notes, null);
  for (const body of [{}, { name: " " }, { name: "x".repeat(121) }, { name: "A", kind: "label" }, { name: "A", artistId: "x" }, { name: "A", notes: "n".repeat(1001) }]) {
    assert.equal(bookingOrganizationCreateSchema.safeParse(body).success, false, JSON.stringify(body).slice(0, 60));
  }
  assert.equal(bookingOrganizationPatchSchema.safeParse({}).success, false, "nothing to change");
  assert.equal(bookingOrganizationPatchSchema.safeParse({ notes: null }).success, true);
  assert.equal(bookingOrganizationPatchSchema.safeParse({ venueIds: [] }).success, false);
});

test("venue lists are unique and capped", () => {
  assert.deepEqual(bookingOrganizationVenuesSchema.parse({ venueIds: [] }).venueIds, []);
  assert.equal(bookingOrganizationVenuesSchema.safeParse({ venueIds: ["a", "a"] }).success, false);
  assert.equal(bookingOrganizationVenuesSchema.safeParse({ venueIds: Array.from({ length: BOOKING_ORGANIZATION_MAX_VENUES + 1 }, (_, i) => `v${i}`) }).success, false);
  assert.equal(bookingOrganizationVenuesSchema.safeParse({ venueIds: [""] }).success, false);
});

test("the summary counts played and upcoming shows, open bookings and do-not-contact rooms", () => {
  const now = new Date("2026-12-04T18:00:00Z");
  const summary = bookingOrganizationSummary([
    { doNotContact: false, gigs: [{ startsAt: "2026-11-01T02:00:00Z", status: "completed" }, { startsAt: new Date("2026-12-20T02:00:00Z"), status: "confirmed" }, { startsAt: "2026-10-01T02:00:00Z", status: "cancelled" }, { startsAt: null, status: "draft" }], bookings: [{ stage: "hold" }, { stage: "closed" }] },
    { doNotContact: true, gigs: [{ startsAt: "bad", status: "confirmed" }], bookings: [{ stage: "outreach" }] }
  ], now);
  assert.deepEqual(summary, { venueCount: 2, showsPlayed: 1, showsAhead: 1, openBookings: 2, doNotContact: 1 });
  assert.deepEqual(bookingOrganizationSummary([], now), { venueCount: 0, showsPlayed: 0, showsAhead: 0, openBookings: 0, doNotContact: 0 });
  assert.deepEqual(bookingCopyLintViolations(Object.values(BOOKING_ORGANIZATION_KIND_LABELS).join(" ")), []);
});
