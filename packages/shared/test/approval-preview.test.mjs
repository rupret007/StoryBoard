import test from "node:test";
import assert from "node:assert/strict";
import { APPROVAL_STALE_DAYS, approvalAge, approvalEmailPreviews, quickApprovalView } from "../dist/index.js";

test("a pitch approval shows who it goes to, the subject and the whole body", () => {
  const payload = { drafts: [{ venueId: "v1", message: { to: "booker@example.com", subject: "Booking: January", body: "Hello,\n\nWe'd love to play.\n\nThanks" } }] };
  assert.deepEqual(approvalEmailPreviews(payload), [{ to: "booker@example.com", subject: "Booking: January", body: "Hello,\n\nWe'd love to play.\n\nThanks" }]);
});

test("several drafts keep their order and blank fields become null", () => {
  const payload = { drafts: [{ message: { to: " a@example.com ", subject: "", body: "One" } }, { to: "b@example.com", body: "Two" }, { message: {} }, null, "x"] };
  assert.deepEqual(approvalEmailPreviews(payload), [
    { to: "a@example.com", subject: null, body: "One" },
    { to: "b@example.com", subject: null, body: "Two" }
  ]);
});

test("unknown shapes give no preview and never throw", () => {
  for (const payload of [null, undefined, "x", 4, [], {}, { drafts: "no" }, { drafts: [] }, { holds: [{}] }]) {
    assert.deepEqual(approvalEmailPreviews(payload), []);
  }
});

test("age reads in plain words and only goes stale after a few days", () => {
  const now = "2026-12-05T18:00:00.000Z";
  const at = (ms) => new Date(Date.parse(now) - ms).toISOString();
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  assert.deepEqual(approvalAge(at(30_000), now), { days: 0, label: "Prepared just now", stale: false });
  assert.equal(approvalAge(at(5 * minute), now).label, "Prepared 5 minutes ago");
  assert.equal(approvalAge(at(hour), now).label, "Prepared 1 hour ago");
  assert.equal(approvalAge(at(23 * hour), now).label, "Prepared 23 hours ago");
  assert.deepEqual(approvalAge(at(day), now), { days: 1, label: "Prepared 1 day ago", stale: false });
  assert.equal(approvalAge(at((APPROVAL_STALE_DAYS - 1) * day + 23 * hour), now).stale, false);
  assert.deepEqual(approvalAge(at(APPROVAL_STALE_DAYS * day), now), { days: 3, label: "Prepared 3 days ago", stale: true });
  assert.equal(approvalAge(at(-5 * minute), now).label, "Prepared just now", "a clock skew never shows a negative age");
  assert.equal(approvalAge("nope", now), null);
  assert.equal(approvalAge(now, "nope"), null);
});

test("a pitch that sends on execution is labelled as email to send on the phone queue", () => {
  const view = quickApprovalView({ id: "a", title: "Pitch", actionType: "outbound_email_send_batch", payload: { drafts: [{ message: { subject: "S", body: "B" } }] } });
  assert.equal(view.kind, "Email to send");
});
