import test from "node:test";
import assert from "node:assert/strict";
import tracking from "../dist/booking/gmail-reply-tracking.js";

const saved = (gmailReplyTracking) => ({ executionResult: { gmailReplyTracking } });

test("only the original band connection can track a saved pitch", () => {
  const band = { kind: "band", mailboxId: "v1" };
  assert.equal(tracking.canTrackGmailReply(saved(band), band), true);
  assert.equal(tracking.canTrackGmailReply(saved(band), { kind: "band", mailboxId: "v2" }), false);
  assert.equal(tracking.canTrackGmailReply(saved(band), { kind: "manual" }), false);
  assert.equal(tracking.canTrackGmailReply(saved({ kind: "manual" }), band), false);
  assert.equal(tracking.canTrackGmailReply(saved({ kind: "invalid" }), band), false);
  assert.equal(tracking.canTrackGmailReply({}, band), true);
  assert.equal(tracking.canFollowUpWithGmail({}, band), false);
  assert.equal(tracking.canFollowUpWithGmail({}, band, "other-mailbox"), false);
  assert.equal(tracking.canFollowUpWithGmail({}, band, "v1"), true);
  assert.equal(tracking.canFollowUpWithGmail({}, { kind: "unverified_band" }, "v1"), false);
  assert.equal(tracking.canTrackGmailReply({}, { kind: "manual" }), false);
  assert.equal(tracking.canFollowUpWithGmail(saved(band), band), true);
  assert.equal(tracking.canFollowUpWithGmail(saved(band), { kind: "manual" }), false);
  assert.equal(tracking.canFollowUpWithGmail(saved({ kind: "manual" }), band), false);
  assert.equal(tracking.canFollowUpWithGmail(saved({ kind: "untracked" }), { kind: "untracked" }), false);
});
