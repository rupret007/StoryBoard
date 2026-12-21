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

test("losing canonical initialization serves the stored row, never a fictional binding", async () => {
  const row = { id: "a", artistId: "band", actionType: "test", payload: {}, status: "approved", revision: 1, contentHash: null };
  const winner = { ...row, contentHash: "w".repeat(64), approvedSnapshot: { actionType: "test", payload: {} } };
  await hash.bindApproval({ approvalRequest: { updateMany: async () => ({ count: 0 }), findFirst: async () => winner } }, row);
  assert.equal(row.contentHash, winner.contentHash);
  assert.deepEqual(row.approvedSnapshot, winner.approvedSnapshot);
  const orphan = { id: "b", artistId: "band", actionType: "test", payload: {}, status: "approved", revision: 1, contentHash: null };
  await hash.bindApproval({ approvalRequest: { updateMany: async () => ({ count: 0 }), findFirst: async () => null } }, orphan);
  assert.equal(orphan.contentHash, null);
  assert.equal(orphan.approvedSnapshot, undefined);
});

test("a same-size media replacement cannot change the verified upload", async t => {
  const { mkdtemp, writeFile, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { mediaDigest, verifiedMedia } = (await import("../dist/social/social-media.store.js")).default;
  const dir = await mkdtemp(join(tmpdir(), "approval-media-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "file");
  await writeFile(path, "first");
  const binding = { byteSize: 5, sha256: await mediaDigest(path) };
  const upload = await verifiedMedia(path, binding);
  t.after(upload.dispose);
  await writeFile(path, "other");
  assert.equal(await readFile(upload.file, "utf8"), "first");
  await assert.rejects(verifiedMedia(path, binding), /media changed/);
});
