import test from "node:test";
import assert from "node:assert/strict";
import { QUICK_EXCERPT_LIMIT, bookingCopyLintViolations, lintReplyVoice, quickApprovalView } from "../dist/index.js";

const reply = {
  id: "a1", title: "Draft reply to Example Hall", actionType: "outbound_email_batch", opportunityId: "o1",
  payload: { drafts: [{ message: { to: "booker@example.com", subject: "Re: Booking", body: "Hi Sam,\n\nSaturday works for us.\n\nJess" } }], bookingReplyId: "r1", voiceFlags: ["as_an_ai"] }
};

test("a reply draft shows its subject, a flat excerpt, its voice flags and an edit link to the inbox", () => {
  const view = quickApprovalView(reply);
  assert.deepEqual(view, {
    id: "a1", title: "Draft reply to Example Hall", kind: "Email drafts", count: 1, subject: "Re: Booking",
    excerpt: "Hi Sam, Saturday works for us. Jess", voiceFlags: ["as_an_ai"], editHref: "/booking-inbox", editLabel: "Edit in Booking inbox"
  });
  assert.equal(JSON.stringify(view).includes("booker@example.com"), false, "no recipient address on the card");
});

test("a pitch batch counts its drafts and points at the campaign; long bodies are trimmed", () => {
  const body = "word ".repeat(200);
  const view = quickApprovalView({ id: "a2", title: "Pitch 3 venues", actionType: "outbound_email_batch", campaignId: "c1",
    payload: { drafts: [{ message: { subject: "Booking", body } }, { message: { subject: "Booking", body } }, { message: { subject: "Booking", body } }] } });
  assert.equal(view.count, 3);
  assert.equal(view.editHref, "/booking-campaigns");
  assert.equal(view.excerpt.length, QUICK_EXCERPT_LIMIT);
  assert.ok(view.excerpt.endsWith("…"));
});

test("holds and unknown shapes never throw and fall back to Approvals", () => {
  assert.deepEqual(
    (({ kind, count, editHref }) => ({ kind, count, editHref }))(quickApprovalView({ id: "a3", title: "Hold 2 dates", actionType: "calendar_hold_batch", eventId: "e 1", payload: { items: [{}, {}] } })),
    { kind: "Calendar holds", count: 2, editHref: "/operations/events/e%201" }
  );
  for (const payload of [null, "x", [], { drafts: "no" }, { drafts: [null] }, { voiceFlags: [1, "ok"] }]) {
    const view = quickApprovalView({ id: "a4", title: "Something", actionType: "new_kind", payload });
    assert.equal(view.kind, "Approval");
    assert.equal(view.editHref, "/approvals");
    assert.equal(view.count, 1);
    assert.ok(Array.isArray(view.voiceFlags) && view.voiceFlags.every((flag) => typeof flag === "string"));
  }
});

test("stored voice flags are lint objects; their messages are shown, bad entries dropped", () => {
  const flags = lintReplyVoice("Hi Sam,\n\nI hope this email finds you well — Saturday works.\n\nJess");
  assert.ok(flags.length >= 1 && flags.every((flag) => typeof flag === "object" && typeof flag.code === "string"), "the real stored shape");
  const view = quickApprovalView({ id: "a5", title: "Answer", actionType: "outbound_email_batch", payload: { drafts: [{ message: { subject: "Re", body: "x" } }], voiceFlags: flags } });
  assert.deepEqual(view.voiceFlags, flags.map((flag) => flag.message));
  const mixed = quickApprovalView({ id: "a6", title: "Answer", actionType: "outbound_email_batch",
    payload: { voiceFlags: ["dash", { code: "as_an_ai" }, { code: "x", message: "Say it plainly." }, { code: 3 }, { message: "" }, null, 7, ""] } });
  assert.deepEqual(mixed.voiceFlags, ["dash", "as_an_ai", "Say it plainly."]);
});

test("labels stay neutral", () => {
  for (const actionType of ["outbound_email_batch", "gmail_draft", "calendar_hold_batch", "booking_reply_confirm", "booking_agent_reply_review", "release_checklist_draft"]) {
    const view = quickApprovalView({ id: "x", title: "t", actionType, payload: {} });
    assert.deepEqual(bookingCopyLintViolations(`${view.kind} ${view.editLabel}`), []);
  }
});
