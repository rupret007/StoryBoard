import test from "node:test";
import assert from "node:assert/strict";
import {
  describeYouTubeRelease, hasYouTubeManageScope, projectSocialReceiptOutcome, readYouTubeReceipt, sameYouTubeRelease,
  socialReceiptLabel, socialYouTubeCheckSchema, YOUTUBE_MANAGE_SCOPE, youtubeReceiptDetail, youtubeReceiptStatus, youtubeReleaseNeedsOwner
} from "../dist/index.js";

const future = { visibility: "schedule", local: "2040-12-23T17:00", timeZone: "America/Chicago" };
const receipt = { version: 1, videoId: "vid_private1", channelId: "channel", state: "scheduled", checkedAt: "2040-12-01T18:00:00.000Z",
  publishAt: "2040-12-23T23:00:00.000Z", processing: false, madeForKids: false, title: "Rehearsal", description: "", tags: [],
  metadataHash: "a".repeat(64), neverPublished: true, matched: false, restrictions: [], watchPage: "not_checked" };

test("a provider receipt belongs to one exact video and never turns a passed schedule public", () => {
  const target = { platform: "youtube", externalPostId: receipt.videoId, youtubeReceipt: receipt };
  assert.deepEqual(readYouTubeReceipt(target), receipt);
  for (const patch of [{ platform: "facebook" }, { externalPostId: "other" }, { externalPostId: null }, { youtubeReceipt: null },
    { youtubeReceipt: { ...receipt, state: "live" } }]) assert.equal(readYouTubeReceipt({ ...target, ...patch }), null);
  for (const flag of ["matched", "approvalMismatch"]) {
    const uncertain = { ...receipt, state: "public", [flag]: true };
    assert.equal(youtubeReceiptStatus(uncertain), "unknown");
    assert.match(youtubeReceiptDetail(uncertain), /Check YouTube Studio/);
  }
  const at = Date.parse(receipt.publishAt);
  assert.equal(youtubeReceiptStatus(receipt, at - 1), "youtube_scheduled");
  assert.equal(youtubeReceiptStatus(receipt, at), "youtube_release_due");
  const labels = ["private", "scheduled", "unlisted", "processing", "failed", "missing"].map((state) =>
    socialReceiptLabel({ status: youtubeReceiptStatus({ ...receipt, state }, at - 1), externalPostId: receipt.videoId }));
  assert.equal(labels.includes("Public post confirmed"), false);
  assert.equal(new Set(labels).size, labels.length, "every state reads differently");
  assert.match(youtubeReceiptDetail(receipt, "America/Chicago"), /Dec 23, 2040, 5:00 PM CST \(America\/Chicago\)/);
});

test("a YouTube send counts as public only with a public readback", () => {
  const log = { outcome: "sent", adapterMode: "real", platform: "youtube", externalPostId: "v" };
  assert.equal(projectSocialReceiptOutcome({ ...log, requestSummary: { deliveryState: "published", youtubeState: "public" } }), "sent");
  for (const requestSummary of [{ deliveryState: "published" }, { deliveryState: "published", youtubeState: "scheduled" }, null]) {
    assert.equal(projectSocialReceiptOutcome({ ...log, requestSummary }), "private_upload");
  }
});

test("owners review explicit words, and only an ordinary private upload skips that review", () => {
  assert.deepEqual(describeYouTubeRelease(null), { action: "Keep private", when: null, problem: null });
  assert.match(describeYouTubeRelease(future).when, /5:00 PM CST \(America\/Chicago\)/);
  assert.match(describeYouTubeRelease({ ...future, local: "" }).problem, /complete date, time and time zone/);
  assert.match(describeYouTubeRelease({ ...future, local: "2020-01-01T10:00" }).problem, /future/);
  assert.equal(youtubeReleaseNeedsOwner(undefined), false);
  assert.equal(youtubeReleaseNeedsOwner({ visibility: "private" }), false);
  for (const value of [{ visibility: "public" }, { visibility: "unlisted" }, future, { visibility: "private", sourceTargetId: "s" }, {}]) {
    assert.equal(youtubeReleaseNeedsOwner(value), true);
  }
});

test("release comparison ignores key order, treats unset as private and fails closed on damage", () => {
  assert.equal(sameYouTubeRelease({ timeZone: future.timeZone, local: future.local, visibility: "schedule" }, future), true);
  assert.equal(sameYouTubeRelease(null, { visibility: "private" }), true);
  assert.equal(sameYouTubeRelease(future, { ...future, timeZone: "America/New_York" }), false);
  assert.equal(sameYouTubeRelease({ broken: true }, { broken: true }), false);
});

test("the check names a saved target only, and upload-only permission is not enough", () => {
  assert.equal(socialYouTubeCheckSchema.safeParse({ targetId: "t" }).success, true);
  assert.equal(socialYouTubeCheckSchema.safeParse({ targetId: "t", videoId: "pasted" }).success, false);
  assert.equal(hasYouTubeManageScope([YOUTUBE_MANAGE_SCOPE]), true);
  assert.equal(hasYouTubeManageScope(["https://www.googleapis.com/auth/youtube.upload"]), false);
  assert.equal(hasYouTubeManageScope(undefined), false);
});
