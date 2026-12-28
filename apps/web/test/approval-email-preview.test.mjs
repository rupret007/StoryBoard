import assert from "node:assert/strict";
import test from "node:test";
import { approvalAge, approvalEmailPreviews, bookingCopyLintViolations } from "@storyboard/shared";
import { loadWebModule } from "./component-harness.mjs";

const { ApprovalEmailPreview, ApprovalAgeNote } = loadWebModule("../src/app/(app)/approvals/approval-email-preview.tsx", {
  imports: { "@storyboard/shared": { approvalAge, approvalEmailPreviews }, "react/jsx-runtime": undefined }
});

// Expand function components so the rendered text can be read without a DOM.
function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== "object") return node;
  // GuardrailBadge loads its saved report with hooks; these pure expansions skip it.
  if (typeof node.type === "function" && node.type.name !== "GuardrailBadge") return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
}
function words(node) {
  if (Array.isArray(node)) return node.map(words).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object") return "";
  return words(node.props?.children);
}

const pitch = { drafts: [{ message: { to: "booker@example.com", subject: "Booking: January", body: "Hello,\n\nWe'd love to play.\n\nThanks" } }] };

test("a pitch approval reads as a message with who it goes to", () => {
  const all = words(expand(ApprovalEmailPreview({ payload: pitch, id: "a1" })));
  assert.match(all, /The message/);
  assert.match(all, /booker@example\.com/);
  assert.match(all, /Booking: January/);
  assert.match(all, /We'd love to play\./);
  assert.doesNotMatch(all, /other \d+ message/);
});

test("a batch shows the first message and tucks the rest away", () => {
  const payload = { drafts: [0, 1, 2].map((n) => ({ message: { to: `v${n}@example.com`, subject: `S${n}`, body: `Body ${n}` } })) };
  const all = words(expand(ApprovalEmailPreview({ payload, id: "a2" })));
  assert.match(all, /Message 1 of 3/);
  assert.match(all, /Show the other 2 messages/);
  assert.match(all, /Message 3 of 3/);
});

test("approvals with no email show nothing extra", () => {
  assert.equal(ApprovalEmailPreview({ payload: { holds: [{}] }, id: "a3" }), null);
  assert.equal(ApprovalEmailPreview({ payload: null, id: "a4" }), null);
});

test("a message with missing parts says so instead of hiding it", () => {
  const all = words(expand(ApprovalEmailPreview({ payload: { drafts: [{ message: { body: "Only a body" } }] }, id: "a5" })));
  assert.match(all, /No address on this message/);
  assert.match(all, /No subject/);
});

test("a fresh decision shows its age; an old one asks for a second look", () => {
  const now = "2026-12-05T18:00:00.000Z";
  const fresh = words(expand(ApprovalAgeNote({ createdAt: "2026-12-05T17:00:00.000Z", observedAt: now })));
  assert.equal(fresh, "Prepared 1 hour ago.");
  const old = words(expand(ApprovalAgeNote({ createdAt: "2026-12-01T18:00:00.000Z", observedAt: now })));
  assert.match(old, /Prepared 4 days ago\./);
  assert.match(old, /Check the message before you approve/);
  assert.equal(ApprovalAgeNote({ createdAt: "bad", observedAt: now }), null);
});

test("a stale calendar hold asks for the right check before and after approval", () => {
  const hold = { createdAt: "2026-12-01T18:00:00.000Z", observedAt: "2026-12-05T18:00:00.000Z", email: false };
  assert.match(words(expand(ApprovalAgeNote(hold))), /Check the details before you approve\./);
  assert.match(words(expand(ApprovalAgeNote({ ...hold, approved: true }))), /Check the details before you carry it out\./);
});

test("the new screen copy passes the booking copy lint", () => {
  for (const text of ["The message", "Show the other 2 messages", "No address on this message", "Prepared 4 days ago. Dates, rules or venue details may have changed. Check the message before you approve."]) {
    assert.deepEqual(bookingCopyLintViolations(text), []);
  }
});
