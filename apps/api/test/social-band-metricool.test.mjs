import "reflect-metadata";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { SocialBandService } = require("../dist/social/social-band.service.js");
const { SocialExecutionService } = require("../dist/social/social-execution.service.js");

function matchesWhere(row, where) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "socialMetadata" && value && typeof value === "object" && "path" in value) {
      let cur = row.socialMetadata;
      for (const segment of value.path) cur = cur && typeof cur === "object" ? cur[segment] : undefined;
      return cur === value.equals;
    }
    if (value && typeof value === "object" && "not" in value) return row[key] !== value.not;
    return row[key] === value;
  });
}

function select(row, fields) {
  if (!fields) return structuredClone(row);
  return Object.fromEntries(Object.keys(fields).map((key) => [key, structuredClone(row[key])]));
}

function harness() {
  const artists = new Map();
  const posts = new Map();
  const audits = [];
  const snapshots = [];
  const addArtist = (id, socialMetadata = null) => artists.set(id, { id, socialMetadata });
  const addPost = (id, artistId, overrides = {}) => posts.set(id, {
    id, artistId, status: "approved", metricoolPostId: null,
    targets: [], mediaAsset: null, approval: null, sendLogs: [], note: "note",
    voiceKey: "stalemate", createdAt: new Date(), ...overrides
  });

  const client = {
    artistMembership: { findUnique: async () => ({ role: "owner" }) },
    artist: {
      findUniqueOrThrow: async ({ where, select: fields }) => {
        const row = artists.get(where.id);
        if (!row) throw new Error(`artist ${where.id} not found`);
        return select(row, fields);
      },
      findFirst: async ({ where, select: fields }) => {
        const row = [...artists.values()].find((candidate) => matchesWhere(candidate, where));
        return row ? select(row, fields) : null;
      },
      update: async ({ where, data }) => {
        const row = artists.get(where.id);
        Object.assign(row, data);
        return structuredClone(row);
      }
    },
    socialPost: {
      findFirst: async ({ where }) => {
        const row = [...posts.values()].find((candidate) => matchesWhere(candidate, where));
        return row ? structuredClone(row) : null;
      },
      updateMany: async ({ where, data }) => {
        const row = posts.get(where.id);
        if (!row || !matchesWhere(row, where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }
    },
    socialPostTarget: {
      updateMany: async ({ where, data }) => {
        const target = posts.get(where.postId)?.targets.find((item) => matchesWhere(item, where));
        if (!target) return { count: 0 };
        Object.assign(target, data);
        return { count: 1 };
      }
    },
    socialAnalyticsSnapshot: {
      create: async ({ data }) => { snapshots.push(data); return data; }
    },
    auditEvent: { create: async ({ data }) => { audits.push(data); return data; } }
  };
  client.$transaction = async (callback) => callback(client);

  const execution = new SocialExecutionService({ client }, {}, { get: () => undefined }, { configured: () => false });
  const audit = { log: async (input) => client.auditEvent.create({ data: input }) };
  const service = new SocialBandService({ client }, audit, {}, {}, execution, {});
  const actor = { label: "owner@example.test", operatorId: "operator-1" };
  return { service, client, actor, addArtist, addPost, posts, artists, audits, snapshots };
}

test("saving a Metricool blog id rejects a duplicate already saved on another band", async () => {
  const { service, actor, addArtist, artists } = harness();
  addArtist("band-a", { metricool: { blogId: "7600605", verifiedAt: "2026-12-01T00:00:00.000Z", verifiedBy: "owner" } });
  addArtist("band-b", null);

  await assert.rejects(
    service.saveMetricool("band-b", { blogId: "7600605" }, actor),
    /That Metricool blog id is already saved for another band. Nothing was saved./
  );
  assert.equal(artists.get("band-b").socialMetadata, null, "the rejected save left band-b untouched");
});

test("re-saving the same blog id on the same band still succeeds", async () => {
  const { service, actor, addArtist } = harness();
  addArtist("band-a", { metricool: { blogId: "7600605", verifiedAt: "2026-12-01T00:00:00.000Z", verifiedBy: "owner" } });

  const result = await service.saveMetricool("band-a", { blogId: "7600605" }, actor);
  assert.equal(result.metricool.blogId, "7600605");
});

test("clearing a saved blog id never triggers the duplicate guard", async () => {
  const { service, actor, addArtist, artists } = harness();
  addArtist("band-a", { metricool: { blogId: "7600605", verifiedAt: "2026-12-01T00:00:00.000Z", verifiedBy: "owner" } });
  addArtist("band-b", { metricool: { blogId: "99", verifiedAt: "2026-12-01T00:00:00.000Z", verifiedBy: "owner" } });

  const result = await service.saveMetricool("band-b", { blogId: "" }, actor);
  assert.equal(result.metricool, null);
  assert.equal(artists.get("band-b").socialMetadata.metricool, undefined);
});

test("a free blog id saves normally when no other band has it", async () => {
  const { service, actor, addArtist } = harness();
  addArtist("band-a", null);
  addArtist("band-b", { metricool: { blogId: "99", verifiedAt: "2026-12-01T00:00:00.000Z", verifiedBy: "owner" } });

  const result = await service.saveMetricool("band-a", { blogId: "123456" }, actor);
  assert.equal(result.metricool.blogId, "123456");
});

test("sync accepts a blogId that matches the band's saved Metricool record", async () => {
  const { service, actor, addArtist, addPost, posts } = harness();
  addArtist("band-a", { metricool: { blogId: "7600605", verifiedAt: "2026-12-01T00:00:00.000Z", verifiedBy: "owner" } });
  addPost("post-1", "band-a");

  const result = await service.sync("band-a", "post-1", { metricoolPostId: "mc-1", blogId: "7600605" }, actor);
  assert.equal(result.metricoolPostId ?? posts.get("post-1").metricoolPostId, "mc-1");
  assert.equal(posts.get("post-1").status, "scheduled_in_metricool");
});

test("sync rejects a blogId that does not match the band's saved record, with no state change", async () => {
  const { service, actor, addArtist, addPost, posts } = harness();
  addArtist("band-a", { metricool: { blogId: "7600605", verifiedAt: "2026-12-01T00:00:00.000Z", verifiedBy: "owner" } });
  addPost("post-1", "band-a");

  await assert.rejects(
    service.sync("band-a", "post-1", { metricoolPostId: "mc-1", blogId: "999999" }, actor),
    /does not match/
  );
  assert.equal(posts.get("post-1").metricoolPostId, null, "no update was applied");
  assert.equal(posts.get("post-1").status, "approved", "status is unchanged");
});

test("sync rejects a blogId when the band has no saved Metricool record, with no state change", async () => {
  const { service, actor, addArtist, addPost, posts } = harness();
  addArtist("band-a", null);
  addPost("post-1", "band-a");

  await assert.rejects(
    service.sync("band-a", "post-1", { metricoolPostId: "mc-1", blogId: "7600605" }, actor),
    /Save a Metricool blog id/
  );
  assert.equal(posts.get("post-1").metricoolPostId, null);
});

test("sync with an omitted blogId behaves exactly as before", async () => {
  const { service, actor, addArtist, addPost, posts } = harness();
  addArtist("band-a", null);
  addPost("post-1", "band-a");

  const result = await service.sync("band-a", "post-1", { metricoolPostId: "mc-2" }, actor);
  assert.equal(posts.get("post-1").metricoolPostId, "mc-2");
  assert.equal(posts.get("post-1").status, "scheduled_in_metricool");
  assert.ok(result);
});

test("handoff matches current copy to the reviewed post and never exports a revision by mistake", async () => {
  const { service, actor, addArtist, addPost, posts, audits } = harness();
  addArtist("band-a", { metricool: { blogId: "123", verifiedAt: "2026-12-01T00:00:00.000Z", verifiedBy: "owner" } });
  const target = { platform: "facebook", enabled: true, caption: "Reviewed copy", tags: [] };
  const payload = { postId: "p", voiceKey: "stalemate", adapterMode: "mock", targets: [{ targetId: "t", ...target }] };
  addPost("p", "band-a", {
    approvalRequestId: "a", approval: {
      id: "a", artistId: "band-a", sourceKey: "social_post:p", actionType: "social_post_batch",
      approvedAt: new Date(), status: "approved", approvedSnapshot: { payload }
    },
    targets: [{ id: "t", ...target, account: null }]
  });
  const run = () => service.handoff("band-a", "p", {}, actor);
  const result = await run();
  assert.equal(result.info.text, target.caption);
  assert.equal(result.publishes, false);
  const post = posts.get("p");
  for (const change of [{ caption: "Edited" }, { title: "Edited" }, { tags: ["new"] }, { id: "new" }]) {
    post.targets[0] = { id: "t", ...target, account: null, ...change };
    await assert.rejects(run, /Review this post again/);
  }
  post.targets[0] = { id: "t", ...target, account: null };
  post.approval.approvedSnapshot = null;
  await assert.rejects(run, /Review this post again/);
  assert.equal(audits.length, 1);
});

test("the handoff parser reads approval data without a publisher and ignores only known delivery metadata", () => {
  const { parseSocialPostPayload } = require("../dist/social/social-post-payload.js");
  const record = {
    postId: "p", voiceKey: "stalemate", adapterMode: "mock",
    targets: [{ targetId: "t", platform: "facebook", enabled: true, caption: "Reviewed", tags: [] }]
  };
  const result = {
    ...record, dryRunPreview: "internal", executionResult: { id: "internal" },
    executionError: "internal", executionFailedAt: "2026-12-02"
  };
  assert.deepEqual(parseSocialPostPayload(result), parseSocialPostPayload(record));
  assert.equal(result.executionError, "internal");
  assert.throws(() => parseSocialPostPayload({ ...result, unsafeOverride: true }));
});

function youtubeFixture(release, extra = {}) {
  const h = harness();
  h.addArtist("band-a", { metricool: { blogId: "123", verifiedAt: "2026-12-01T00:00:00.000Z", verifiedBy: "owner" } });
  const target = { platform: "youtube", enabled: true, caption: "Room take", title: "Rehearsal", tags: [],
    ...(release && { youtubeRelease: release }) };
  const payload = { postId: "p", voiceKey: "stalemate", adapterMode: "mock", targets: [{ targetId: "t", ...target }] };
  h.addPost("p", "band-a", {
    approvalRequestId: "a", approval: {
      id: "a", artistId: "band-a", sourceKey: "social_post:p", actionType: "social_post_batch",
      approvedAt: new Date(), status: "approved", approvedSnapshot: { payload }
    },
    targets: [{ id: "t", postId: "p", ...target, status: "pending", account: null, externalPostId: null, ...extra }]
  });
  return { ...h, post: h.posts.get("p"),
    exportPost: () => h.service.handoff("band-a", "p", {}, h.actor),
    sync: () => h.service.sync("band-a", "p", { metricoolPostId: "ref" }, h.actor) };
}

test("Metricool cannot substitute a fresh private upload for a visibility change or a native send", async () => {
  for (const h of [
    youtubeFixture({ visibility: "private", sourceTargetId: "source" }),
    youtubeFixture({ visibility: "public" }),
    youtubeFixture({ visibility: "unlisted" }),
    youtubeFixture({ visibility: "schedule", local: "2040-12-23T17:00", timeZone: "America/Chicago" }),
    youtubeFixture(null, { status: "sending" }),
    youtubeFixture(null, { status: "unknown" }),
    youtubeFixture(null, { status: "private_upload", externalPostId: "synthetic" }),
    youtubeFixture(null, { youtubeReceipt: { state: "scheduled" } }),
    youtubeFixture(null, { youtubeSourceTargetId: "source" })
  ]) {
    const before = structuredClone(h.post);
    await assert.rejects(h.exportPost(), /Review this release in YouTube/);
    await assert.rejects(h.sync(), /Review this release in YouTube/);
    assert.deepEqual(h.post, before);
    assert.equal(h.audits.length, 0);
  }
  const lost = youtubeFixture();
  lost.post.sendLogs.push({ artistId: "band-a", targetId: "t", platform: "youtube", adapterMode: "real", outcome: "unknown" });
  await assert.rejects(lost.exportPost(), /Review this release in YouTube/);
  await assert.rejects(lost.sync(), /Review this release in YouTube/);
});

test("changing only the reviewed YouTube visibility invalidates Metricool export and sync", async () => {
  const h = youtubeFixture({ visibility: "public" });
  h.post.targets[0].youtubeRelease = { visibility: "private" };
  await assert.rejects(h.exportPost(), /Review this post again/);
  await assert.rejects(h.sync(), /Review this release in YouTube/);
  assert.equal(h.post.metricoolPostId, null);
});

test("Metricool still copies simulated private uploads and records a local reference without changing their IDs", async () => {
  const h = youtubeFixture({ visibility: "private" }, { status: "simulated", externalPostId: "mock-ref" });
  h.post.status = "simulated";
  h.post.approval.status = "executed";
  h.post.sendLogs.push({ artistId: "band-a", targetId: "t", platform: "youtube", adapterMode: "mock", outcome: "simulated" });
  const copy = await h.exportPost();
  assert.equal(copy.info.youtubeData.privacy, "private");
  assert.equal(copy.publishes, false);
  await h.sync();
  assert.equal(h.post.metricoolPostId, "ref");
  assert.equal(h.post.targets[0].externalPostId, "mock-ref");
});

test("an analytics-only sync leaves a scheduled YouTube release alone", async () => {
  const h = youtubeFixture({ visibility: "schedule", local: "2040-12-23T17:00", timeZone: "America/Chicago" },
    { status: "private_upload", externalPostId: "synthetic" });
  const before = structuredClone(h.post);
  await h.service.sync("band-a", "p", { analytics: { capturedAt: "2026-12-01T00:00:00.000Z", metrics: { views: 3 } } }, h.actor);
  assert.deepEqual(h.post, before);
  assert.equal(h.snapshots.length, 1);
});

test("a native send claiming the post during sync wins without its upload being overwritten", async () => {
  const h = youtubeFixture();
  const save = h.client.socialPost.updateMany;
  h.client.socialPost.updateMany = (input) => {
    h.post.status = "posting";
    h.post.targets[0].status = "sending";
    return save(input);
  };
  await assert.rejects(h.sync(), /post changed during sync/);
  assert.equal(h.post.status, "posting");
  assert.equal(h.post.metricoolPostId, null);
  assert.equal(h.post.targets[0].externalPostId, null);
  assert.equal(h.audits.length, 0);
});
