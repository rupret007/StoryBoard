import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { venueRelationshipPatchSchema, venueTouchCreateSchema, venueOutcomeSummary } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

test("relationship patch needs a change and refuses unknown keys or tiers", () => {
  assert.equal(venueRelationshipPatchSchema.safeParse({}).success, false);
  assert.equal(venueRelationshipPatchSchema.safeParse({ tier: "hot" }).success, false);
  assert.equal(venueRelationshipPatchSchema.safeParse({ tier: "warm", notes: "x" }).success, false);
  assert.equal(venueRelationshipPatchSchema.safeParse({ tier: null }).success, true);
  assert.equal(venueRelationshipPatchSchema.safeParse({ primaryContactId: "   " }).success, false);
  assert.equal(venueRelationshipPatchSchema.safeParse({ primaryContactId: null }).success, true);
});

test("touches: notes carry no show details, outcomes need a show and a rebook answer", () => {
  const base = { kind: "note", occurredOn: "2026-11-01", summary: "  Example  " };
  assert.equal(venueTouchCreateSchema.parse(base).summary, "Example");
  assert.equal(venueTouchCreateSchema.safeParse({ ...base, summary: " " }).success, false);
  assert.equal(venueTouchCreateSchema.safeParse({ ...base, summary: "x".repeat(501) }).success, false);
  assert.equal(venueTouchCreateSchema.safeParse({ ...base, occurredOn: "2026-13-01" }).success, false);
  assert.equal(venueTouchCreateSchema.safeParse({ ...base, eventId: "e1" }).success, false);
  assert.equal(venueTouchCreateSchema.safeParse({ ...base, paidAsAgreed: true }).success, false);
  assert.equal(venueTouchCreateSchema.safeParse({ ...base, kind: "call", wouldRebook: "yes" }).success, false);
  const outcome = { kind: "show_outcome", occurredOn: "2026-11-01", summary: "Good", eventId: "e1", wouldRebook: "maybe" };
  assert.equal(venueTouchCreateSchema.safeParse(outcome).success, true);
  assert.equal(venueTouchCreateSchema.safeParse({ ...outcome, eventId: undefined }).success, false);
  assert.equal(venueTouchCreateSchema.safeParse({ ...outcome, wouldRebook: null }).success, false);
  assert.equal(venueTouchCreateSchema.safeParse({ ...outcome, wouldRebook: "sure" }).success, false);
});

test("outcome summary counts paid as agreed and takes the latest rebook answer", () => {
  assert.deepEqual(venueOutcomeSummary(0, []), { showsPlayed: 0, paidAsAgreed: 0, notPaidAsAgreed: 0, latestRebook: null });
  assert.deepEqual(venueOutcomeSummary(3, [
    { paidAsAgreed: true, wouldRebook: "yes", occurredOn: "2026-01-10" },
    { paidAsAgreed: false, wouldRebook: "no", occurredOn: "2026-06-10" },
    { paidAsAgreed: null, wouldRebook: "maybe", occurredOn: "2026-03-10" }
  ]), { showsPlayed: 3, paidAsAgreed: 1, notPaidAsAgreed: 1, latestRebook: "no" });
});
