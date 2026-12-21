import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const checklist = [
  ["goatcounter_hit", "GoatCounter hit check"],
  ["utm_capture", "UTM capture check"],
  ["bio_linktree_clickthrough", "Bio and Linktree click-through check"],
  ["baseline_refresh_gate", "Baseline refresh gate"]
].map(([id, title]) => ({
  id,
  title,
  status: "pending_verification",
  statusLabel: "Pending verification",
  detail: `${title} is still open. Nothing was fetched.`,
  owner: null
}));

function report(overrides = {}) {
  return {
    version: "prelaunch_analytics_v1",
    handoffDate: "2026-12-17",
    voiceKey: "stalemate",
    bandLabel: "Stalemate",
    marketingPriority: "equal",
    priorityNote: "Stalemate and Rad Dad have equal marketing priority.",
    goatcounter: { siteCode: "stalemate", canonicalUrl: "https://stalemate.band" },
    utmParameters: ["utm_source", "utm_medium", "utm_campaign", "utm_content"],
    utmConvention: {
      label: "Instagram bio via Linktree",
      href: "https://stalemate.band/?utm_source=instagram&utm_medium=bio&utm_campaign=sm_bio_linktree",
      utmSource: "instagram",
      utmMedium: "bio",
      utmCampaign: "sm_bio_linktree",
      utmContent: null
    },
    historicalBaselines: [],
    launchBaselines: [],
    readiness: [{
      id: "metricool",
      title: "Metricool connection",
      status: "completed",
      statusLabel: "Completed",
      detail: "Metricool is connected. Verified Dec 17, 2026.",
      owner: null
    }],
    checklist,
    otherBands: [{ voiceKey: "rad_dad", label: "Rad Dad", marketingPriority: "equal", siteCode: "raddad", canonicalUrl: "https://raddadband.com" }],
    launchReady: true,
    externalReads: false,
    externalWrites: false,
    publishes: false,
    notice: "BandDuder did not call GoatCounter.",
    ...overrides
  };
}

const rad = report({
  voiceKey: "rad_dad",
  bandLabel: "Rad Dad",
  goatcounter: { siteCode: "raddad", canonicalUrl: "https://raddadband.com" },
  utmConvention: null,
  launchReady: false,
  historicalBaselines: [
    { id: "facebook_followers", platform: "facebook", kind: "historical_prelaunch", label: "Facebook", count: 247, countLabel: "Followers", accountRef: "61581475409339", website: null, handoffDate: "2026-12-17", preserved: true },
    { id: "instagram_followers", platform: "instagram", kind: "historical_prelaunch", label: "Instagram", count: 516, countLabel: "Followers", accountRef: "@rad.dad.band", website: null, handoffDate: "2026-12-17", preserved: true },
    { id: "youtube_subscribers", platform: "youtube", kind: "historical_prelaunch", label: "YouTube", count: 15, countLabel: "Subscribers", accountRef: "@RadDadBand", website: null, handoffDate: "2026-12-17", preserved: true }
  ],
  launchBaselines: [{ platform: "facebook", kind: "launch_refresh", capturedAt: "2026-12-20T18:00:00.000Z", siteCode: null, followers: 999, subscribers: null, landingArrivals: null }],
  readiness: [{
    id: "instagram_website",
    title: "Instagram website link",
    status: "launch_blocking",
    statusLabel: "Launch blocking",
    detail: "The Instagram website link is not verified.",
    owner: "AWAITING TRAVIS"
  }],
  checklist: checklist.map((item) => item.id === "bio_linktree_clickthrough"
    ? { ...item, status: "launch_blocking", statusLabel: "Launch blocking", owner: "AWAITING TRAVIS", detail: "Instagram website link is AWAITING TRAVIS." }
    : item),
  otherBands: [{ voiceKey: "stalemate", label: "Stalemate", marketingPriority: "equal", siteCode: "stalemate", canonicalUrl: "https://stalemate.band" }]
});

