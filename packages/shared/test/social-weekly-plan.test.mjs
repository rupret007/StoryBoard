import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);
const {
  bandAddDays,
  bandInstantDay,
  buildSocialWeeklyPlan,
  presentSocialAnalyticsMetrics,
  presentStoredAnalyticsSnapshot,
  presentStoredWeeklyPlan,
  showPromotionDeadline,
  socialVoiceNote,
  socialWeekForInstant,
  SocialWeeklyPlanInputError
} = shared;

const now = new Date("2026-12-17T18:00:00.000Z");
const zone = "America/Chicago";
const week = socialWeekForInstant(now, zone);
const showDay = bandAddDays(week.weekStart, 5);
const showStart = new Date(`${bandAddDays(showDay, 1)}T02:00:00.000Z`);
const laterDay = bandAddDays(week.weekStart, 26);
const laterStart = new Date(`${bandAddDays(laterDay, 1)}T02:00:00.000Z`);
const token = "a".repeat(32);

function show(overrides = {}) {
  return {
    id: "show-a",
    artistId: "band-a",
    type: "gig",
    status: "confirmed",
    title: "Example Hall",
    startsAt: showStart,
    timezone: zone,
    locationName: "Example Hall",
    ...overrides
  };
}

test("the Monday week follows the band clock, not UTC", () => {
  assert.equal(bandInstantDay(showStart, zone, zone), showDay);
  assert.equal(week.weekStart, "2026-12-14");
  assert.equal(week.weekEnd, "2026-12-20");
  assert.equal(socialWeekForInstant(new Date("2026-12-21T05:30:00.000Z"), zone).weekStart, "2026-12-14");
  assert.equal(socialWeekForInstant(new Date("2026-12-21T06:00:00.000Z"), zone).weekStart, "2026-12-21");
});

