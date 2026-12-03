import assert from "node:assert/strict";
import test from "node:test";
import { bookingConflictSummary } from "../src/lib/booking-conflicts.ts";

test("booking conflict summary preserves the calendar date and label order", () => {
  const conflicts = [
    { kind: "show", label: "Example Hall show", href: "/operations/events/example" },
    { kind: "time_off", label: "Example Player away", href: "/calendar" }
  ];
  assert.deepEqual(bookingConflictSummary({ date: "2026-12-11", conflicts }), {
    heading: "Conflicts on Fri, Dec 11:",
    items: "Example Hall show · Example Player away"
  });
  assert.equal(bookingConflictSummary({ date: "2026-12-11", conflicts: [] }), null);
  assert.equal(bookingConflictSummary({ date: null, conflicts: [] }), null);
});
