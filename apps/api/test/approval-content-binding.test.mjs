import assert from "node:assert/strict";
import test from "node:test";
import { approvalContentCanonical } from "@storyboard/shared";
import hash from "../dist/approvals/approval-content-hash.js";

test("canonical content ignores display age and key order but binds every destination and media version", () => {
  const envelope = { approvalId: "a", actionType: "outbound_email_batch", providerAccountId: "mail",
    recipients: { to: ["a@example.test"], cc: [], bcc: [], replyTo: null },
    threadId: null, subject: "Date", body: "Friday?", linkUrls: [],
    attachments: [{ id: "photo", version: 1, sha256: "a".repeat(64), byteSize: 900, mediaType: "image/jpeg" }] };
  const canonical = approvalContentCanonical(envelope);
  assert.equal(approvalContentCanonical({ threadAgeDays: 10, ...Object.fromEntries(Object.entries(envelope).reverse()) }), canonical);
  for (const change of [
    { body: "Saturday?" }, { providerAccountId: "other" }, { recipients: { ...envelope.recipients, bcc: ["b@example.test"] } },
    ...[{ version: 2 }, { sha256: "b".repeat(64) }].map(patch => ({ attachments: [{ ...envelope.attachments[0], ...patch }] }))
  ]) assert.notEqual(approvalContentCanonical({ ...envelope, ...change }), canonical);
  const digest = message => hash.approvalContentHash({ id: "a", actionType: envelope.actionType, payload: { drafts: [{ message }] } });
  assert.equal(digest({ body: "Hi", to: "a", threadAgeDays: 1 }), digest({ to: "a", body: "Hi", threadAgeDays: 9 }));
  assert.notEqual(digest({ body: "Hi", to: "a" }), digest({ body: "Hi", to: "b" }));
});