test("a draft uses confirmed shows and ready media, and keeps the two voices apart", () => {
  const shows = [
    show(),
    show({ id: "show-later", startsAt: laterStart, title: "Later Room", locationName: "Later Room" }),
    show({ id: "show-hold", status: "hold", title: "Held Room" }),
    show({ id: "show-cancelled", status: "cancelled", title: "Cancelled Room" }),
    show({ id: "show-rehearsal", type: "rehearsal", title: "Rehearsal Room" }),
    show({ id: "show-b", artistId: "band-b", title: "Private Room", locationName: "Private Room" })
  ];
  const assets = [
    { id: "asset-a", artistId: "band-a", filename: "stage-check", kind: "photo", uploadStatus: "ready", publicUrl: `https://cdn.example/public/${token}` },
    { id: "asset-uploading", artistId: "band-a", filename: "still-uploading", kind: "photo", uploadStatus: "uploading", publicUrl: "https://cdn.example/a.jpg" },
    { id: "asset-b", artistId: "band-b", filename: "other-band", kind: "video", uploadStatus: "ready", publicUrl: "https://cdn.example/b.jpg" }
  ];
  const stale = buildSocialWeeklyPlan({
    artistId: "band-a", now, voiceKey: "stalemate", timeZone: zone, shows, assets, undatedConfirmedShows: 1
  });
  const rad = buildSocialWeeklyPlan({
    artistId: "band-a", now, voiceKey: "rad_dad", timeZone: zone, shows, assets
  });
  const neutral = buildSocialWeeklyPlan({
    artistId: "band-a", now, voiceKey: "unknown", timeZone: zone, shows, assets
  });
  assert.equal(stale.publishes, false);
  assert.equal(stale.externalWrites, false);
  assert.equal(stale.weekStart, week.weekStart);
  assert.equal(stale.source.confirmedShowCount, 2);
  assert.equal(stale.source.assetCount, 1);
  assert.equal(stale.source.undatedConfirmedShows, 1);
  const due = new Set(stale.items.filter((item) => item.eventId === "show-a").map((item) => item.dueOn));
  assert.ok(due.has(showPromotionDeadline(showDay, "day-of")));
  assert.ok(due.has(showPromotionDeadline(showDay, "thank")));
  assert.equal(stale.items.some((item) => item.eventId === "show-later" && item.step === "announce"), true);
  const text = JSON.stringify(stale);
  assert.doesNotMatch(text, /Private Room|Held Room|Cancelled Room|Rehearsal Room|still-uploading|other-band|storageKey|access_token|https:\/\//);
  assert.doesNotMatch(text, new RegExp(token));
  assert.match(stale.items.find((item) => item.kind === "filler").idea, /An idea for later, not a post/);
  assert.match(rad.items.map((item) => item.idea).join("\n"), /sing along|singalong/);
  assert.notEqual(stale.items.find((item) => item.kind === "promo_arc").idea, rad.items.find((item) => item.kind === "promo_arc").idea);
  assert.equal(socialVoiceNote("stalemate"), "Dry and direct. No hype.");
  assert.equal(socialVoiceNote("rad_dad"), "Crowd-first and energetic.");
  assert.equal(shared.socialVoiceBadgeVariant("stalemate"), "violet");
  assert.equal(shared.socialVoiceBadgeVariant("rad_dad"), "warning");
  assert.equal(shared.socialVoiceBadgeVariant("unknown"), "neutral");
  assert.match(neutral.items[0].idea, /the show at /);
  assert.doesNotMatch(neutral.items.map((item) => item.idea).join(" "), /singalong|Playing /);
  for (const item of stale.items) {
    assert.equal(item.publishes, false);
    assert.equal(item.idea.includes("!"), false);
  }
});

test("a week that is not a Monday or is outside the window is refused", () => {
  assert.throws(() => buildSocialWeeklyPlan({
    artistId: "band-a", now, voiceKey: "stalemate", timeZone: zone, weekStart: "2026-12-15", shows: [], assets: []
  }), SocialWeeklyPlanInputError);
  assert.throws(() => buildSocialWeeklyPlan({
    artistId: "band-a", now, voiceKey: "stalemate", timeZone: zone, weekStart: "2026-12-07", shows: [], assets: []
  }), SocialWeeklyPlanInputError);
});

test("stored plans and snapshots drop secrets, paths, and bearer URLs", () => {
  const plan = presentStoredWeeklyPlan({
    id: "plan-1",
    artistId: "band-a",
    weekStart: new Date("2026-12-14T12:00:00.000Z"),
    status: "drafted",
    items: {
      version: "social_weekly_plan_v1",
      voiceKey: "stalemate",
      timeZone: zone,
      items: [
        {
          id: "show-a:day-of",
          kind: "promo_arc",
          step: "day-of",
          title: "Day of",
          detail: "Draft only.",
          idea: `See https://evil.example/${token} and access_token=secret`,
          eventId: "show-a",
          assetId: null,
          dueOn: "2026-12-19",
          href: "/operations/events/show-a/promotion?step=day-of#day-of",
          publishes: false,
          storageKey: "data/social-media/secret-file",
          publicUrl: `https://cdn.example/public/${token}`
        },
        {
          id: "asset:asset-a",
          kind: "filler",
          step: null,
          title: "Saved photo",
          detail: "From saved media. Draft only.",
          idea: "Saved photo \"stage-check\". An idea for later, not a post.",
          eventId: null,
          assetId: "asset-a",
          dueOn: null,
          href: "/social",
          publishes: false
        }
      ]
    }
  });
  const body = JSON.stringify(plan);
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].kind, "filler");
  assert.doesNotMatch(body, /evil\.example|access_token|storageKey|secret-file|publicUrl/);
  assert.doesNotMatch(body, new RegExp(token));

  const metrics = presentSocialAnalyticsMetrics({
    impressions: 12,
    followerChange: -2,
    access_token: token,
    note: `Bearer ${token}`,
    nested: { refresh_token: "nope" },
    watchTimeSeconds: 1.5
  });
  assert.deepEqual(metrics.metrics, { impressions: 12, followerChange: -2 });
  assert.equal(metrics.redacted, true);
  const snapshot = presentStoredAnalyticsSnapshot({
    id: "snap-1",
    artistId: "band-a",
    platform: "instagram",
    capturedAt: new Date("2026-12-14T18:00:00.000Z"),
    metrics: { impressions: 12, access_token: token, refresh_token: "refresh-secret" }
  }, zone);
  const snapshotBody = JSON.stringify(snapshot);
  assert.equal(snapshot.externalReads, false);
  assert.equal(snapshot.metrics.impressions, 12);
  assert.equal(snapshot.redacted, true);
  assert.doesNotMatch(snapshotBody, /access_token|refresh-secret|refresh_token/);
  assert.doesNotMatch(snapshotBody, new RegExp(token));
});
