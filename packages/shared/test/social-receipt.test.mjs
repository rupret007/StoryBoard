import test from "node:test";
import assert from "node:assert/strict";
import { canApproveSocialPost, projectSocialReceiptOutcome, socialReceiptIsConfirmedPublic, socialReceiptLabel, socialTargetReceiptStatus, SOCIAL_APPROVAL_UNCERTAIN } from "../dist/index.js";

test("only a confirmed published receipt with an ID is called public", () => {
  assert.equal(socialReceiptLabel({ status: "posted", externalPostId: "real-id" }), "Public post confirmed");
  assert.equal(socialReceiptLabel({ status: "posted", externalPostId: null }), "Publication unconfirmed");
  for (const status of ["simulated", "private_upload", "processing", "draft_only", "sending", "unknown", "failed"]) {
    assert.notEqual(socialReceiptLabel({ status, externalPostId: "not-public-proof" }), "Public post confirmed");
  }
  assert.match(socialReceiptLabel({ status: "simulated", externalPostId: "mock-id" }), /nothing sent/);
  assert.match(socialReceiptLabel({ status: "private_upload", externalPostId: "video-id" }), /not public/);
  assert.match(SOCIAL_APPROVAL_UNCERTAIN, /send may have started/);
});

test("simulated, private, and processing receipts are not a confirmed public post", () => {
  const published = { outcome: "sent", adapterMode: "real", platform: "instagram", externalPostId: "ig-1", requestSummary: { deliveryState: "published" } };
  assert.equal(projectSocialReceiptOutcome(published), "sent");
  assert.equal(socialReceiptIsConfirmedPublic({ status: "posted", externalPostId: "ig-1" }, "sent"), true);
  assert.equal(socialReceiptIsConfirmedPublic({ status: "posted", externalPostId: null }, "sent"), false);
  for (const [log, expected] of [
    [{ outcome: "simulated", adapterMode: "mock", platform: "facebook", externalPostId: "mock-1", requestSummary: {} }, "simulated"],
    [{ outcome: "sent", adapterMode: "real", platform: "youtube", externalPostId: "yt-1", requestSummary: { deliveryState: "published" } }, "private_upload"],
    [{ outcome: "sent", adapterMode: "real", platform: "tiktok", externalPostId: "tt-1", requestSummary: { deliveryState: "published" } }, "processing"],
    [{ outcome: "sent", adapterMode: "real", platform: "instagram", externalPostId: "ig-2", requestSummary: {} }, "unknown"]
  ]) {
    const outcome = projectSocialReceiptOutcome(log);
    assert.equal(outcome, expected);
    const status = socialTargetReceiptStatus({ status: "posted", externalPostId: log.externalPostId }, outcome);
    assert.notEqual(status, "posted");
    assert.equal(socialReceiptIsConfirmedPublic({ status: "posted", externalPostId: log.externalPostId }, outcome), false);
  }
});

test("only an owner reviewing an unsent pending approval can approve", () => {
  const pending = { isOwner: true, approvalStatus: "pending", postStatus: "pending_approval", hasEnabledTarget: true };
  assert.equal(canApproveSocialPost(pending), true);
  assert.equal(canApproveSocialPost({ ...pending, isOwner: false }), false);
  assert.equal(canApproveSocialPost({ ...pending, hasEnabledTarget: false }), false);
  for (const approvalStatus of [undefined, null, "approved", "executed", "failed", "rejected"]) {
    assert.equal(canApproveSocialPost({ ...pending, approvalStatus }), false);
  }
  for (const postStatus of ["posting", "posted", "unknown", "simulated", "processing", "failed"]) {
    assert.equal(canApproveSocialPost({ ...pending, postStatus }), false);
  }
});

test("unattempted and unfamiliar receipts do not ask for an already-consumed approval", () => {
  for (const status of ["approved", "not_attempted", "unrecognized"]) {
    const label = socialReceiptLabel({ status, externalPostId: null });
    assert.notEqual(label, "Awaiting owner approval");
    assert.notEqual(label, "Public post confirmed");
  }
  assert.equal(socialReceiptLabel({ status: "approved", externalPostId: null }),
    "Owner approved — no send attempt recorded");
  assert.equal(socialReceiptLabel({ status: "not_attempted", externalPostId: null }),
    "No send attempt recorded — review approval status");
  assert.equal(socialReceiptLabel({ status: "unrecognized", externalPostId: null }),
    "Status unconfirmed — refresh to review");
  for (const status of ["draft", "pending"]) {
    assert.equal(socialReceiptLabel({ status, externalPostId: null }), "Awaiting owner approval");
  }
});

test("closed approval receipts do not misidentify expiry as rejection or promise no external effect", () => {
  assert.equal(socialReceiptLabel({ status: "cancelled", externalPostId: null }),
    "Approval closed — no send attempt recorded");
});