function view(props) {
  const { PrelaunchAnalyticsView } = loadWebModule("../src/app/(app)/manager/prelaunch-analytics-card.tsx", {
    imports: {
      "@/lib/api": { scopedApiFetch: () => { throw new Error("the view does not fetch"); } },
      "@storyboard/ui": { SurfaceCard: "section" }
    }
  });
  return PrelaunchAnalyticsView(props);
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string")).join(" ");

test("the pre-launch card keeps both bands at equal priority and separates readiness", () => {
  const stale = view({ report: report(), error: null });
  const dad = view({ report: rad, error: null });
  assert.equal(elements(stale).find((node) => node.props?.["data-testid"] === "prelaunch-analytics").props["data-voice"], "stalemate");
  assert.equal(elements(dad).find((node) => node.props?.["data-testid"] === "prelaunch-analytics").props["data-voice"], "rad_dad");
  assert.match(text(stale), /equal marketing priority/);
  assert.match(text(stale), /site code stalemate/);
  assert.match(text(stale), /utm_source=instagram&utm_medium=bio&utm_campaign=sm_bio_linktree/);
  assert.match(text(stale), /GoatCounter hit check/);
  assert.match(text(stale), /Baseline refresh gate/);
  assert.match(text(stale), /Pending verification/);
  assert.doesNotMatch(text(stale), /AWAITING TRAVIS|247 followers|Launch blocking/);
  assert.match(text(dad), /site code raddad/);
  assert.match(text(dad), /247 followers/);
  assert.match(text(dad), /516 followers/);
  assert.match(text(dad), /15 subscribers/);
  assert.match(text(dad), /AWAITING TRAVIS/);
  assert.match(text(dad), /Launch blocking/);
  assert.match(text(dad), /Facebook launch baseline: 999 followers/);
  assert.match(text(dad), /No canonical UTM campaign/);
  assert.match(text(dad), /Equal priority: Stalemate \(stalemate\)/);
  assert.doesNotMatch(text(stale), /site code raddad for https:\/\/raddadband.com is on the Facebook/);
  const loading = view({ report: null, error: null });
  assert.match(text(loading), /Checking pre-launch analytics/);
  const failed = view({ report: null, error: "Pre-launch analytics did not load. Reload to try again." });
  assert.equal(elements(failed).find((node) => node.props?.role === "alert").props.children, "Pre-launch analytics did not load. Reload to try again.");
});

test("Manager renders the pre-launch card and the snapshot form can name a site code", () => {
  const page = readFileSync(new URL("../src/app/(app)/duder/page.tsx", import.meta.url), "utf8");
  assert.match(page, /SocialStatusLinkCard key=\{`\$\{activeArtistId\}-social`\} artistId=\{activeArtistId\}/);
  assert.doesNotMatch(page, /PrelaunchAnalyticsCard/);
  const { SocialWeeklyPlanView } = loadWebModule("../src/app/(app)/manager/social-weekly-plan-card.tsx", {
    imports: {
      "@/lib/api": { scopedApiFetch: () => { throw new Error("the view does not fetch"); } },
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "@storyboard/shared": { socialVoiceBadgeVariant: () => "neutral" }
    }
  });
  const tree = SocialWeeklyPlanView({
    plans: null,
    snapshots: { version: "social_analytics_snapshot_v1", artistId: "band-a", externalReads: false, notice: "Recorded locally.", emptyDetail: "No analytics snapshot is recorded for this band.", snapshots: [] },
    plansError: null,
    snapshotsError: null,
    canManage: true,
    saving: false,
    saveError: null,
    onDraft() {},
    snapshotDraft: {
      platform: "goatcounter",
      cadence: "baseline",
      periodStart: "",
      periodEnd: "",
      reach: "",
      views: "",
      followers: "",
      subscribers: "",
      landingArrivals: "",
      qualifyingPlays: "",
      spend: "",
      note: "",
      siteCode: "stalemate",
      baselineKind: "launch_refresh",
      utmSource: "instagram",
      utmMedium: "bio",
      utmCampaign: "sm_bio_linktree",
      utmContent: "",
      goatcounterHit: "",
      utmCapture: "",
      bioClickthrough: ""
    }
  });
  const form = text(elements(tree).find((node) => node.props?.["data-testid"] === "record-analytics-form"));
  assert.match(form, /GoatCounter site code/);
  assert.match(form, /utm_source/);
  assert.match(form, /utm_content/);
  assert.match(form, /Launch refresh/);
  assert.match(form, /does not call GoatCounter/);
});

test("unconfigured analytics hide pilot details even from an older server response", () => {
  const tree = view({ report: { ...report(), voiceKey: "unknown" }, error: null });
  assert.doesNotMatch(text(tree), /stalemate|rad[ _]?dad|travis|Dec 17/i);
  assert.match(text(tree), /No launch profile/);
});
