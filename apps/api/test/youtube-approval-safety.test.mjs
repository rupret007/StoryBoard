import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { SocialExecutionService } = require("../dist/social/social-execution.service.js");
const { SocialService } = require("../dist/social/social.service.js");
const { socialReviewFingerprint, validateYouTubeBatch } = require("../dist/social/social-review.js");

const owner = { operatorId: "owner", label: "Owner" };
const schedule = { visibility: "schedule", local: "2040-12-23T17:00", timeZone: "America/Chicago" };
const account = { id: "account", artistId: "band", platform: "youtube", externalAccountId: "channel",
  accountLabel: "Test channel", status: "active", adapterMode: "real", voiceKey: "unknown" };
const channelTarget = { id: "yt", postId: "post", accountId: "account", account, platform: "youtube", enabled: true,
  title: "New song", caption: "Rehearsal", tags: [], includeFacebookEvent: false, facebookEventName: null,
  youtubeRelease: null, externalPostId: null, status: "pending", updatedAt: new Date(1234) };

function fixture() {
  const target = structuredClone(channelTarget);
  const approved = { targetId: target.id, platform: "youtube", enabled: true, caption: target.caption,
    title: target.title, tags: [], accountExternalId: "channel", accountLabel: account.accountLabel,
    accountVoiceKey: "unknown", accountAdapterMode: "real" };
  const payload = { adapterMode: "real", voiceKey: "unknown", postId: "post", targets: [approved] };
  const approval = { id: "approval", artistId: "band", sourceKey: "social_post:post", actionType: "social_post_batch",
    status: "approved", approvedAt: new Date(), executionAttemptedAt: new Date(), revision: 1, payload,
    approvedSnapshot: { payload } };
  const post = { id: "post", artistId: "band", approvalRequestId: approval.id, approval, voiceKey: "unknown",
    mediaAsset: null, targets: [target], sendLogs: [], status: "approved" };
  const audit = { metadata: { ownerApproved: true } };
  const client = {
    $queryRaw: async () => [{ id: "yt" }],
    integrationConnection: { findUnique: async () => ({ status: "active", scopes: ["https://www.googleapis.com/auth/youtube.force-ssl"] }) },
    artistMembership: { findUnique: async () => ({ role: "owner" }) },
    artist: { findUniqueOrThrow: async () => ({ id: "band", slug: "example", name: "Example", socialAdapterMode: "real" }) },
    auditEvent: { findFirst: async () => audit },
    socialPost: { findFirst: async () => structuredClone(post),
      updateMany: async () => assert.fail("a blocked request must not claim the batch") }
  };
  client.$transaction = async (run) => run(client);
  const execution = new SocialExecutionService({ client }, {}, { get: (key) => key === "SOCIAL_ADAPTER" ? "real" : undefined }, {});
  const service = new SocialService({ client }, {}, {}, execution, {}, { decide: () => assert.fail("Auto must wait") });
  const execute = () => execution.executeApproved("band", approval.id, owner, approval);
  const pending = () => {
    post.status = "pending_approval";
    approval.status = "pending";
    approval.executionAttemptedAt = null;
  };
  const review = () => ({ postId: post.id, reviewFingerprint: execution.presentPost(post, "real").reviewFingerprint });
  return { client, target, post, approval, approved, audit, execution, service, execute, pending, review };
}

test("Auto holds a new YouTube draft before the first release choice and before sibling sends", async () => {
  const h = fixture();
  h.pending();
  h.post.targets.push({ ...h.target, id: "facebook", platform: "facebook" });
  const result = await h.service.publishIfAutoAllowed("band", "post");
  assert.equal(result.executed, false);
  assert.equal(result.reason, "youtube_release_review");
  assert.equal(h.approval.status, "pending");

  const claimed = fixture();
  claimed.audit.metadata.automated = true;
  await assert.rejects(claimed.execute(), /explicit owner review/);
});

test("scheduled YouTube and immediate social destinations cannot share approval or execution", async () => {
  const h = fixture();
  h.pending();
  h.post.targets.push({ ...h.target, id: "facebook", platform: "facebook" });
  await assert.rejects(h.service.approveAndPost("band", {
    ...h.review(), targets: [{ id: "yt", caption: "Rehearsal", enabled: true, youtubeRelease: schedule }]
  }, owner), /separately/);
  assert.equal(h.approval.status, "pending");
  const claimed = fixture();
  claimed.approved.youtubeRelease = schedule;
  claimed.approval.payload.targets.push({ ...claimed.approved, targetId: "fb", platform: "facebook", youtubeRelease: undefined });
  await assert.rejects(claimed.execute(), /separately/);
  assert.doesNotThrow(() => validateYouTubeBatch([{ ...channelTarget, youtubeRelease: schedule },
    { ...channelTarget, platform: "facebook", enabled: false }]));
});

