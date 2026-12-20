import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const shared = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../dist/index.js")).href);

test("live publishing needs both the server flag and the band opt-in, and Demo Band stays simulated", () => {
  const { effectiveSocialPublishMode } = shared;
  assert.equal(effectiveSocialPublishMode({ globalMode: "real", bandMode: "mock", name: "Stalemate" }), "mock");
  assert.equal(effectiveSocialPublishMode({ globalMode: "mock", bandMode: "real", name: "Stalemate" }), "mock");
  assert.equal(effectiveSocialPublishMode({ globalMode: "real", bandMode: "real", name: "Stalemate" }), "real");
  assert.equal(effectiveSocialPublishMode({ globalMode: "real", bandMode: "real", accountMode: "mock", name: "Stalemate" }), "mock");
  assert.equal(effectiveSocialPublishMode({ globalMode: "real", bandMode: "real", slug: "demo-band", name: "Demo Band" }), "mock");
  assert.equal(effectiveSocialPublishMode({ globalMode: "real", name: "Demo Band" }), "mock");
  assert.equal(effectiveSocialPublishMode({ globalMode: "real", name: "Stalemate" }), "mock");
  assert.equal(effectiveSocialPublishMode({ globalMode: "real", bandMode: undefined, name: "Stalemate" }), "mock");
});

test("the platform allowlist defaults to Facebook, Instagram, and YouTube", () => {
  assert.deepEqual(shared.parseEnabledSocialPlatforms(undefined), ["facebook", "instagram", "youtube"]);
  assert.deepEqual(shared.parseEnabledSocialPlatforms("instagram, facebook, tiktok, nope"), ["instagram", "facebook"]);
  assert.equal(shared.socialPlatformIsStored("tiktok"), true);
});

