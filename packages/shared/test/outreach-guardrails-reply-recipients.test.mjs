import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, codes, intent } from "./fixtures/outreach/evaluate.mjs";

test("only the sender belongs on a reply", () => {
  const reply = { from: "buyer@example.test", threadId: "t" };
  const draft = { intent: null, threadId: "t", body: "Thanks!" };
  for (const field of ["to", "cc", "bcc", "replyTo"])
    assert.ok(codes({ ...draft, [field]: ["other@example.test"] }, { reply }).includes("recipient_expansion"));
  assert.deepEqual(codes(draft, { reply }), []);
  assert.deepEqual(codes(draft, { reply: { ...reply, replyTo: "other@example.test" } }), ["reply_to_mismatch"]);
  assert.deepEqual(codes({ ...draft, body: "Forwarded message" }, { reply }), ["confidential_quoted_history"]);
  assert.deepEqual(codes(draft, { reply: { ...reply, cc: ["other@example.test"] } }), ["cc_present_in_original"]);
});