test("metadata limits are enforced in bytes, with quoted tags, before even a legacy private approval", async () => {
  for (const [patch, reason] of [
    [{ caption: "é".repeat(2501) }, /5,000/],
    [{ caption: "Intro <verse>" }, /description/],
    [{ title: "New > old" }, /title/],
    [{ tags: Array(12).fill("a ".repeat(19) + "b") }, /tags/]
  ]) {
    const h = fixture();
    h.pending();
    Object.assign(h.target, patch);
    await assert.rejects(h.service.approveAndPost("band", h.review(), owner), reason);
    assert.equal(h.approval.status, "pending");
  }
  assert.doesNotThrow(() => validateYouTubeBatch([{ ...channelTarget, caption: "é".repeat(2500) }]));
  assert.doesNotThrow(() => validateYouTubeBatch([{ ...channelTarget, caption: "é".repeat(2501),
    youtubeRelease: { visibility: "public", sourceTargetId: "prior" } }]));
});

test("a pending review binds account mode and a legacy approval never authorizes live execution", async () => {
  const h = fixture();
  h.pending();
  h.target.account.adapterMode = "mock";
  h.approval.payload.reviewFingerprint = "a".repeat(64);
  const original = h.review();
  assert.equal(original.reviewFingerprint, socialReviewFingerprint(h.post, "real"));
  assert.notEqual(original.reviewFingerprint, h.approval.payload.reviewFingerprint);
  const rebound = await h.service.payloadFromPost(h.post, "unknown", "real");
  assert.equal(rebound.targets[0].accountAdapterMode, "mock");
  h.target.account.adapterMode = "real";
  assert.notEqual(original.reviewFingerprint, h.review().reviewFingerprint);
  await assert.rejects(h.service.approveAndPost("band", original, owner), /mode changed/);
  const approved = fixture();
  delete approved.approved.accountAdapterMode;
  await assert.rejects(approved.execute(), /fresh review/);
  approved.approved.accountAdapterMode = "mock";
  await assert.rejects(approved.execute(), /fresh review/);
  approved.approved.accountAdapterMode = "real";
  approved.target.account.adapterMode = "mock";
  await assert.rejects(approved.execute(), /fresh review/);
});

test("an omitted release choice cannot inherit a public release from a saved draft", async () => {
  const h = fixture();
  h.pending();
  h.target.youtubeRelease = { visibility: "public" };
  await assert.rejects(h.service.approveAndPost("band", h.review(), owner), /release choice/);
  assert.equal(h.approval.status, "pending");
});

function checkFixture() {
  const h = fixture();
  const log = { artistId: "band", targetId: "yt", postId: "post", approvalRequestId: "approval", platform: "youtube",
    adapterMode: "real", accountExternalId: "channel", externalPostId: "original", attemptedAt: new Date(), durationMs: 5 };
  h.post.sendLogs.push(log);
  h.post.status = "private_upload";
  h.target.status = "private_upload";
  h.target.externalPostId = "original";
  const receipt = { version: 1, videoId: "original", channelId: "channel", state: "private",
    checkedAt: new Date().toISOString(), processing: false, madeForKids: false, title: "New song", description: "Rehearsal",
    tags: [], metadataHash: "c".repeat(64), neverPublished: true, matched: false, restrictions: [], watchPage: "not_checked" };
  const provider = { mode: "real", calls: 0, inspectYouTube: async () => { provider.calls++; return { ok: true, receipt }; } };
  h.execution.adapters = () => ({ youtube: provider });
  h.execution.secretsFor = async () => ({});
  h.client.socialPostTarget = { findFirst: async () => null, updateMany: async ({ where, data }) => {
    if (where.updatedAt?.getTime() !== h.target.updatedAt.getTime()) return { count: 0 };
    Object.assign(h.target, data);
    return { count: 1 };
  } };
  h.client.socialPost.update = async ({ data }) => Object.assign(h.post, data);
  const audits = [];
  h.client.auditEvent.create = async ({ data }) => audits.push(data);
  const check = () => h.execution.checkYouTube("band", "post", { targetId: "yt" }, owner);
  return { ...h, log, provider, receipt, audits, check };
}

test("a cross-linked post, changed approval, lost video ID or inactive channel cannot be checked", async () => {
  for (const change of [
    (h) => { h.log.postId = "other"; },
    (h) => { h.log.approvalRequestId = "other"; },
    (h) => { h.target.externalPostId = "comparison"; },
    (h) => { h.target.account.status = "disconnected"; },
    (h) => { h.target.account.artistId = "another-band"; },
    (h) => { h.target.status = "unknown"; h.log.externalPostId = h.target.externalPostId = null; }
  ]) {
    const h = checkFixture();
    change(h);
    await assert.rejects(h.check());
    assert.equal(h.provider.calls, 0);
    assert.equal(h.audits.length, 0);
  }
});

test("another video's receipt or a possible title match cannot replace a known ID", async () => {
  for (const change of [{ videoId: "comparison" }, { channelId: "other" }, { matched: true }]) {
    const h = checkFixture();
    Object.assign(h.receipt, change);
    await assert.rejects(h.check(), /not confirmed/);
    assert.equal(h.target.externalPostId, "original");
    assert.equal(h.audits.length, 0);
  }
});

