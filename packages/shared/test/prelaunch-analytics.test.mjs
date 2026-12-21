import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const {
  PRELAUNCH_BLOCKER_OWNER,
  PRELAUNCH_CHECKLIST_IDS,
  PRELAUNCH_HANDOFF_DATE,
  bindPrelaunchSnapshot,
  buildPrelaunchAnalyticsReport,
  listPrelaunchBands,
  matchesStalemateLinktreeUtm,
  parseSocialAnalyticsSnapshot,
  readUtmAttribution,
  PrelaunchAnalyticsInputError
} = shared;

const source = readFileSync(new URL("../src/prelaunch-analytics.ts", import.meta.url), "utf8");
const live = "https://stalemate.band/?utm_source=instagram&utm_medium=bio&utm_campaign=sm_bio_linktree";

test("Stalemate and Rad Dad share one marketing priority and their own GoatCounter codes", () => {
  const bands = listPrelaunchBands();
  assert.deepEqual(bands.map((band) => band.marketingPriority), ["equal", "equal"]);
  assert.deepEqual(bands.map((band) => band.siteCode), ["stalemate", "raddad"]);
  assert.equal(bands[0].canonicalUrl, "https://stalemate.band");
  assert.equal(bands[1].canonicalUrl, "https://raddadband.com");
  assert.equal(bands[0].voiceKey, "stalemate");
  assert.equal(bands[1].voiceKey, "rad_dad");
  assert.doesNotMatch(source, /\bfetch\s*\(|axios|https\.request|net\.connect/);
});

test("the verified Stalemate Linktree URL is the canonical UTM convention", () => {
  const read = readUtmAttribution(live);
  assert.equal(read.matchesLiveStalemateUrl, true);
  assert.equal(read.matchesStalemateLinktree, true);
  assert.deepEqual([read.utmSource, read.utmMedium, read.utmCampaign, read.utmContent], ["instagram", "bio", "sm_bio_linktree", null]);
  const extra = readUtmAttribution(`${live}&utm_content=story&fbclid=abc`);
  assert.equal(extra.utmContent, "story");
  assert.equal(extra.matchesStalemateLinktree, false);
  assert.equal(matchesStalemateLinktreeUtm({ utmSource: "instagram", utmMedium: "bio", utmCampaign: "sm_bio_linktree" }), true);
  const query = readUtmAttribution("utm_source=instagram&utm_medium=bio&utm_campaign=sm_bio_linktree");
  assert.equal(query.matchesStalemateLinktree, true);
  assert.equal(query.matchesLiveStalemateUrl, false);
  const otherHost = readUtmAttribution("https://example.test/?utm_source=instagram&utm_medium=bio&utm_campaign=sm_bio_linktree");
  assert.equal(otherHost.matchesLiveStalemateUrl, false);
  assert.throws(() => readUtmAttribution(`${live}&access_token=${"a".repeat(32)}`), PrelaunchAnalyticsInputError);
  assert.throws(() => readUtmAttribution("javascript:alert(1)"), PrelaunchAnalyticsInputError);
});

test("Dec 17 readiness keeps the bands apart and names Travis blockers exactly", () => {
  const savedMetricool = { blogId: "7600605", verifiedAt: "2026-12-18T17:00:00.000Z", verifiedBy: "owner@example.test" };
  const stalemate = buildPrelaunchAnalyticsReport({ voiceKey: "stalemate", metricool: savedMetricool });
  const rad = buildPrelaunchAnalyticsReport({ voiceKey: "rad_dad" });
  const unknown = buildPrelaunchAnalyticsReport({ voiceKey: "unknown" });
  assert.equal(stalemate.handoffDate, PRELAUNCH_HANDOFF_DATE);
  assert.equal(stalemate.launchReady, true);
  assert.equal(stalemate.externalReads, false);
  assert.equal(stalemate.externalWrites, false);
  assert.equal(stalemate.publishes, false);
  assert.equal(stalemate.goatcounter.siteCode, "stalemate");
  assert.equal(stalemate.utmConvention.href, live);
  assert.deepEqual(stalemate.checklist.map((item) => item.id), [...PRELAUNCH_CHECKLIST_IDS]);
  assert.equal(stalemate.readiness.every((item) => item.status === "completed"), true);
  assert.match(stalemate.readiness.find((item) => item.id === "metricool").detail, /7600605/);
  const unsaved = buildPrelaunchAnalyticsReport({ voiceKey: "stalemate" });
  assert.equal(unsaved.launchReady, false);
  assert.equal(unsaved.readiness.find((item) => item.id === "metricool").status, "launch_blocking");
  assert.match(unsaved.readiness.find((item) => item.id === "metricool").detail, /No Metricool blog is saved/);
  assert.equal(JSON.stringify(stalemate).includes(PRELAUNCH_BLOCKER_OWNER), false);
  assert.deepEqual(stalemate.otherBands.map((band) => band.siteCode), ["raddad"]);
  assert.equal(JSON.stringify(stalemate.otherBands).includes("launch_blocking"), false);

  assert.equal(rad.launchReady, false);
  assert.equal(rad.marketingPriority, "equal");
  assert.equal(rad.utmConvention, null);
  assert.equal(rad.historicalBaselines.find((row) => row.platform === "facebook").count, 247);
  assert.equal(rad.historicalBaselines.find((row) => row.platform === "instagram").count, 516);
  assert.equal(rad.historicalBaselines.find((row) => row.platform === "youtube").count, 15);
  assert.equal(rad.historicalBaselines.find((row) => row.platform === "website").website, "https://raddadband.com");
  const blocking = rad.readiness.filter((item) => item.status === "launch_blocking");
  assert.deepEqual(blocking.map((item) => item.id), ["instagram_website", "facebook_instagram_admin", "facebook_instagram_link", "metricool"]);
  assert.equal(blocking.every((item) => item.owner === PRELAUNCH_BLOCKER_OWNER), true);
  assert.equal(rad.checklist.find((item) => item.id === "bio_linktree_clickthrough").status, "launch_blocking");
  assert.equal(rad.checklist.find((item) => item.id === "goatcounter_hit").status, "pending_verification");
  assert.equal(unknown.goatcounter, null);
  assert.equal(unknown.launchReady, false);
  assert.equal(unknown.readiness.some((item) => item.owner === PRELAUNCH_BLOCKER_OWNER), false);
  assert.equal(unknown.historicalBaselines.length, 0);
});

test("a launch refresh sits beside the historical counts and does not replace them", () => {
  const before = buildPrelaunchAnalyticsReport({ voiceKey: "rad_dad" });
  before.historicalBaselines[0].count = 1;
  const refreshed = buildPrelaunchAnalyticsReport({
    voiceKey: "rad_dad",
    snapshots: [
      { platform: "facebook", capturedAt: "2026-12-20T18:00:00.000Z", metrics: { cadence: "baseline", baselineKind: "launch_refresh", followers: 999 } },
      { platform: "instagram", capturedAt: "2026-12-20T18:00:00.000Z", metrics: { cadence: "baseline", baselineKind: "launch_refresh", followers: 600 } },
      { platform: "youtube", capturedAt: "2026-12-20T18:00:00.000Z", metrics: { cadence: "baseline", baselineKind: "launch_refresh", subscribers: 20 } },
      { platform: "facebook", capturedAt: "2026-12-18T18:00:00.000Z", metrics: { cadence: "baseline", baselineKind: "launch_refresh", followers: 100 } }
    ]
  });
  assert.equal(refreshed.historicalBaselines.find((row) => row.platform === "facebook").count, 247);
  assert.equal(refreshed.historicalBaselines.find((row) => row.platform === "instagram").count, 516);
  assert.equal(refreshed.historicalBaselines.find((row) => row.platform === "youtube").count, 15);
  assert.equal(refreshed.launchBaselines.find((row) => row.platform === "facebook").followers, 999);
  assert.equal(refreshed.checklist.find((item) => item.id === "baseline_refresh_gate").status, "completed");
  assert.equal(before.checklist.find((item) => item.id === "baseline_refresh_gate").status, "pending_verification");
  const partial = buildPrelaunchAnalyticsReport({
    voiceKey: "rad_dad",
    snapshots: [{ platform: "facebook", capturedAt: "2026-12-20T18:00:00.000Z", metrics: { baselineKind: "launch_refresh", followers: 300 } }]
  });
  assert.match(partial.checklist.find((item) => item.id === "baseline_refresh_gate").detail, /Instagram, YouTube/);
  assert.equal(partial.historicalBaselines.find((row) => row.platform === "facebook").count, 247);
});

test("local validation checks update the checklist and do not clear a Travis blocker", () => {
  const passed = buildPrelaunchAnalyticsReport({
    voiceKey: "stalemate",
    snapshots: [{
      platform: "goatcounter",
      capturedAt: "2026-12-20T18:00:00.000Z",
      metrics: { siteCode: "stalemate", goatcounterHit: "pass", utmCapture: "pass", bioClickthrough: "fail", cadence: "weekly" }
    }]
  });
  assert.equal(passed.checklist.find((item) => item.id === "goatcounter_hit").status, "completed");
  assert.equal(passed.checklist.find((item) => item.id === "utm_capture").status, "completed");
  assert.equal(passed.checklist.find((item) => item.id === "bio_linktree_clickthrough").status, "pending_verification");
  assert.match(passed.checklist.find((item) => item.id === "bio_linktree_clickthrough").detail, /failed/);
  const blocked = buildPrelaunchAnalyticsReport({
    voiceKey: "rad_dad",
    snapshots: [{ platform: "goatcounter", capturedAt: "2026-12-20T18:00:00.000Z", metrics: { bioClickthrough: "pass", goatcounterHit: "pass" } }]
  });
  assert.equal(blocked.checklist.find((item) => item.id === "bio_linktree_clickthrough").status, "launch_blocking");
  assert.equal(blocked.checklist.find((item) => item.id === "bio_linktree_clickthrough").owner, PRELAUNCH_BLOCKER_OWNER);
  assert.equal(blocked.checklist.find((item) => item.id === "goatcounter_hit").status, "completed");
  assert.equal(blocked.launchReady, false);
});

test("site codes stay on the owning band and historical counts cannot be rewritten", () => {
  const capturedAt = new Date("2026-12-17T18:00:00.000Z");
  const filled = bindPrelaunchSnapshot({
    platform: "goatcounter",
    capturedAt,
    metrics: { cadence: "weekly", landingArrivals: 4 }
  }, "stalemate");
  assert.equal(filled.metrics.siteCode, "stalemate");
  assert.throws(() => bindPrelaunchSnapshot({
    platform: "goatcounter",
    capturedAt,
    metrics: { cadence: "weekly", landingArrivals: 4, siteCode: "raddad" }
  }, "stalemate"), /other band/);
  assert.throws(() => bindPrelaunchSnapshot({
    platform: "goatcounter",
    capturedAt,
    metrics: { cadence: "weekly", landingArrivals: 4, siteCode: "stalemate" }
  }, "unknown"), /Save a Stalemate or Rad Dad voice/);
  assert.throws(() => bindPrelaunchSnapshot({
    platform: "facebook",
    capturedAt,
    metrics: { cadence: "baseline", baselineKind: "historical_prelaunch", followers: 248 }
  }, "rad_dad"), /247 followers/);
  const exact = bindPrelaunchSnapshot({
    platform: "facebook",
    capturedAt,
    metrics: { cadence: "baseline", baselineKind: "historical_prelaunch", followers: 247 }
  }, "rad_dad");
  assert.equal(exact.metrics.followers, 247);
  assert.throws(() => bindPrelaunchSnapshot({
    platform: "facebook",
    capturedAt,
    metrics: { cadence: "baseline", baselineKind: "historical_prelaunch", followers: 10 }
  }, "stalemate"), /no Dec 17 historical baseline/);
  const weekly = parseSocialAnalyticsSnapshot({
    platform: "goatcounter",
    cadence: "weekly",
    periodStart: "2026-12-14",
    periodEnd: "2026-12-20",
    landingArrivals: 40
  }, capturedAt);
  assert.equal(weekly.metrics.siteCode, undefined);
  assert.throws(() => parseSocialAnalyticsSnapshot({
    platform: "goatcounter",
    cadence: "weekly",
    periodStart: "2026-12-14",
    periodEnd: "2026-12-20",
    landingArrivals: 1,
    baselineKind: "launch_refresh"
  }, capturedAt), /cannot be a historical or launch baseline/);
  assert.throws(() => parseSocialAnalyticsSnapshot({
    platform: "facebook",
    cadence: "baseline",
    followers: 1,
    siteCode: "stalemate"
  }, capturedAt), /only stored on a GoatCounter snapshot/);
  const attributed = parseSocialAnalyticsSnapshot({
    platform: "goatcounter",
    cadence: "baseline",
    siteCode: "stalemate",
    baselineKind: "launch_refresh",
    utmSource: "instagram",
    utmMedium: "bio",
    utmCampaign: "sm_bio_linktree",
    landingArrivals: 2,
    goatcounterHit: "pass"
  }, capturedAt);
  assert.equal(attributed.metrics.utmCampaign, "sm_bio_linktree");
  assert.equal(attributed.metrics.goatcounterHit, "pass");
  assert.throws(() => parseSocialAnalyticsSnapshot({
    platform: "goatcounter",
    cadence: "baseline",
    landingArrivals: 1,
    utmSource: "instagram"
  }, capturedAt), /source, medium, and campaign/);
});

test("unconfigured Social analytics never inherit another band's launch handoff", () => {
  const report = buildPrelaunchAnalyticsReport({ voiceKey: "unknown" });
  assert.doesNotMatch(JSON.stringify(report), /stalemate|rad[ _]?dad|travis/i);
  assert.equal(report.otherBands.length, 0);
  assert.equal(report.launchReady, false);
  assert.equal(report.externalReads, false);
});
