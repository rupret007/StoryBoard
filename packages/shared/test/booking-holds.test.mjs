import test from "node:test";
import assert from "node:assert/strict";
import {
  HOLD_CONFLICT_PREFIX, HOLD_MAX_DAYS, bandToday, blockingHoldConflicts, bookingCopyLintViolations,
  holdConflictMessage, holdExpiryProblem, holdNextStep, holdPlaceSchema, holdState, holdTaskKey
} from "../dist/index.js";

test("a hold names its show date and a last day on or before it", () => {
  assert.equal(holdPlaceSchema.safeParse({ date: "2027-03-13", expiresOn: "2027-02-01" }).success, true);
  assert.equal(holdPlaceSchema.safeParse({ date: "2027-03-13", expiresOn: "2027-03-13" }).success, true);
  assert.equal(holdPlaceSchema.safeParse({ date: "2027-03-13", expiresOn: "2027-03-14" }).success, false);
  assert.equal(holdPlaceSchema.safeParse({ date: "2027-03-13" }).success, false, "a hold always has a last day");
  assert.equal(holdPlaceSchema.safeParse({ date: "March 13", expiresOn: "2027-02-01" }).success, false);
  assert.equal(holdPlaceSchema.safeParse({ date: "2027-03-13", expiresOn: "2027-02-01", calendar: true }).success, false);
  assert.equal(holdPlaceSchema.safeParse({ date: "2027-03-13", expiresOn: "2027-02-01", acknowledgeConflicts: true }).success, true);
});

test("today is the band's calendar day, not UTC's", () => {
  const lateEvening = new Date("2026-12-04T03:30:00.000Z");
  assert.equal(bandToday(lateEvening, "America/Chicago"), "2026-12-03");
  assert.equal(bandToday(lateEvening, "UTC"), "2026-12-04");
  assert.equal(bandToday(lateEvening, "Not/AZone"), "2026-12-04", "a bad zone falls back to UTC instead of failing");
});

test("a hold's last day is today or later and at most 60 days out", () => {
  assert.equal(HOLD_MAX_DAYS, 60);
  assert.equal(holdExpiryProblem("2026-12-03", "2026-12-03"), null);
  assert.equal(holdExpiryProblem("2027-02-01", "2026-12-03"), null);
  assert.match(holdExpiryProblem("2026-12-02", "2026-12-03"), /today or later/);
  assert.match(holdExpiryProblem("2027-02-02", "2026-12-03"), /at most 60 days/);
});

test("hold state and next step are worked out on read", () => {
  assert.equal(holdState("2026-12-20", "2026-12-03"), "active");
  assert.equal(holdState("2026-12-06", "2026-12-03"), "expiring");
  assert.equal(holdState("2026-12-03", "2026-12-03"), "expiring");
  assert.equal(holdState("2026-12-02", "2026-12-03"), "expired");
  assert.equal(holdState(null, "2026-12-03"), "no_expiry");
  assert.match(holdNextStep("expired", "2026-12-02", "2026-12-03"), /run out/);
  assert.match(holdNextStep("expiring", "2026-12-03", "2026-12-03"), /ends today\. Review and confirm show/);
  assert.match(holdNextStep("expiring", "2026-12-04", "2026-12-03"), /ends in 1 day\./);
  assert.match(holdNextStep("expiring", "2026-12-05", "2026-12-03"), /ends in 2 days\. Review and confirm show/);
  assert.match(holdNextStep("no_expiry", null, "2026-12-03"), /no last day/);
  assert.match(holdNextStep("active", "2026-12-20", "2026-12-03"), /Review and confirm show/);
  assert.match(holdNextStep("expired", "2026-12-02", "2026-12-03"), /Review and confirm show/);
});

test("shows, other holds and time off block; other offers only show", () => {
  const conflicts = [
    { kind: "show", label: "Another show" }, { kind: "offer", label: "Example offer (offer)" },
    { kind: "hold", label: "Example hold (hold)" }, { kind: "time_off", label: "Example Drummer away" }
  ];
  assert.deepEqual(blockingHoldConflicts(conflicts).map((item) => item.kind), ["show", "hold", "time_off"]);
  const message = holdConflictMessage(blockingHoldConflicts(conflicts));
  assert.ok(message.startsWith(HOLD_CONFLICT_PREFIX));
  assert.match(message, /Another show; Example hold \(hold\); Example Drummer away\./);
  assert.equal(holdTaskKey("o1", "2027-02-01"), "booking-hold:o1:2027-02-01");
  for (const text of [message, holdNextStep("expired", "x", "x"), holdNextStep("active", "2026-12-20", "2026-12-03")]) {
    assert.deepEqual(bookingCopyLintViolations(text), []);
  }
});