test("an overlapping late read cannot replace a fresher receipt that shares a database status", async () => {
  const h = checkFixture();
  const newer = { ...h.receipt, state: "scheduled", publishAt: "2040-12-23T23:00:00.000Z" };
  h.provider.inspectYouTube = async () => {
    h.target.youtubeReceipt = newer;
    h.target.updatedAt = new Date(h.target.updatedAt.getTime() + 1);
    return { ok: true, receipt: h.receipt };
  };
  await assert.rejects(h.check(), /result changed/);
  assert.equal(h.target.youtubeReceipt.state, "scheduled");
  assert.equal(h.audits.length, 0);
});

test("a public video before its approved time or a stale private read cannot show success or enable reuse", async () => {
  for (const state of ["public", "private"]) {
    const h = checkFixture();
    h.approved.youtubeRelease = h.target.youtubeRelease = schedule;
    h.approved.youtubePublishAt = "2040-12-23T23:00:00.000Z";
    h.target.status = "unknown";
    h.receipt.state = state;
    const post = await h.check();
    assert.equal(h.target.status, "unknown");
    assert.equal(h.target.youtubeReceipt.approvalMismatch, true);
    assert.equal(post.targets[0].status, "unknown");
    assert.equal(post.targets[0].externalPostUrl, null);
    assert.equal(post.targets[0].externalPostId, null);
    assert.equal(h.audits[0].metadata.matchesApproval, false);
  }
});

test("a source log from another post or approval cannot authorize reuse even in one tenant", async () => {
  for (const change of [{ postId: "other" }, { approvalRequestId: "other" }]) {
    const h = checkFixture();
    h.receipt.publishedAt = "2025-12-22T05:20:00.000Z";
    const row = { ...h.target, post: { id: "post", artistId: "band", approvalRequestId: "approval" },
      sendLogs: [{ ...h.log, ...change, outcome: "private_upload" }], youtubeReceipt: h.receipt };
    h.client.socialPostTarget.findFirst = async ({ where }) => {
      assert.equal(where.post.artistId, "band");
      return where.id === row.id ? row : null;
    };
    assert.equal(await h.execution.youtubeSource(h.client, "band", row.id), null);
  }
});

test("duplicate YouTube destinations and incomplete reuse details cannot fall back to another upload", () => {
  assert.throws(() => validateYouTubeBatch([channelTarget, { ...channelTarget, id: "yt2" }]), /one YouTube/);
  for (const orphan of [{ youtubeMetadataHash: "a".repeat(64) }, { youtubeSourceVideoId: "old" }]) {
    assert.throws(() => validateYouTubeBatch([{ ...channelTarget, ...orphan }]), /existing YouTube upload/);
  }
});

test("an unlisted link cannot leak through IDs on the target or send log", async () => {
  const h = checkFixture();
  h.approved.youtubeRelease = h.target.youtubeRelease = { visibility: "unlisted" };
  h.receipt.state = "unlisted";
  const post = await h.check();
  assert.equal(post.targets[0].status, "youtube_unlisted");
  assert.equal(post.targets[0].externalPostId, null);
  assert.equal(post.targets[0].externalPostUrl, null);
  assert.equal(post.sendLogs[0].externalPostId, null);
  assert.equal(h.target.externalPostId, "original", "provider rechecks keep the server-side ID");
});

test("a live private upload needs readback permission before approval, including legacy drafts", async () => {
  for (const release of [null, { visibility: "private" }]) {
    const h = fixture();
    h.pending();
    h.target.youtubeRelease = release;
    h.client.integrationConnection.findUnique = async () => ({ status: "active", scopes: ["https://www.googleapis.com/auth/youtube.upload"] });
    await assert.rejects(h.service.approveAndPost("band", h.review(), owner), /Reconnect YouTube/);
    assert.equal(h.approval.status, "pending");
  }
});

test("the original upload cannot be reconciled after another release claims it, even during a provider read", async () => {
  for (const claimedDuringRead of [false, true]) {
    const h = checkFixture();
    h.client.socialPostTarget.findFirst = async ({ where }) => {
      assert.equal(where.post.artistId, "band");
      assert.equal(where.youtubeSourceTargetId, "yt");
      return !claimedDuringRead || h.provider.calls ? { id: "new-release" } : null;
    };
    await assert.rejects(h.check(), /newer release/);
    assert.equal(h.provider.calls, claimedDuringRead ? 1 : 0);
    assert.equal(h.audits.length, 0);
    assert.equal(h.target.youtubeReceipt, undefined);
  }
});

test("another read cannot convert mismatched metadata into an approved public result", async () => {
  for (const changed of [{ title: "Different title" }, { description: "Other words" }, { tags: ["other"] }, { madeForKids: true }]) {
    const h = checkFixture();
    h.approved.youtubeRelease = h.target.youtubeRelease = { visibility: "public" };
    Object.assign(h.receipt, changed, { state: "public" });
    const post = await h.check();
    assert.equal(post.status, "unknown");
    assert.equal(post.targets[0].youtube.approvalMismatch, true);
    assert.equal(post.targets[0].externalPostId, null);
    assert.equal(h.audits[0].metadata.matchesApproval, false);
  }
});
