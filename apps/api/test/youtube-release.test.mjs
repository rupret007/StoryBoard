import "reflect-metadata";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveYouTubeRelease, YOUTUBE_MANAGE_SCOPE } from "@storyboard/shared";

const require = createRequire(import.meta.url);
const { YouTubeRealAdapter } = require("../dist/social/social-adapters.js");
const { SocialExecutionService } = require("../dist/social/social-execution.service.js");
const { SocialService } = require("../dist/social/social.service.js");
const { SocialController } = require("../dist/social/social.controller.js");
const { presentApprovalResponse } = require("../dist/approvals/approval-response.js");
const { presentSocialStatus } = require("../dist/manager/ask-social-status.js");
const { readYouTubeVideo, YOUTUBE_MESSAGES, youtubeSourceState } = require("../dist/social/youtube-video.js");

const CHANNEL = "channel-1";
const VIDEO = "vid_private1";
const FUTURE = { visibility: "schedule", local: "2040-12-23T17:00", timeZone: "America/Chicago" };
const PUBLISH_AT = "2040-12-23T23:00:00.000Z";
const uploadedAt = new Date(Date.now() - 60_000).toISOString();
const window = { from: Date.now() - 10 * 60_000, to: Date.now() + 10 * 60_000 };

const json = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body),
  headers: { get: (name) => headers[name.toLowerCase()] ?? null }
});
const failure = (status, reason) => json(status, { error: { message: "synthetic-provider-detail", errors: [{ reason }] } });

function privateVideo(patch = {}) {
  return {
    id: VIDEO,
    snippet: { title: "Rehearsal", description: "Room take", tags: ["live"], categoryId: "10", channelId: CHANNEL,
      publishedAt: uploadedAt, ...patch.snippet },
    status: { uploadStatus: "processed", privacyStatus: "private", embeddable: false, license: "creativeCommon",
      publicStatsViewable: false, selfDeclaredMadeForKids: true, madeForKids: true, containsSyntheticMedia: true, ...patch.status },
    contentDetails: { ...patch.contentDetails }
  };
}