test("real publishing requires an https API origin", () => {
  assert.equal(shared.requireSocialApiUrl({ apiUrl: "http://localhost:4000", adapterMode: "mock" }), "http://localhost:4000");
  assert.throws(() => shared.requireSocialApiUrl({ apiUrl: "http://localhost:4000", adapterMode: "real" }), /https:\/\//);
  assert.equal(shared.requireSocialApiUrl({ apiUrl: "https://api.example/", adapterMode: "real" }), "https://api.example");
});

test("a saved voice wins and a missing profile is seeded from the band name", () => {
  const seeded = shared.resolveBandSocialVoice({ bandName: "Stalemate" });
  assert.equal(seeded.voiceKey, "stalemate");
  assert.equal(seeded.source, "seed");
  assert.match(seeded.toneDescription, /Dry/);
  const saved = shared.resolveBandSocialVoice({
    bandName: "Renamed Test Band",
    saved: { voiceKey: "stalemate", toneDescription: "Still dry.", confirmedFacts: ["Doors at seven."] }
  });
  assert.equal(saved.voiceKey, "stalemate");
  assert.equal(saved.accountVoiceKey, "unknown");
  assert.equal(saved.source, "saved");
  assert.equal(saved.toneDescription, "Still dry.");
  assert.deepEqual(saved.confirmedFacts, ["Doors at seven."]);
});

test("public media tokens expire and permanent tokens are rejected", () => {
  const now = Date.parse("2026-12-18T18:00:00.000Z");
  const token = shared.issueSocialMediaPublicToken("synthetic-secret", "asset-1", now, 3600);
  assert.equal(shared.verifySocialMediaPublicToken("synthetic-secret", "asset-1", token, now + 3599 * 1000), true);
  assert.equal(shared.verifySocialMediaPublicToken("synthetic-secret", "asset-1", token, now + 3601 * 1000), false);
  assert.equal(shared.verifySocialMediaPublicToken("synthetic-secret", "asset-1", "deadbeef", now), false);
  const tooLong = shared.issueSocialMediaPublicToken("synthetic-secret", "asset-1", now, 60 * 60 * 24);
  assert.equal(shared.verifySocialMediaPublicToken("synthetic-secret", "asset-1", tooLong, now), true);
  assert.equal(shared.clampSocialMediaTokenTtl(10), 3600);
  assert.equal(shared.clampSocialMediaTokenTtl(100000), 86400);
});

test("several Facebook Pages wait for an owner choice and one Page binds immediately", () => {
  const pages = [
    { id: "page-stalemate", name: "Stalemate", accessToken: "synthetic-one", instagramUsername: "stalemateband" },
    { id: "page-raddad", name: "Rad Dad", accessToken: "synthetic-two", instagramUsername: "raddad" }
  ];
  const plan = shared.planMetaPageBind(pages);
  assert.equal(plan.action, "pick");
  assert.deepEqual(plan.choices.map((row) => row.name), ["Stalemate", "Rad Dad"]);
  assert.equal(JSON.stringify(plan.choices).includes("synthetic"), false);
  assert.equal(shared.planMetaPageBind([pages[0]]).action, "bind");
  assert.equal(shared.planMetaPageBind([]).action, "none");
  assert.match(shared.socialConnectErrorMessage("connect_failed"), /Nothing was saved/);
  assert.match(shared.socialConnectedMessage("meta"), /Facebook and Instagram/);
});

test("an approved drop becomes a Metricool MCP payload without marking itself posted", () => {
  const handoff = shared.buildMetricoolHandoff({
    blogId: "7600605",
    publicationAt: new Date("2026-12-19T01:00:00.000Z"),
    timeZone: "America/Chicago",
    note: "Friday at the room.",
    mediaUrls: ["https://api.example/social/media/asset/public/token", "http://api.example/insecure.jpg", "not-a-url"],
    targets: [
      { platform: "facebook", enabled: true, caption: "Friday at the room.", mediaKind: "photo" },
      { platform: "instagram", enabled: true, caption: "Friday. Nine-ish.", mediaKind: "photo" },
      { platform: "youtube", enabled: true, caption: "Friday at the room.", title: "Friday", tags: ["live"], mediaKind: "video" },
      { platform: "tiktok", enabled: true, caption: "Skip me." }
    ]
  });
  assert.equal(handoff.publishes, false);
  assert.equal(handoff.autoPublish, false);
  assert.equal(handoff.payload.blogId, "7600605");
  assert.equal(handoff.info.autoPublish, false);
  assert.deepEqual(handoff.info.providers.map((row) => row.network), ["facebook", "instagram", "youtube"]);
  assert.equal(handoff.info.youtubeData.madeForKids, false);
  assert.equal(handoff.info.youtubeData.title, "Friday");
  assert.equal(handoff.bundles.length, 3);
  assert.deepEqual(handoff.info.media, ["https://api.example/social/media/asset/public/token"], "http and invalid media URLs are dropped, https media is kept");
  assert.equal(shared.metricoolCreateScheduledPostSchema.parse(handoff.payload).blogId, "7600605");
  const record = shared.readMetricoolBandRecord({ metricool: { blogId: "7600605", verifiedAt: "2026-12-18T17:00:00.000Z", verifiedBy: "owner@example.test" } });
  assert.equal(record.blogId, "7600605");
  assert.equal(shared.readMetricoolBandRecord({}), null);
  assert.equal(shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1" }).metricoolPostId, "mc-1");
  assert.throws(() => shared.metricoolSyncSchema.parse({}), /Metricool post id|analytics/);
});

test("the Metricool sync schema accepts an optional blogId and rejects a malformed one, without requiring it", () => {
  assert.equal(shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1", blogId: "7600605" }).blogId, "7600605");
  assert.equal(shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1" }).blogId, undefined);
  assert.throws(() => shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1", blogId: "not-digits" }));
  assert.throws(() => shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1", blogId: "" }));
  assert.throws(() => shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1", blogId: "1".repeat(21) }));
});
