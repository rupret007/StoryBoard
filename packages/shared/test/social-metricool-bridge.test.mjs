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

test("an approved drop with one shared caption becomes a single Metricool MCP payload without marking itself posted", () => {
  const handoff = shared.buildMetricoolHandoff({
    blogId: "7600605",
    publicationAt: new Date("2026-12-19T01:00:00.000Z"),
    timeZone: "America/Chicago",
    mediaUrls: ["https://api.example/social/media/asset/public/token", "http://api.example/insecure.jpg", "not-a-url"],
    targets: [
      { platform: "facebook", enabled: true, caption: "Friday at the room.", mediaKind: "photo" },
      { platform: "instagram", enabled: true, caption: "Friday at the room.", mediaKind: "photo" },
      { platform: "youtube", enabled: true, caption: "Friday at the room.", title: "Friday", tags: ["live"], mediaKind: "video" },
      { platform: "tiktok", enabled: true, caption: "Skip me." }
    ]
  });
  assert.equal(handoff.compatible, true);
  assert.equal(handoff.publishes, false);
  assert.equal(handoff.autoPublish, false);
  assert.equal(handoff.payload.blogId, "7600605");
  assert.equal(handoff.info.autoPublish, false);
  assert.deepEqual(handoff.info.providers.map((row) => row.network), ["facebook", "instagram", "youtube"]);
  assert.equal(handoff.info.youtubeData.madeForKids, false);
  assert.equal(handoff.info.youtubeData.title, "Friday");
  const youtube = handoff.bundles.find(row => row.network === "YouTube");
  assert.equal(youtube.youtubeData.privacy, "private");
  assert.deepEqual(youtube.youtubeData.tags, ["live"]);
  assert.deepEqual(handoff.info.youtubeData, youtube.youtubeData);
  assert.deepEqual(JSON.parse(handoff.payload.info).youtubeData, youtube.youtubeData);
  for (const privacy of ["unlisted", "public"]) {
    assert.equal(shared.metricoolYoutubeDataSchema.safeParse({ ...youtube.youtubeData, privacy }).success, false);
  }
  assert.equal(handoff.bundles.length, 3);
  assert.deepEqual(handoff.info.media, ["https://api.example/social/media/asset/public/token"], "http and invalid media URLs are dropped, https media is kept");
  assert.equal(shared.metricoolCreateScheduledPostSchema.parse(handoff.payload).blogId, "7600605");
  const record = shared.readMetricoolBandRecord({ metricool: { blogId: "7600605", verifiedAt: "2026-12-18T17:00:00.000Z", verifiedBy: "owner@example.test" } });
  assert.equal(record.blogId, "7600605");
  assert.equal(shared.readMetricoolBandRecord({}), null);
  assert.equal(shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1" }).metricoolPostId, "mc-1");
  assert.throws(() => shared.metricoolSyncSchema.parse({}), /Metricool post id|analytics/);
});

test("distinct approved captions per network never collapse into one shared payload", () => {
  const handoff = shared.buildMetricoolHandoff({
    blogId: "7600605",
    publicationAt: new Date("2026-12-19T01:00:00.000Z"),
    timeZone: "America/Chicago",
    targets: [
      { platform: "facebook", enabled: true, caption: "Friday at the room.", mediaKind: "photo" },
      { platform: "instagram", enabled: true, caption: "Friday. Nine-ish.", mediaKind: "photo" },
      { platform: "youtube", enabled: true, caption: "Watch Friday's set.", title: "Friday", tags: ["live", "rock band"], mediaKind: "video" }
    ]
  });
  assert.equal(handoff.compatible, false);
  assert.equal(handoff.publishes, false);
  assert.equal(handoff.autoPublish, false);
  assert.equal("payload" in handoff, false, "no ambiguous executable payload is offered when copy differs");
  assert.equal("info" in handoff, false);
  assert.deepEqual(handoff.bundles.map((row) => [row.network, row.text]), [
    ["Facebook", "Friday at the room."],
    ["Instagram", "Friday. Nine-ish."],
    ["YouTube", "Watch Friday's set."]
  ]);
  const [fb, ig, yt] = handoff.bundles;
  assert.equal(fb.youtubeData, undefined);
  assert.equal(ig.youtubeData, undefined);
  assert.equal(yt.youtubeData.privacy, "private");
  assert.equal(yt.youtubeData.title, yt.title);
  assert.deepEqual(yt.youtubeData.tags, ["live", "rock band"]);
  assert.match(handoff.notice, /different approved captions/);
  assert.match(handoff.notice, /by hand/);
});

test("a blank enabled caption is rejected with an actionable error and never falls back to the private note", () => {
  assert.throws(
    () => shared.buildMetricoolHandoff({
      blogId: "7600605",
      publicationAt: new Date("2026-12-19T01:00:00.000Z"),
      timeZone: "America/Chicago",
      targets: [
        { platform: "facebook", enabled: true, caption: "   " },
        { platform: "instagram", enabled: true, caption: "Friday at the room." }
      ]
    }),
    /Facebook has no approved caption/
  );
});

test("a blank YouTube caption is rejected before a title could be generated from it", () => {
  assert.throws(
    () => shared.buildMetricoolHandoff({
      blogId: "7600605",
      publicationAt: new Date("2026-12-19T01:00:00.000Z"),
      timeZone: "America/Chicago",
      targets: [
        { platform: "youtube", enabled: true, caption: "", mediaKind: "video" }
      ]
    }),
    /YouTube has no approved caption/
  );
});

test("two enabled targets for the same platform are rejected instead of silently dropping one", () => {
  assert.throws(
    () => shared.buildMetricoolHandoff({
      blogId: "7600605",
      publicationAt: new Date("2026-12-19T01:00:00.000Z"),
      timeZone: "America/Chicago",
      targets: [
        { platform: "instagram", enabled: true, caption: "First copy." },
        { platform: "instagram", enabled: true, caption: "Second copy." }
      ]
    }),
    /two enabled Instagram targets/
  );
});

test("an oversize caption is rejected with an actionable error instead of being silently truncated", () => {
  const longCaption = "x".repeat(5001);
  assert.throws(
    () => shared.buildMetricoolHandoff({
      blogId: "7600605",
      publicationAt: new Date("2026-12-19T01:00:00.000Z"),
      timeZone: "America/Chicago",
      targets: [{ platform: "facebook", enabled: true, caption: longCaption }]
    }),
    /Facebook's caption is 5001 characters.*5000 character limit/
  );
});

test("an oversize YouTube title is rejected with an actionable error instead of being silently truncated", () => {
  assert.throws(
    () => shared.buildMetricoolHandoff({
      blogId: "7600605",
      publicationAt: new Date("2026-12-19T01:00:00.000Z"),
      timeZone: "America/Chicago",
      targets: [{ platform: "youtube", enabled: true, caption: "Short.", title: "y".repeat(101), mediaKind: "video" }]
    }),
    /YouTube title is 101 characters.*100 character limit/
  );
  // No explicit title: a caption longer than the title limit must not be silently truncated either.
  assert.throws(
    () => shared.buildMetricoolHandoff({
      blogId: "7600605",
      publicationAt: new Date("2026-12-19T01:00:00.000Z"),
      timeZone: "America/Chicago",
      targets: [{ platform: "youtube", enabled: true, caption: "z".repeat(101), mediaKind: "video" }]
    }),
    /YouTube title is 101 characters.*100 character limit/
  );
});

test("the Metricool sync schema accepts an optional blogId and rejects a malformed one, without requiring it", () => {
  assert.equal(shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1", blogId: "7600605" }).blogId, "7600605");
  assert.equal(shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1" }).blogId, undefined);
  assert.throws(() => shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1", blogId: "not-digits" }));
  assert.throws(() => shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1", blogId: "" }));
  assert.throws(() => shared.metricoolSyncSchema.parse({ metricoolPostId: "mc-1", blogId: "1".repeat(21) }));
});

test("handoff retains the exact approved whitespace and never trims two variants into one", () => {
  const variants = ["Line one\n", "Line one"];
  const result = shared.buildMetricoolHandoff({
    blogId: "123", publicationAt: new Date("2027-01-01T20:00:00Z"), timeZone: "America/Chicago",
    targets: ["facebook", "instagram"].map((platform, i) => ({ platform, enabled: true, caption: variants[i] }))
  });
  assert.equal(result.compatible, false);
  assert.deepEqual(result.bundles.map(row => row.text), variants);
});

test("YouTube metadata is retained exactly or held before export, never clipped", () => {
  const build = tags => shared.buildMetricoolHandoff({
    blogId: "123", publicationAt: new Date("2027-01-01T20:00:00Z"), timeZone: "America/Chicago",
    targets: [{ platform: "youtube", enabled: true, caption: "Live set", title: "Live set  ", tags }]
  });
  const result = build(["music"]);
  assert.equal(result.info.youtubeData.title, "Live set  ");
  assert.deepEqual(result.info.youtubeData.tags, ["music"]);
  assert.throws(() => build(Array(9).fill("music")), /Review the YouTube tags/);
  assert.throws(() => build(["   "]), /Review the YouTube tags/);
});