/** A controlled YouTube. It applies writes, so readback tests cannot pass by echoing the request. */
function provider({ video = privateVideo(), on = {} } = {}) {
  const state = { video, writes: [], uploads: 0, bytes: 0, calls: [], channel: CHANNEL, listed: null };
  const http = async (url, init = {}) => {
    const path = String(url);
    const method = init.method ?? "GET";
    state.calls.push(`${method} ${path.split("?")[0]}`);
    for (const [match, reply] of Object.entries(on)) {
      if (`${method} ${path}`.includes(match)) {
        const answer = await reply(state, init);
        if (answer) return answer;
      }
    }
    if (path.includes("/oembed")) return json(state.video?.status.privacyStatus === "public" ? 200 : 401, {});
    if (path.includes("/channels?part=contentDetails")) {
      return json(200, { items: [{ id: state.channel, contentDetails: { relatedPlaylists: { uploads: "UU1" } } }] });
    }
    if (path.includes("/channels?")) return json(200, { items: [{ id: state.channel }] });
    if (path.includes("/playlistItems?")) {
      return json(200, { items: (state.listed ?? [state.video]).map((row) => ({ contentDetails: { videoId: row.id } })) });
    }
    if (path.includes("uploadType=resumable")) {
      state.uploads += 1;
      state.insert = JSON.parse(init.body);
      return json(200, {}, { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=test" });
    }
    if (path.includes("upload_id=test")) {
      state.bytes += 1;
      state.video = privateVideo({ snippet: { ...state.insert.snippet, publishedAt: new Date().toISOString() },
        status: { ...state.insert.status, uploadStatus: "uploaded" } });
      return json(200, { id: VIDEO });
    }
    if (method === "PUT" && path.includes("/videos?part=status")) {
      const body = JSON.parse(init.body);
      state.writes.push({ path, body });
      state.video = { ...state.video, status: { uploadStatus: state.video.status.uploadStatus, madeForKids: body.status.selfDeclaredMadeForKids, ...body.status } };
      return json(200, state.video);
    }
    if (path.includes("/videos?")) return json(200, { items: state.listed ?? (state.video ? [state.video] : []) });
    throw new Error(`unexpected network access: ${path}`);
  };
  return { state, http, adapter: new YouTubeRealAdapter(http) };
}

const account = { externalAccountId: CHANNEL, label: "Test Channel", accessToken: "synthetic-access-token" };
const receiptFor = (video) => readYouTubeVideo(video, { window });
function sourceOf(video) {
  const receipt = receiptFor(video);
  return { videoId: receipt.videoId, metadataHash: receipt.metadataHash, madeForKids: receipt.madeForKids, publishedAt: receipt.publishedAt };
}
const reuse = (visibility, video = privateVideo(), publishAt = PUBLISH_AT) => ({
  platform: "youtube", caption: "Room take", title: "Rehearsal", account,
  youtube: { visibility, ...(visibility === "schedule" ? { publishAt } : {}), source: sourceOf(video) }
});

async function clip() {
  const mediaPath = join(await mkdtemp(join(tmpdir(), "sb-yt-release-")), "clip.mp4");
  await writeFile(mediaPath, "synthetic");
  return { platform: "youtube", caption: "New take", title: "New", tags: [], mediaKind: "video", mediaPath, mediaByteSize: 9, account };
}

test("scheduling an existing upload updates status only, keeps every writable setting and never uploads", async () => {
  const { state, adapter } = provider();
  const result = await adapter.publish(reuse("schedule"));
  assert.equal(result.success, true);
  assert.equal(result.externalPostId, VIDEO);
  assert.equal(result.deliveryState, "private_upload");
  assert.equal(result.youtube.state, "scheduled");
  assert.equal(result.youtube.publishAt, PUBLISH_AT);
  assert.equal(state.writes.length, 1);
  assert.match(state.writes[0].path, /\/videos\?part=status$/);
  assert.deepEqual(state.writes[0].body, { id: VIDEO, status: {
    embeddable: false, license: "creativeCommon", publicStatsViewable: false, selfDeclaredMadeForKids: true,
    containsSyntheticMedia: true, privacyStatus: "private", publishAt: PUBLISH_AT
  } });
  assert.equal(state.uploads + state.bytes, 0);
});

test("public now is live only after YouTube reports a processed public video", async () => {
  const ready = provider();
  const live = await ready.adapter.publish(reuse("public"));
  assert.equal(live.deliveryState, "published");
  assert.equal(live.youtube.state, "public");
  assert.equal(live.youtube.watchPage, "reachable");
  assert.equal("publishAt" in ready.state.writes[0].body.status, false);

  const slow = provider({ video: privateVideo({ status: { uploadStatus: "uploaded" } }) });
  const pending = await slow.adapter.publish(reuse("public", slow.state.video));
  assert.equal(pending.deliveryState, "processing");
  assert.equal(pending.youtube.processing, true);
});

test("keeping an existing upload private reads it and writes nothing", async () => {
  const { state, adapter } = provider();
  const result = await adapter.publish(reuse("private"));
  assert.equal(result.deliveryState, "private_upload");
  assert.equal(state.writes.length + state.uploads, 0);
});

test("a refused or restricted release is reported without claiming success", async () => {
  for (const [reason, status, code] of [["insufficientPermissions", 403, "reconnect"], ["invalidPublishAt", 400, "invalid_time"],
    ["quotaExceeded", 403, "quota"], ["forbidden", 403, "rejected"]]) {
    const { adapter } = provider({ on: { "PUT https://www.googleapis.com/youtube": () => failure(status, reason) } });
    const result = await adapter.publish(reuse("schedule"));
    assert.equal(result.success, false);
    assert.equal(result.deliveryState, undefined);
    assert.equal(result.externalPostId, undefined, "a definite refusal claims no video");
    assert.equal(result.errorMessage, YOUTUBE_MESSAGES[code]);
    assert.doesNotMatch(JSON.stringify(result), /synthetic/);
  }
  const blocked = readYouTubeVideo(privateVideo({ status: { privacyStatus: "public", embeddable: true }, contentDetails: {
    regionRestriction: { blocked: ["US", "CA"] }, contentRating: { ytRating: "ytAgeRestricted" } } }));
  assert.equal(blocked.state, "public");
  assert.deepEqual(blocked.restrictions, ["Playback blocked in 2 countries or regions", "Age restricted"]);
  const rejected = readYouTubeVideo(privateVideo({ status: { uploadStatus: "rejected", rejectionReason: "copyright", privacyStatus: "public" } }));
  assert.equal(rejected.state, "failed");
});

test("wrong channels, drift, earlier publication and existing schedules stop before any write", async () => {
  const cases = [
    ["channel_mismatch", (state) => { state.channel = "another-channel"; }],
    ["channel_mismatch", (state) => { state.video.snippet.channelId = "another-channel"; }],
    ["source_missing", (state) => { state.video = null; }],
    ["drifted", (state) => { state.video.snippet.title = "Edited in Studio"; }],
    ["drifted", (state) => { state.video.status.selfDeclaredMadeForKids = false; }],
    ["not_private", (state) => { state.video.status.privacyStatus = "public"; }],
    ["not_private", (state) => { state.video.status.publishAt = "2041-01-01T00:00:00Z"; }],
    ["not_private", (state) => { state.video.snippet.publishedAt = "2035-01-01T00:00:00Z"; }]
  ];
  for (const [code, change] of cases) {
    const { state, adapter } = provider({ video: privateVideo() });
    change(state);
    const result = await adapter.publish(reuse("schedule"));
    assert.equal(result.errorMessage, YOUTUBE_MESSAGES[code], code);
    assert.equal(state.writes.length + state.uploads, 0);
  }
});

test("a time that passes before the update is refused after the fresh read", async () => {
  const { state, adapter } = provider();
  const result = await adapter.publish(reuse("schedule", privateVideo(), new Date(Date.now() - 1).toISOString()));
  assert.equal(result.errorMessage, YOUTUBE_MESSAGES.expired);
  assert.equal(state.writes.length, 0);
});

test("a lost update response is settled by readback and never repeated", async () => {
  let attempts = 0;
  const applied = provider({ on: { "PUT https://www.googleapis.com/youtube": (state, init) => {
    attempts += 1;
    state.video.status = { ...state.video.status, ...JSON.parse(init.body).status };
    throw new Error("synthetic disconnect");
  } } });
  const confirmed = await applied.adapter.publish(reuse("schedule"));
  assert.equal(confirmed.youtube.state, "scheduled");
  assert.equal(attempts, 1);

  const lost = provider({ on: { "PUT https://www.googleapis.com/youtube": () => { throw new Error("synthetic disconnect"); } } });
  const unknown = await lost.adapter.publish(reuse("public"));
  assert.equal(unknown.deliveryState, "unknown");
  assert.equal(unknown.externalPostId, VIDEO);
  assert.equal(unknown.youtube, undefined, "still private right now does not prove the request failed");
  assert.equal(lost.state.uploads, 0);
});

test("new uploads carry the approved visibility, and a legacy upload still asks only for private", async () => {
  for (const [youtube, privacyStatus, publishAt, state] of [
    [undefined, "private", undefined, "private"], [{ visibility: "private" }, "private", undefined, "private"],
    [{ visibility: "unlisted" }, "unlisted", undefined, "unlisted"], [{ visibility: "public" }, "public", undefined, "processing"],
    [{ visibility: "schedule", publishAt: PUBLISH_AT }, "private", PUBLISH_AT, "scheduled"]
  ]) {
    const p = provider();
    const result = await p.adapter.publish({ ...await clip(), youtube });
    assert.equal(p.state.insert.status.privacyStatus, privacyStatus);
    assert.equal(p.state.insert.status.publishAt, publishAt);
    assert.equal(p.state.insert.status.selfDeclaredMadeForKids, false);
    assert.equal(result.youtube.state, state);
    assert.equal(result.youtube.neverPublished, privacyStatus === "private");
    assert.equal(p.state.uploads, 1);
    if (state === "unlisted") assert.equal(result.externalPostUrl, undefined);
  }
});

test("a schedule that expires during the upload stops before the last bytes", async () => {
  const p = provider({ on: { "uploadType=resumable": async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    return null;
  } } });
  const result = await p.adapter.publish({ ...await clip(),
    youtube: { visibility: "schedule", publishAt: new Date(Date.now() + 500).toISOString() } });
  assert.equal(result.errorMessage, YOUTUBE_MESSAGES.expired_upload);
  assert.equal(p.state.bytes, 0);
});

test("a lost upload ID cannot be recovered from similar metadata on the channel", async () => {
  const p = provider();
  const upload = { caption: "Room take", title: "Rehearsal", tags: ["live"] };
  const result = await p.adapter.inspectYouTube({ account, window, upload });
  assert.deepEqual(result, { ok: false, code: "upload_unverified" });
  assert.equal(p.state.calls.length, 0);
});

const refreshable = { ...account, refreshToken: "fake-refresh", clientId: "fake-id", clientSecret: "fake-secret" };
test("all uploads require one verified channel, even a legacy private upload or a refreshed session", async () => {
  for (const refresh of [false, true]) {
    let attempts = 0;
    const p = provider({ on: {
      "/channels?": () => !refresh || attempts ? json(200, { items: [{ id: CHANNEL }, { id: "other" }] }) : null,
      "oauth2.googleapis.com": () => json(200, { access_token: "fake-new" }),
      "uploadType=resumable": () => { attempts++; return failure(401, "authError"); }
    } });
    const result = await p.adapter.publish({ ...await clip(), account: refreshable });
    assert.equal(result.errorMessage, YOUTUBE_MESSAGES.channel_mismatch);
    assert.equal(attempts, Number(refresh));
    assert.equal(p.state.bytes, 0);
  }
});

test("a refused visibility PUT is never replayed with a refreshed token", async () => {
  let attempts = 0;
  const p = provider({ on: {
    "PUT https://www.googleapis.com/youtube": () => { attempts++; return failure(401, "authError"); },
    "oauth2.googleapis.com": () => json(200, { access_token: "fake-new" })
  } });
  const result = await p.adapter.publish({ ...reuse("public"), account: refreshable });
  assert.equal(attempts, 1);
  assert.equal(result.errorMessage, YOUTUBE_MESSAGES.reconnect);
});

test("unconfirmed reads keep the ID without a successful receipt, including private uploads", async () => {
  for (const answer of [failure(503, "backendError"), json(200, { items: [privateVideo({ snippet: { channelId: "other" } })] })]) {
    const p = provider({ on: { "/videos?part=snippet": () => answer } });
    const result = await p.adapter.publish(await clip());
    assert.equal(result.externalPostId, VIDEO);
    assert.equal(result.success, false);
    assert.equal(result.deliveryState, "unknown");
    assert.equal(result.externalPostUrl, undefined);
    assert.equal(p.state.bytes, 1);
  }
});

test("a provider error body is never copied into an upload error", async () => {
  const p = provider({ on: { "upload_id=test": () => failure(403, "forbidden") } });
  const result = await p.adapter.publish(await clip());
  assert.doesNotMatch(JSON.stringify(result), /synthetic-provider-detail/);
  assert.equal(result.deliveryState, "unknown");
});

test("early publication, changed settings or metadata never confirm the approved action", async () => {
  for (const mutate of [
    (video) => { video.status.privacyStatus = "public"; },
    (video) => { video.snippet.title = "Unexpected"; },
    (video) => { video.status.embeddable = true; }
  ]) {
    const p = provider({ on: { "/videos?part=snippet": (state) => {
      if (state.writes.length) mutate(state.video);
    } } });
    const result = await p.adapter.publish(reuse("schedule"));
    assert.equal(result.success, false);
    assert.equal(result.youtube.approvalMismatch, true);
    assert.equal(result.deliveryState, "unknown");
    assert.equal(result.externalPostUrl, undefined);
  }
});

test("a partial status object or malformed schedule cannot authorize a status replacement", async () => {
  for (const status of [{ license: undefined }, { publicStatsViewable: undefined }, { publishAt: "bad" }, { uploadStatus: undefined }]) {
    const p = provider({ video: privateVideo({ status }) });
    const result = await p.adapter.publish(reuse("public", privateVideo()));
    assert.equal(result.success, false);
    assert.equal(p.state.writes.length, 0);
  }
});

test("a short chunk acknowledgement or premature completion stops the upload", async () => {
  const input = await clip();
  const chunk = 8 * 1024 * 1024;
  await writeFile(input.mediaPath, Buffer.alloc(chunk + 2));
  for (const answer of [json(308, {}, { range: "bytes=0-1" }), json(200, { id: VIDEO })]) {
    let puts = 0;
    const p = provider({ on: { "upload_id=test": () => { puts++; return answer; } } });
    const result = await p.adapter.publish({ ...input, mediaByteSize: chunk + 2 });
    assert.equal(puts, 1);
    assert.equal(result.success, false);
    assert.equal(result.deliveryState, "unknown");
  }
});

// Execution and approval with one draft and one prior upload in the same band.
function harness({ release = { ...FUTURE, sourceTargetId: "source" }, scopes = [YOUTUBE_MANAGE_SCOPE], status = "approved", video = privateVideo(), on } = {}) {
  const p = provider({ video, on });
  const receipt = receiptFor(privateVideo());
  const row = (id, extra) => ({ id, platform: "youtube", enabled: true, accountId: "account",
    account: { id: "account", artistId: "artist", platform: "youtube", status: "active", externalAccountId: CHANNEL,
      accountLabel: "Test Channel", voiceKey: "unknown", adapterMode: "real" },
    includeFacebookEvent: false, facebookEventName: null, facebookEventStartsAt: null, facebookEventPlace: null,
    captionVariants: [], selectedVariantIndex: 0, externalPostUrl: null, isDraftOnly: false, lastError: null,
    youtubeRelease: null, youtubeReceipt: null, youtubeSourceTargetId: null, ...extra });
  const source = row("source", { postId: "old", caption: "Room take", title: "Rehearsal", tags: ["live"], status: "private_upload",
    externalPostId: VIDEO, youtubeReceipt: receipt, post: { id: "old", artistId: "artist", approvalRequestId: "old-approval" },
    sendLogs: [{ id: "old-log", postId: "old", approvalRequestId: "old-approval", artistId: "artist", targetId: "source", platform: "youtube", adapterMode: "real", outcome: "private_upload",
      accountExternalId: CHANNEL, externalPostId: VIDEO, attemptedAt: new Date(uploadedAt), durationMs: 5 }] });
  const target = row("target", { postId: "post", caption: "Room take", title: "Rehearsal", tags: ["live"], status: "pending",
    externalPostId: null, youtubeRelease: status === "approved" ? release : null });
  const payloadTarget = { targetId: "target", platform: "youtube", enabled: true, caption: "Room take", title: "Rehearsal", tags: ["live"],
    includeFacebookEvent: false, accountAdapterMode: "real", accountExternalId: CHANNEL, accountLabel: "Test Channel", accountVoiceKey: "unknown",
    ...(release ? { youtubeRelease: release } : {}),
    ...(release?.visibility === "schedule" && release.local === FUTURE.local ? { youtubePublishAt: PUBLISH_AT } : {}),
    ...(release?.sourceTargetId ? { youtubeSourceVideoId: VIDEO, youtubeMetadataHash: receipt.metadataHash, youtubeMadeForKids: true } : {}) };
  const payload = { adapterMode: "real", postId: "post", voiceKey: "unknown", targets: [payloadTarget] };
  const approval = { id: "approval", artistId: "artist", actionType: "social_post_batch", status, revision: 1, contentHash: null,
    sourceKey: "social_post:post", approvedAt: status === "approved" ? new Date() : null, approvedBy: null,
    executionAttemptedAt: status === "approved" ? new Date() : null, executionClaimId: null,
    payload: status === "approved" ? payload : {}, approvedSnapshot: status === "approved" ? { actionType: "social_post_batch", payload } : null };
  const post = { id: "post", artistId: "artist", approvalRequestId: "approval", approval, status: status === "approved" ? "approved" : "pending_approval",
    voiceKey: "unknown", mediaAsset: null, targets: [target], sendLogs: [], createdAt: new Date(), note: "note" };
  const audits = [];
  const matches = (item, where) => Object.entries(where).every(([key, value]) => value?.in ? value.in.includes(item[key]) : item[key] === value);
  const targets = [target, source];
  const client = {
    $queryRaw: async () => [{ id: "source" }],
    artistMembership: { findUnique: async () => ({ role: "owner" }) },
    artist: { findUniqueOrThrow: async () => ({ id: "artist", name: "Example Band", slug: "example", socialAdapterMode: "real" }) },
    approvalDecision: { create: async ({ data }) => data },
    approvalRequest: { updateMany: async ({ where, data }) => {
      if (!matches(approval, where)) return { count: 0 };
      Object.assign(approval, data); return { count: 1 };
    }, findFirst: async () => approval },
    socialPost: {
      findFirst: async () => structuredClone(post),
      updateMany: async ({ where, data }) => { if (!matches(post, where)) return { count: 0 }; Object.assign(post, data); return { count: 1 }; },
      update: async ({ data }) => Object.assign(post, data)
    },
    socialPostTarget: {
      findUnique: async ({ where }) => targets.find((item) => item.id === where.id) ?? null,
      findFirst: async ({ where }) => {
        if (where.post && where.post.artistId !== "artist") return null;
        return structuredClone(targets.find((item) => where.id ? item.id === where.id
          : item.youtubeSourceTargetId === where.youtubeSourceTargetId) ?? null);
      },
      updateMany: async ({ where, data }) => {
        const item = targets.find((candidate) => matches(candidate, where));
        if (!item) return { count: 0 };
        if (data.youtubeSourceTargetId && (h.claimedElsewhere || targets.some((other) => other !== item && other.youtubeSourceTargetId === data.youtubeSourceTargetId))) {
          throw Object.assign(new Error("unique"), { code: "P2002" });
        }
        Object.assign(item, data); return { count: 1 };
      },
      update: async ({ where, data }) => Object.assign(targets.find((item) => item.id === where.id), data)
    },
    socialSendLog: {
      create: async ({ data }) => { const log = { id: `log-${post.sendLogs.length}`, attemptedAt: new Date(), externalPostId: null, ...data }; post.sendLogs.push(log); return log; },
      update: async ({ where, data }) => Object.assign(post.sendLogs.find((log) => log.id === where.id), data)
    },
    auditEvent: { findFirst: async () => ({}), create: async ({ data }) => { audits.push(data); return data; } },
    integrationConnection: { findUnique: async () => ({ status: "active", scopes, encryptedSecrets: { blob: "encrypted" } }) }
  };
  client.$transaction = async (run) => run(client);
  const execution = new SocialExecutionService({ client }, {}, { get: (key) => key === "SOCIAL_ADAPTER" ? "real" : undefined }, {
    configured: () => true, decryptJson: () => ({ v: 1, channelId: CHANNEL, accessToken: "synthetic-access-token" })
  });
  execution.adapters = () => ({ youtube: p.adapter });
  const service = new SocialService({ client }, { executeApproved: async () => {
    approval.executionAttemptedAt = new Date();
    return execution.executeApproved("artist", "approval", actor, approval);
  } }, {}, execution, {});
  const h = { ...p, execution, service, post, target, source, approval, audits, receipt, claimedElsewhere: false };
  return h;
}

const actor = { label: "owner", operatorId: "operator" };
const execute = (h) => h.execution.executeApproved("artist", "approval", actor, h.approval);
const review = (h, youtubeRelease, extra = {}) => ({ postId: "post", reviewFingerprint: h.execution.presentPost(h.post, "real").reviewFingerprint,
  targets: [{ id: "target", enabled: true, caption: "Room take", title: "Rehearsal", tags: ["live"], ...(youtubeRelease ? { youtubeRelease } : {}), ...extra }] });

test("an approved schedule reuses the prior upload once and records the confirmed time", async () => {
  const h = harness();
  const results = await Promise.allSettled([execute(h), execute(h)]);
  assert.equal(results.filter((row) => row.status === "fulfilled").length, 1, "a double click has one winner");
  assert.equal(h.state.writes.length, 1);
  assert.equal(h.state.uploads, 0);
  assert.equal(h.target.youtubeSourceTargetId, "source");
  const post = await h.execution.getPost("artist", "post");
  assert.equal(post.status, "youtube_scheduled");
  assert.equal(post.targets[0].status, "youtube_scheduled");
  assert.equal(post.targets[0].youtube.publishAt, PUBLISH_AT);
  assert.equal(post.targets[0].youtube.madeForKids, true);
  const audit = h.audits.find((row) => row.action === "social.send.logged");
  assert.equal(audit.metadata.externalPostId, null, "a non-public video ID stays out of the audit log");
  assert.equal(audit.metadata.youtubeState, "scheduled");
  assert.doesNotMatch(JSON.stringify([post, h.audits]), /synthetic-access-token|metadataHash/);

  const { executionResult } = results.find((row) => row.status === "fulfilled").value;
  const projected = presentApprovalResponse({ actionType: "social_post_batch", payload: { ...h.approval.payload, executionResult } });
  assert.equal(projected.payload.executionResult.results[0].posted, false);
  assert.equal(projected.payload.executionResult.results[0].youtubePublishAt, PUBLISH_AT);
  assert.deepEqual(projected.payload.targets[0].youtubeRelease, h.approval.payload.targets[0].youtubeRelease);
});

test("execution refuses elapsed times, missing permission, drift and claimed uploads without a provider write", async () => {
  const elapsed = { visibility: "schedule", local: "2020-01-01T12:00", timeZone: "America/Chicago" };
  for (const [options, change, code] of [
    [{ release: elapsed }, () => {}, "expired"],
    [{ scopes: ["https://www.googleapis.com/auth/youtube.upload"] }, () => {}, "reconnect"],
    [{}, (h) => { h.approval.approvedSnapshot.payload.targets[0].youtubePublishAt = "2040-12-24T00:00:00.000Z"; }, "stale_review"],
    [{}, (h) => { h.approval.approvedSnapshot.payload.targets[0].youtubeMetadataHash = "b".repeat(64); }, "drifted"],
    [{}, (h) => { h.approval.approvedSnapshot.payload.targets[0].youtubeSourceVideoId = "vid_other001"; }, "source_unavailable"],
    [{}, (h) => { h.source.sendLogs[0].adapterMode = "mock"; }, "source_unavailable"],
    [{}, (h) => { h.claimedElsewhere = true; }, "source_unavailable"]
  ]) {
    const h = harness(options);
    change(h);
    const result = await execute(h);
    assert.equal(result.approvalStatus, "failed", code);
    assert.equal(result.post.targets[0].lastError, YOUTUBE_MESSAGES[code]);
    assert.equal(h.state.calls.length, 0, `${code} contacts nobody`);
    assert.equal(h.target.youtubeSourceTargetId, null);
  }
});

test("a changed release choice invalidates the approval", async () => {
  for (const changed of [{ visibility: "public", sourceTargetId: "source" }, { ...FUTURE, sourceTargetId: "source", timeZone: "America/New_York" },
    { ...FUTURE, sourceTargetId: "source", local: "2040-12-23T18:00" }, FUTURE, null]) {
    const h = harness();
    h.target.youtubeRelease = changed;
    await assert.rejects(execute(h), /approved snapshot does not match/);
    assert.equal(h.state.calls.length, 0);
  }
});

test("an uncertain release stays unknown until an owner-only read settles it without a resend", async () => {
  let online = false;
  const h = harness({ on: {
    "PUT https://www.googleapis.com/youtube": (state, init) => {
      state.pending = JSON.parse(init.body).status;
      throw new Error("synthetic disconnect");
    },
    "GET https://www.googleapis.com/youtube/v3/videos": (state) => state.pending && !online ? failure(503, "backendError") : null
  } });
  const result = await execute(h);
  assert.equal(result.approvalStatus, "failed");
  assert.equal(result.post.targets[0].status, "unknown");
  assert.equal(result.post.targets[0].lastError, YOUTUBE_MESSAGES.unconfirmed);
  await assert.rejects(execute(h), /already has a posting attempt/);

  await assert.rejects(h.execution.checkYouTube("artist", "post", { targetId: "target" }, actor), (error) => !/synthetic/.test(error.message));
  assert.equal(h.target.status, "unknown", "a failed check changes nothing");

  online = true;
  h.state.video.status = { ...h.state.video.status, ...h.state.pending };
  const before = h.state.calls.length;
  const checked = await h.execution.checkYouTube("artist", "post", { targetId: "target" }, actor);
  assert.equal(checked.targets[0].status, "youtube_scheduled");
  assert.equal(checked.targets[0].lastError, null);
  assert.ok(h.state.calls.slice(before).every((call) => call.startsWith("GET ")));
  assert.equal(h.state.uploads, 0);

  // After the release time the same read records the public state.
  h.state.video.status = { ...h.state.video.status, privacyStatus: "public" };
  delete h.state.video.status.publishAt;
  h.approval.approvedSnapshot.payload.targets[0].youtubePublishAt = "2020-01-01T00:00:00.000Z";
  const live = await h.execution.checkYouTube("artist", "post", { targetId: "target" }, actor);
  assert.equal(live.status, "posted");
  assert.equal(live.targets[0].youtube.watchPage, "reachable");
  assert.equal(h.post.sendLogs.length, 1, "a check is not another send attempt");
  assert.equal(h.audits.filter((row) => row.action === "social.youtube.checked").length, 2);
  assert.doesNotMatch(JSON.stringify(h.audits.filter((row) => row.action === "social.youtube.checked")), new RegExp(VIDEO));
});

test("the check refuses simulated results, running sends and another channel", async () => {
  const h = harness();
  const check = () => h.execution.checkYouTube("artist", "post", { targetId: "target" }, actor);
  await assert.rejects(check(), /never sent/);
  await assert.rejects(h.execution.checkYouTube("artist", "post", { targetId: "target", videoId: "pasted" }, actor));
  h.post.sendLogs.push({ id: "l", postId: "post", approvalRequestId: "approval", artistId: "artist", targetId: "target", platform: "youtube", adapterMode: "real", outcome: "unknown",
    accountExternalId: CHANNEL, externalPostId: null, attemptedAt: new Date(), durationMs: 0 });
  h.target.status = "sending";
  await assert.rejects(check(), /may still be running/);
  h.target.status = "unknown";
  h.post.sendLogs[0].accountExternalId = "old-channel";
  await assert.rejects(check(), new RegExp("not the approved channel"));
  assert.equal(h.state.calls.length, 0);
});

test("owner approval binds the release evidence, and ordinary approval stays private", async () => {
  const h = harness({ status: "pending" });
  await h.service.approveAndPost("artist", review(h, { ...FUTURE, sourceTargetId: "source" }, { youtubeMetadataHash: h.receipt.metadataHash }), actor);
  const bound = h.approval.approvedSnapshot.payload.targets[0];
  assert.equal(bound.youtubePublishAt, PUBLISH_AT);
  assert.equal(bound.youtubeSourceVideoId, VIDEO);
  assert.equal(bound.youtubeMadeForKids, true);
  assert.equal(h.state.video.status.publishAt, PUBLISH_AT);
  assert.equal(h.state.uploads, 0);

  const plain = harness({ status: "pending" });
  await plain.service.approveAndPost("artist", review(plain), actor);
  assert.equal("youtubeRelease" in plain.approval.approvedSnapshot.payload.targets[0], false);
  assert.equal(plain.state.writes.length + plain.state.uploads, 0, "no file and no release choice means no provider change");
});

test("approval rejects unusable choices before claiming the decision", async () => {
  const source = { ...FUTURE, sourceTargetId: "source" };
  for (const [release, extra, options, pattern] of [
    [{ ...FUTURE, local: "2020-01-01T12:00" }, {}, {}, /future/],
    [{ ...FUTURE, local: "2040-03-11T02:30" }, {}, {}, /does not exist/],
    [{ ...FUTURE, local: "2040-11-04T01:30" }, {}, {}, /occurs twice/],
    [{ visibility: "public" }, {}, {}, /finished video file/],
    [source, {}, {}, /details changed/],
    [source, { youtubeMetadataHash: "b".repeat(64) }, {}, /details changed/],
    [{ ...FUTURE, sourceTargetId: "other-band" }, {}, {}, /no longer eligible/],
    [source, {}, { scopes: [] }, /Reconnect YouTube/]
  ]) {
    const h = harness({ status: "pending", ...options });
    await assert.rejects(h.service.approveAndPost("artist", review(h, release, extra), actor), pattern);
    assert.equal(h.approval.status, "pending");
    assert.equal(h.state.calls.length, 0);
  }
});

test("Auto never carries out a release choice", async () => {
  const h = harness({ status: "pending" });
  h.target.youtubeRelease = { visibility: "public" };
  h.service.prisma.client.$queryRaw = async () => [];
  h.service.automation = { decide: () => assert.fail("a release choice must stop before the rule is consulted") };
  const result = await h.service.publishIfAutoAllowed("artist", "post");
  assert.equal(result.executed, false);
  assert.equal(result.reason, "youtube_release_review");
  assert.equal(h.state.calls.length, 0);
});

test("only this band's own live, private, unclaimed upload can be reused", async () => {
  const { source } = harness();
  assert.equal(youtubeSourceState(source, "artist", false), "eligible");
  assert.equal(youtubeSourceState({ ...source, youtubeReceipt: null }, "artist", false), "needs_check");
  assert.equal(youtubeSourceState(source, "artist", true), "ineligible");
  assert.equal(youtubeSourceState(source, "another-band", false), "ineligible");
  const log = (patch) => ({ ...source, sendLogs: [{ ...source.sendLogs[0], ...patch }] });
  const receipt = (patch) => ({ ...source, youtubeReceipt: { ...source.youtubeReceipt, ...patch } });
  for (const row of [log({ adapterMode: "mock" }), log({ accountExternalId: "old-channel" }), log({ externalPostId: "vid_other001" }),
    { ...source, sendLogs: [] }, { ...source, status: "posted" }, { ...source, account: { ...source.account, status: "disconnected" } },
    receipt({ matched: true }), receipt({ neverPublished: false }), receipt({ state: "scheduled" }), receipt({ madeForKids: null })]) {
    assert.equal(youtubeSourceState(row, "artist", false), "ineligible");
  }
});

test("Duder reports the confirmed time and counts a video as posted only when YouTube says public", () => {
  const now = new Date("2040-12-01T18:00:00Z");
  const read = (receipt, at = now) => presentSocialStatus({ artistId: "artist", now: at, posts: [{ id: "post", artistId: "artist", note: "Rehearsal",
    targets: [{ id: "t", platform: "youtube", enabled: true, status: "private_upload", externalPostId: VIDEO, youtubeRelease: FUTURE,
      youtubeReceipt: { ...receiptFor(privateVideo()), ...receipt } }],
    sendLogs: [{ id: "l", artistId: "artist", targetId: "t", platform: "youtube", adapterMode: "real", outcome: "private_upload",
      externalPostId: VIDEO, attemptedAt: now }] }] });
  const scheduled = read({ state: "scheduled", publishAt: PUBLISH_AT });
  assert.match(scheduled.answer, /Scheduled on YouTube - confirmed, not public yet/);
  assert.match(scheduled.answer, /Dec 23, 2040, 5:00 PM CST \(America\/Chicago\)/);
  assert.equal(scheduled.panel.lastConfirmedPost, null);
  assert.equal(scheduled.panel.youtubeReleases.count, 1);
  const due = read({ state: "scheduled", publishAt: PUBLISH_AT }, new Date("2040-12-24T00:00:00Z"));
  assert.match(due.answer, /Release time passed - check YouTube/);
  assert.equal(due.panel.lastConfirmedPost, null);
  const live = read({ state: "public", publishedAt: "2040-11-30T18:00:00.000Z", restrictions: ["Age restricted"] });
  assert.equal(live.panel.lastConfirmedPost.platform, "YouTube");
  assert.equal(live.panel.daysDark, 1);
  assert.match(live.answer, /Public with limits: Age restricted/);
  const wrongVideo = read({ state: "public", videoId: "vid_other001" });
  assert.equal(wrongVideo.panel.lastConfirmedPost, null);
});

test("Connect asks for the one permission that covers visibility changes", async () => {
  const controller = new SocialController({}, {}, { resolveArtistId: async () => "artist" }, { assertOwner: async () => {} }, {
    get: (key) => ({ YOUTUBE_CLIENT_ID: "client", API_URL: "https://api.example.test" })[key], getOrThrow: () => "synthetic-session-secret"
  });
  let location;
  await controller.connectStart("youtube_publish", "artist", { id: "owner" }, {}, { redirect: (url) => { location = url; } });
  assert.equal(new URL(location).searchParams.get("scope"), YOUTUBE_MANAGE_SCOPE);
  assert.equal(resolveYouTubeRelease(FUTURE).publishAt, PUBLISH_AT);
});

test("approval history never exposes an access link or calls a mismatched result posted", () => {
  for (const [youtubeState, deliveryState, youtubeApprovalMismatch] of [
    ["unlisted", "private_upload", false], ["public", "published", true], ["private", "unknown", false]
  ]) {
    const row = { platform: "youtube", deliveryState, youtubeState, youtubeApprovalMismatch, externalPostId: VIDEO,
      externalPostUrl: "https://example.invalid/" + VIDEO };
    const approved = presentApprovalResponse({ actionType: "social_post_batch", payload: {
      targets: [{ platform: "youtube", accountAdapterMode: "mock" }],
      dryRunPreview: { wouldPublish: [{ platform: "youtube", accountAdapterMode: "mock" }] },
      executionResult: { socialMode: "real", results: [row] } } });
    assert.doesNotMatch(JSON.stringify(approved), new RegExp(VIDEO));
    assert.equal(approved.payload.executionResult.results[0].posted, false);
    assert.equal(approved.payload.executionResult.results[0].youtubeApprovalMismatch, youtubeApprovalMismatch);
    assert.equal(approved.payload.targets[0].accountAdapterMode, "mock");
    assert.equal(approved.payload.dryRunPreview.wouldPublish[0].accountAdapterMode, "mock");
  }
});

test("Duder reports the current release without a second historical private receipt", () => {
  const now = new Date();
  const entry = (id, state, source, artistId = "artist") => ({ id, artistId, note: id,
    targets: [{ id, enabled: true, platform: "youtube", externalPostId: VIDEO, youtubeSourceTargetId: source,
      youtubeReceipt: { ...receiptFor(privateVideo()), state } }],
    sendLogs: [{ id: id + "-log", artistId, targetId: id, platform: "youtube", adapterMode: "real",
      outcome: "private_upload", externalPostId: VIDEO, attemptedAt: now }] });
  const first = entry("Original copy", "private", null);
  const read = (artistId) => presentSocialStatus({ artistId: "artist", now,
    posts: [first, entry("New release", "public", first.id, artistId)] });
  assert.doesNotMatch(JSON.stringify(read("artist").panel), /Original copy/);
  assert.ok(read("artist").panel.lastConfirmedPost);
  assert.match(JSON.stringify(read("other").panel), /Original copy/);
  assert.equal(read("other").panel.lastConfirmedPost, null);
});

test("a generated upload title keeps whole Unicode characters", async () => {
  const p = provider();
  const caption = "a".repeat(99) + "🎸" + "ending";
  await p.adapter.publish({ ...await clip(), title: "", caption });
  assert.equal(p.state.insert.snippet.title, "a".repeat(99) + "🎸");
});

test("video bytes and credentials never go to a foreign resumable endpoint", async () => {
  const p = provider({ on: { "uploadType=resumable": () => json(200, {}, { location: "https://example.invalid/upload?upload_id=fake" }) } });
  const result = await p.adapter.publish(await clip());
  assert.equal(result.success, false);
  assert.ok(p.state.calls.every((url) => !url.includes("example.invalid")));
});

test("a new public video whose metadata changed is held for review", async () => {
  const p = provider({ on: { "/videos?part=snippet": (state) => { state.video.snippet.title = "Changed"; } } });
  const result = await p.adapter.publish({ ...await clip(), youtube: { visibility: "public" } });
  assert.equal(result.deliveryState, "unknown");
  assert.equal(result.youtube.approvalMismatch, true);
  assert.equal(result.externalPostUrl, undefined);
});
