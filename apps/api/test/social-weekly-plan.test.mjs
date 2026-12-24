import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { socialWeekForInstant, bandAddDays, bandInstantDay, SOCIAL_WEEKLY_PLAN_APPROVAL_ACTION } from "@storyboard/shared";

const require = createRequire(import.meta.url);
const { Test } = require("@nestjs/testing");
const { FastifyAdapter } = require("@nestjs/platform-fastify");
const { ConfigService } = require("@nestjs/config");
const { SocialWeeklyPlanService } = require("../dist/manager/social-weekly-plan.service.js");
const { SocialWeeklyPlanController, SocialAnalyticsSnapshotController, PrelaunchAnalyticsController } = require("../dist/manager/social-weekly-plan.controller.js");
const { AuditService } = require("../dist/audit/audit.service.js");
const { AuthService } = require("../dist/auth/auth.service.js");
const { SignupPolicyService } = require("../dist/auth/signup-policy.service.js");
const { SessionAuthGuard } = require("../dist/auth/session-auth.guard.js");
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { PrismaService } = require("../dist/prisma/prisma.service.js");
const { signSessionPayload } = require("../dist/auth/session-cookie.js");

const secret = "social-weekly-plan-test-secret";
const token = "b".repeat(32);
const now = new Date("2026-12-17T18:00:00.000Z");

function evening(day) {
  for (const stamp of ["02:00:00.000Z", "01:00:00.000Z"]) {
    const instant = new Date(`${bandAddDays(day, 1)}T${stamp}`);
    if (bandInstantDay(instant, "America/Chicago", "America/Chicago") === day) return instant;
  }
  throw new Error(`No Chicago evening for ${day}`);
}

function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (value === null) return row[key] == null;
    if (value instanceof Date) return new Date(row[key]).getTime() === value.getTime();
    if (Array.isArray(value?.in)) return value.in.includes(row[key]);
    if (value && typeof value === "object") {
      const time = row[key] == null ? null : new Date(row[key]).getTime();
      if ("not" in value) return value.not === null ? time != null : time !== new Date(value.not).getTime();
      if (time == null) return false;
      if ("gte" in value && time < new Date(value.gte).getTime()) return false;
      if ("lt" in value && time >= new Date(value.lt).getTime()) return false;
      return true;
    }
    return row[key] === value;
  });
}

function memory(clock = now) {
  const plans = [];
  const snapshots = [];
  const approvals = [];
  const audits = [];
  const forbidden = [];
  const week = socialWeekForInstant(clock, "America/Chicago");
  const showDay = bandAddDays(week.weekStart, 5);
  const shows = [
    { id: "show-a", artistId: "band-a", type: "gig", status: "confirmed", title: "Example Hall", startsAt: evening(showDay), timezone: "America/Chicago", locationName: "Example Hall" },
    { id: "show-b", artistId: "band-b", type: "gig", status: "confirmed", title: "Private Room", startsAt: evening(showDay), timezone: "America/Chicago", locationName: "Private Room" },
    { id: "show-open", artistId: "band-a", type: "gig", status: "confirmed", title: "Undated Room", startsAt: null, timezone: "America/Chicago", locationName: "Undated Room" },
    { id: "show-foreign-venue", artistId: "band-a", type: "gig", status: "confirmed", title: "Borrowed Name", startsAt: evening(showDay), timezone: "America/Chicago", locationName: null, venue: { artistId: "band-b", name: "Private Room" } }
  ];
  const scopedShows = (rows, select) => rows.map((row) => {
    if (!select?.venue) return row;
    const venue = row.venue && (!select.venue.where?.artistId || row.venue.artistId === select.venue.where.artistId)
      ? { name: row.venue.name } : null;
    return { ...row, venue };
  });
  const assets = [
    { id: "asset-a", artistId: "band-a", filename: "stage-check", kind: "photo", uploadStatus: "ready", publicUrl: `https://cdn.example/public/${token}`, storageKey: "data/social-media/secret-file", createdAt: new Date("2026-12-01T00:00:00.000Z") },
    { id: "asset-b", artistId: "band-b", filename: "other-band", kind: "photo", uploadStatus: "ready", publicUrl: "https://cdn.example/b.jpg", storageKey: "data/social-media/other", createdAt: new Date("2026-12-02T00:00:00.000Z") }
  ];
  snapshots.push({
    id: "snap-a",
    artistId: "band-a",
    platform: "instagram",
    capturedAt: new Date("2026-12-14T18:00:00.000Z"),
    createdAt: new Date("2026-12-14T18:00:00.000Z"),
    metrics: { impressions: 12, access_token: token, note: `Bearer ${token}`, refresh_token: "refresh-secret" }
  }, {
    id: "snap-b",
    artistId: "band-b",
    platform: "facebook",
    capturedAt: new Date("2026-12-14T18:00:00.000Z"),
    createdAt: new Date("2026-12-14T18:00:00.000Z"),
    metrics: { impressions: 99, note: "Private count" }
  });
  const memberships = [
    { operatorId: "member", artistId: "band-a", role: "member" },
    { operatorId: "viewer", artistId: "band-a", role: "viewer" },
    { operatorId: "outsider", artistId: "band-b", role: "owner" }
  ];
  const operators = {
    member: { id: "member", email: "member@example.test", name: "Member" },
    viewer: { id: "viewer", email: "viewer@example.test", name: "Viewer" },
    outsider: { id: "outsider", email: "outsider@example.test", name: "Outsider" }
  };
  const artists = {
    "band-a": { id: "band-a", name: "Stalemate", socialMetadata: { metricool: { blogId: "7600605", verifiedAt: "2026-12-18T17:00:00.000Z", verifiedBy: "owner@example.test" } } },
    "band-b": { id: "band-b", name: "Rad Dad" }
  };
  const voices = { "band-a": { voiceKey: "stalemate" } };
  function refuse(name) {
    return async () => {
      forbidden.push(name);
      throw new Error(name);
    };
  }
  const client = {
    operator: { findUnique: async ({ where }) => operators[where.id] ?? null },
    artistMembership: {
      findUnique: async ({ where }) => memberships.find((row) => row.operatorId === where.operatorId_artistId.operatorId && row.artistId === where.operatorId_artistId.artistId) ?? null,
      findFirst: async ({ where }) => memberships.find((row) => row.operatorId === where.operatorId) ?? null
    },
    artist: { findUnique: async ({ where }) => artists[where.id] ?? null },
    socialVoiceProfile: { findUnique: async ({ where }) => voices[where.artistId] ?? null },
    bandEvent: {
      findMany: async ({ where, select }) => scopedShows(shows.filter((row) => matches(row, where)), select),
      findFirst: async ({ where }) => shows.filter((row) => matches(row, where)).sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt))[0] ?? null,
      count: async ({ where }) => shows.filter((row) => matches(row, where)).length
    },
    socialMediaAsset: {
      findMany: async ({ where }) => assets.filter((row) => matches(row, where)).map(({ id, artistId, filename, kind, uploadStatus }) => ({ id, artistId, filename, kind, uploadStatus }))
    },
    socialWeeklyPlan: {
      findMany: async ({ where }) => plans.filter((row) => matches(row, where)),
      findFirst: async ({ where }) => plans.find((row) => matches(row, where)) ?? null,
      findUnique: async ({ where }) => {
        const key = where.artistId_weekStart;
        return plans.find((row) => row.artistId === key.artistId && row.weekStart.getTime() === key.weekStart.getTime()) ?? null;
      },
      create: async ({ data }) => {
        const row = { id: `plan-${plans.length + 1}`, createdAt: now, updatedAt: now, status: "drafted", ...data };
        plans.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = plans.find((plan) => plan.id === where.id);
        Object.assign(row, data, { updatedAt: now });
        return row;
      }
    },
    socialAnalyticsSnapshot: {
      findMany: async ({ where, orderBy }) => {
        const rows = snapshots.filter((row) => matches(row, where));
        if (Array.isArray(orderBy) && orderBy.some((rule) => rule.capturedAt === "desc")) {
          rows.sort((a, b) => new Date(b.capturedAt) - new Date(a.capturedAt) || String(a.id).localeCompare(String(b.id)));
        }
        return rows;
      },
      findFirst: async ({ where }) => snapshots.find((row) => matches(row, where)) ?? null,
      create: async ({ data }) => {
        const row = { id: `snap-${snapshots.length + 1}`, createdAt: clock, ...data };
        snapshots.push(row);
        return row;
      }
    },
    socialPost: { create: refuse("socialPost.create"), update: refuse("socialPost.update") },
    approvalRequest: {
      findUnique: async ({ where }) => {
        const key = where.artistId_sourceKey;
        if (key) return approvals.find((row) => row.artistId === key.artistId && row.sourceKey === key.sourceKey) ?? null;
        return approvals.find((row) => row.id === where.id) ?? null;
      },
      findMany: async ({ where }) => approvals.filter((row) => matches(row, where ?? {})),
      create: async ({ data }) => {
        if (approvals.some((row) => row.artistId === data.artistId && data.sourceKey && row.sourceKey === data.sourceKey)) {
          const error = new Error("unique");
          error.code = "P2002";
          throw error;
        }
        const row = {
          id: `approval-${approvals.length + 1}`,
          createdAt: clock,
          updatedAt: clock,
          executionAttemptedAt: null,
          approvedAt: null,
          status: "proposed",
          payload: {},
          ...data
        };
        approvals.push(row);
        return row;
      }
    },
    socialSendLog: { create: refuse("socialSendLog.create"), findMany: async () => [] },
    integrationConnection: { findMany: refuse("integrationConnection.findMany") },
    auditEvent: { create: async ({ data }) => { audits.push(data); return data; } },
    $transaction: async (fn) => fn(client)
  };
  return { client, shows, plans, snapshots, approvals, audits, forbidden, prisma: { client } };
}

function serviceFor(db) {
  return new SocialWeeklyPlanService(db.prisma, new AuditService(db.prisma));
}

test("a draft stays in one band, redacts secrets, and does not publish", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const first = await service.draftPlan("band-a", {}, actor, now);
  assert.equal(first.artistId, "band-a");
  assert.equal(first.voiceKey, "stalemate");
  assert.equal(first.publishes, false);
  assert.equal(first.externalWrites, false);
  assert.equal(db.plans.length, 1);
  assert.equal(db.plans[0].status, "drafted");
  const body = JSON.stringify(first);
  assert.match(body, /Example Hall/);
  assert.match(body, /An idea for later, not a post/);
  assert.doesNotMatch(body, /Private Room|Private count|singalong|storageKey|access_token|refresh-secret|https:\/\//);
  assert.doesNotMatch(body, new RegExp(token));
  assert.equal(db.audits[0].action, "social_weekly_plan.drafted");
  assert.equal(db.audits[0].metadata.publishes, false);
  assert.deepEqual(db.forbidden, []);

  const again = await service.draftPlan("band-a", {}, actor, now);
  assert.equal(again.plans[0].id, first.plans[0].id);
  assert.equal(db.plans.length, 1);
  assert.equal(db.audits[1].action, "social_weekly_plan.draft_refreshed");

  db.plans[0].status = "approved";
  const saved = JSON.stringify(db.plans[0].items);
  await assert.rejects(() => service.draftPlan("band-a", {}, actor, now), (error) => {
    assert.equal(error.getStatus(), 409);
    assert.match(error.message, /Nothing was posted/);
    return true;
  });
  assert.equal(JSON.stringify(db.plans[0].items), saved);
  assert.equal(db.plans[0].status, "approved");
  assert.equal(db.audits.length, 2);

  await assert.rejects(() => service.getPlan("band-a", "missing"), (error) => error.getStatus() === 404);
  const snapshots = await service.listSnapshots("band-a", now);
  assert.equal(snapshots.externalReads, false);
  assert.deepEqual(snapshots.snapshots.map((row) => row.id), ["snap-a"]);
  assert.equal(snapshots.snapshots[0].metrics.impressions, 12);
  assert.equal(snapshots.snapshots[0].redacted, true);
  const snapshotBody = JSON.stringify(snapshots);
  assert.doesNotMatch(snapshotBody, /access_token|refresh-secret|Private count/);
  assert.doesNotMatch(snapshotBody, new RegExp(token));
  await assert.rejects(() => service.getSnapshot("band-a", "snap-b", now), (error) => error.getStatus() === 404);
  assert.deepEqual(db.forbidden, []);
});

test("approving a week writes one local approval per item and a pasted snapshot stays secret-free", async () => {
  const { approvalActionIsExecutable } = require("../dist/approvals/approval-lifecycle.js");
  const source = readFileSync(new URL("../src/manager/social-weekly-plan.service.ts", import.meta.url), "utf8");
  assert.equal(approvalActionIsExecutable(SOCIAL_WEEKLY_PLAN_APPROVAL_ACTION), false);
  assert.doesNotMatch(source, /https?:\/\/|\bfetch\s*\(|axios|googleapis|graph\.facebook|tiktok\.com/);
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const drafted = await service.draftPlan("band-a", {}, actor, now);
  const plan = drafted.plans.find((row) => row.weekStart === drafted.currentWeekStart);
  assert.ok(plan.items.length > 1);
  const first = await service.approvePlan("band-a", plan.id, actor, now);
  assert.equal(first.publishes, false);
  assert.equal(first.externalWrites, false);
  assert.equal(first.status, "approved");
  assert.equal(first.createdCount, plan.items.length);
  assert.equal(first.approvalCount, plan.items.length);
  assert.equal(db.approvals.length, plan.items.length);
  assert.equal(db.plans[0].status, "approved");
  for (const approval of db.approvals) {
    assert.equal(approval.artistId, "band-a");
    assert.equal(approval.actionType, SOCIAL_WEEKLY_PLAN_APPROVAL_ACTION);
    assert.equal(approval.status, "approved");
    assert.equal(approval.approvedAt.toISOString(), now.toISOString());
    assert.equal(approval.approvedBy, actor.label);
    assert.equal(approval.executionAttemptedAt, null);
    assert.equal(approval.payload.publishes, false);
    assert.equal(approval.payload.externalWrites, false);
  }
  const approvalBody = JSON.stringify(db.approvals);
  assert.doesNotMatch(approvalBody, /storageKey|access_token|refresh-secret|https:\/\//);
  assert.doesNotMatch(approvalBody, new RegExp(token));
  assert.equal(db.audits.at(-1).action, "social_weekly_plan.approved");
  assert.equal(db.audits.at(-1).metadata.publishes, false);

  const again = await service.approvePlan("band-a", plan.id, actor, now);
  assert.equal(again.createdCount, 0);
  assert.equal(again.approvalCount, plan.items.length);
  assert.equal(db.approvals.length, plan.items.length);
  assert.deepEqual(again.approvals.map((row) => row.id), first.approvals.map((row) => row.id));
  assert.equal(db.audits.at(-1).action, "social_weekly_plan.approve_replayed");
  await assert.rejects(() => service.approvePlan("band-a", "missing", actor, now), (error) => error.getStatus() === 404);
  await assert.rejects(() => service.approvePlan("band-b", plan.id, actor, now), (error) => error.getStatus() === 404);

  const recorded = await service.recordSnapshot("band-a", {
    platform: "goatcounter",
    cadence: "weekly",
    periodStart: drafted.currentWeekStart,
    periodEnd: drafted.currentWeekEnd,
    landingArrivals: 40,
    qualifyingPlays: 3,
    spend: 0,
    note: "Baseline paste for the landing page."
  }, actor, now);
  assert.equal(recorded.externalReads, false);
  const saved = recorded.snapshots.find((row) => row.platform === "goatcounter");
  assert.equal(saved.cadence, "weekly");
  assert.equal(saved.metrics.landingArrivals, 40);
  assert.equal(saved.metrics.qualifyingPlays, 3);
  assert.equal(saved.metrics.spend, 0);
  assert.equal(saved.redacted, false);
  assert.equal(saved.siteCode, "stalemate");
  assert.equal(saved.metrics.siteCode, "stalemate");
  assert.equal(db.snapshots.filter((row) => row.artistId === "band-a" && row.platform === "goatcounter").length, 1);
  await assert.rejects(() => service.recordSnapshot("band-a", {
    platform: "goatcounter", cadence: "baseline", siteCode: "raddad", landingArrivals: 1
  }, actor, now), (error) => {
    assert.equal(error.getStatus(), 400);
    assert.match(error.message, /other band/);
    return true;
  });
  const radBefore = await service.prelaunchReport("band-b", now);
  assert.equal(radBefore.historicalBaselines.find((row) => row.platform === "facebook").count, 247);
  assert.equal(radBefore.launchReady, false);
  assert.equal(radBefore.externalReads, false);
  await assert.rejects(() => service.recordSnapshot("band-b", {
    platform: "facebook", cadence: "baseline", baselineKind: "historical_prelaunch", followers: 999
  }, actor, now), (error) => {
    assert.equal(error.getStatus(), 400);
    assert.match(error.message, /247 followers/);
    return true;
  });
  await service.recordSnapshot("band-b", {
    platform: "facebook", cadence: "baseline", baselineKind: "launch_refresh", followers: 999
  }, actor, now);
  const radAfter = await service.prelaunchReport("band-b", now);
  assert.equal(radAfter.historicalBaselines.find((row) => row.platform === "facebook").count, 247);
  assert.equal(radAfter.launchBaselines.find((row) => row.platform === "facebook").followers, 999);
  const stalemateReport = await service.prelaunchReport("band-a", now);
  assert.equal(stalemateReport.goatcounter.siteCode, "stalemate");
  assert.equal(stalemateReport.launchReady, true);
  assert.equal(JSON.stringify(stalemateReport).includes("AWAITING TRAVIS"), false);
  await assert.rejects(() => service.recordSnapshot("band-a", {
    platform: "facebook", cadence: "baseline", reach: 1, access_token: token
  }, actor, now), (error) => {
    assert.equal(error.getStatus(), 400);
    assert.match(error.message, /Nothing was saved/);
    return true;
  });
  await assert.rejects(() => service.recordSnapshot("band-a", {
    platform: "youtube", cadence: "baseline", subscribers: 8, note: `Bearer ${token}`
  }, actor, now), (error) => error.getStatus() === 400);
  await assert.rejects(() => service.recordSnapshot("band-a", {
    platform: "tiktok", cadence: "baseline", views: 2, note: "data/social-media/secret-file"
  }, actor, now), (error) => error.getStatus() === 400);
  await assert.rejects(() => service.recordSnapshot("band-a", {
    platform: "instagram", cadence: "weekly", reach: 1
  }, actor, now), (error) => error.getStatus() === 400);
  assert.equal(db.snapshots.filter((row) => row.artistId === "band-a" && row.platform === "goatcounter").length, 1);
  assert.equal(await service.listSnapshots("band-b", now).then((list) => list.snapshots.some((row) => row.platform === "goatcounter")), false);
  assert.deepEqual(db.forbidden, []);
});

test("the session guard blocks anonymous, cross-band, and viewer drafts", async () => {
  const db = memory(new Date());
  const module = await Test.createTestingModule({
    controllers: [SocialWeeklyPlanController, SocialAnalyticsSnapshotController, PrelaunchAnalyticsController],
    providers: [
      AuthService,
      SignupPolicyService,
      SessionAuthGuard,
      MembershipService,
      RolePolicyService,
      AuditService,
      SocialWeeklyPlanService,
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: secret, SIGNUP_MODE: "invite" }) },
      { provide: PrismaService, useValue: db.prisma }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const cookie = (operatorId, artistId) => `sb_session=${signSessionPayload({
    v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 60_000
  }, secret)}`;
  try {
    const anonymous = await app.inject({ method: "GET", url: "/manager/social-weekly-plans" });
    assert.equal(anonymous.statusCode, 401);
    const anonymousReport = await app.inject({ method: "GET", url: "/manager/prelaunch-analytics" });
    assert.equal(anonymousReport.statusCode, 401);

    const foreign = await app.inject({
      method: "GET", url: "/manager/social-weekly-plans",
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-b" }
    });
    assert.equal(foreign.statusCode, 403);

    const viewerDraft = await app.inject({
      method: "POST", url: "/manager/social-weekly-plans/draft",
      headers: { cookie: cookie("viewer", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" },
      payload: {}
    });
    assert.equal(viewerDraft.statusCode, 403);
    assert.equal(db.plans.length, 0);

    const viewerRead = await app.inject({
      method: "GET", url: "/manager/social-analytics-snapshots/snap-a",
      headers: { cookie: cookie("viewer", "band-a"), "x-artist-id": "band-a" }
    });
    assert.equal(viewerRead.statusCode, 200);
    assert.equal(viewerRead.json().metrics.impressions, 12);
    assert.equal(viewerRead.json().externalReads, false);
    assert.doesNotMatch(viewerRead.body, new RegExp(token));
    assert.doesNotMatch(viewerRead.body, /access_token|refresh-secret/);

    const hidden = await app.inject({
      method: "GET", url: "/manager/social-analytics-snapshots/snap-b",
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-a" }
    });
    assert.equal(hidden.statusCode, 404);

    const drafted = await app.inject({
      method: "POST", url: "/manager/social-weekly-plans/draft",
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" },
      payload: {}
    });
    assert.equal(drafted.statusCode, 200);
    assert.equal(drafted.json().publishes, false);
    assert.equal(drafted.json().voiceKey, "stalemate");
    assert.match(drafted.body, /Example Hall/);
    assert.doesNotMatch(drafted.body, /Private Room|Private count|storageKey|access_token/);
    assert.doesNotMatch(drafted.body, new RegExp(token));
    assert.equal(db.plans.length, 1);
    assert.equal(db.approvals.length, 0);

    const planId = drafted.json().plans.find((row) => row.weekStart === drafted.json().currentWeekStart).id;
    const anonymousApprove = await app.inject({ method: "POST", url: `/manager/social-weekly-plans/${planId}/approve`, payload: {} });
    assert.equal(anonymousApprove.statusCode, 401);
    const foreignApprove = await app.inject({
      method: "POST", url: `/manager/social-weekly-plans/${planId}/approve`, payload: {},
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-b", "content-type": "application/json" }
    });
    assert.equal(foreignApprove.statusCode, 403);
    const viewerApprove = await app.inject({
      method: "POST", url: `/manager/social-weekly-plans/${planId}/approve`, payload: {},
      headers: { cookie: cookie("viewer", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" }
    });
    assert.equal(viewerApprove.statusCode, 403);
    assert.equal(db.approvals.length, 0);

    const approved = await app.inject({
      method: "POST", url: `/manager/social-weekly-plans/${planId}/approve`, payload: {},
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" }
    });
    assert.equal(approved.statusCode, 200, approved.body);
    assert.equal(approved.json().publishes, false);
    assert.equal(approved.json().externalWrites, false);
    assert.equal(approved.json().createdCount, approved.json().approvalCount);
    assert.ok(approved.json().approvalCount > 1);
    assert.equal(db.approvals.length, approved.json().approvalCount);
    assert.doesNotMatch(approved.body, /social_post_batch|storageKey|access_token|https:\/\//);
    assert.doesNotMatch(approved.body, new RegExp(token));
    const replay = await app.inject({
      method: "POST", url: `/manager/social-weekly-plans/${planId}/approve`, payload: {},
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" }
    });
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(replay.json().createdCount, 0);
    assert.equal(db.approvals.length, approved.json().approvalCount);
    const hiddenPlan = await app.inject({
      method: "POST", url: "/manager/social-weekly-plans/plan-other/approve", payload: {},
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" }
    });
    assert.equal(hiddenPlan.statusCode, 404);

    const viewerSnapshot = await app.inject({
      method: "POST", url: "/manager/social-analytics-snapshots",
      headers: { cookie: cookie("viewer", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" },
      payload: { platform: "facebook", cadence: "baseline", reach: 4, note: "Owned count" }
    });
    assert.equal(viewerSnapshot.statusCode, 403);
    const foreignSnapshot = await app.inject({
      method: "POST", url: "/manager/social-analytics-snapshots",
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-b", "content-type": "application/json" },
      payload: { platform: "facebook", cadence: "baseline", reach: 4, note: "Owned count" }
    });
    assert.equal(foreignSnapshot.statusCode, 403);
    const secretSnapshot = await app.inject({
      method: "POST", url: "/manager/social-analytics-snapshots",
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" },
      payload: { platform: "instagram", cadence: "baseline", reach: 4, note: `https://cdn.example/${token}` }
    });
    assert.equal(secretSnapshot.statusCode, 400);
    assert.match(secretSnapshot.body, /Nothing was saved/);
    const recorded = await app.inject({
      method: "POST", url: "/manager/social-analytics-snapshots",
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" },
      payload: { platform: "youtube", cadence: "baseline", subscribers: 11, views: 5, note: "Channel baseline" }
    });
    assert.equal(recorded.statusCode, 200, recorded.body);
    assert.equal(recorded.json().externalReads, false);
    assert.equal(recorded.json().snapshots.some((row) => row.platform === "youtube" && row.metrics.subscribers === 11), true);
    assert.doesNotMatch(recorded.body, new RegExp(token));
    assert.doesNotMatch(recorded.body, /access_token|storageKey|Private count/);
    const wrongSite = await app.inject({
      method: "POST", url: "/manager/social-analytics-snapshots",
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-a", "content-type": "application/json" },
      payload: { platform: "goatcounter", cadence: "baseline", siteCode: "raddad", landingArrivals: 3 }
    });
    assert.equal(wrongSite.statusCode, 400);
    assert.match(wrongSite.body, /other band/);
    const report = await app.inject({
      method: "GET", url: "/manager/prelaunch-analytics",
      headers: { cookie: cookie("viewer", "band-a"), "x-artist-id": "band-a" }
    });
    assert.equal(report.statusCode, 200, report.body);
    assert.equal(report.json().externalReads, false);
    assert.equal(report.json().goatcounter.siteCode, "stalemate");
    assert.equal(report.json().launchReady, true);
    assert.equal(report.json().marketingPriority, "equal");
    assert.doesNotMatch(report.body, /AWAITING TRAVIS|access_token|storageKey/);
    assert.doesNotMatch(report.body, new RegExp(token));
    const foreignReport = await app.inject({
      method: "GET", url: "/manager/prelaunch-analytics",
      headers: { cookie: cookie("member", "band-a"), "x-artist-id": "band-b" }
    });
    assert.equal(foreignReport.statusCode, 403);
    assert.deepEqual(db.forbidden, []);
  } finally {
    await app.close();
  }
});

test("completing a Friday gig leaves Monday's approved plan frozen and its promotion kit available", async () => {
  const monday = new Date("2026-12-14T16:00:00Z");
  const saturday = new Date("2026-12-19T16:00:00Z");
  const db = memory(monday);
  const show = db.shows.find(row => row.id === "show-a");
  show.startsAt = evening("2026-12-18");
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const [plan] = (await service.draftPlan("band-a", {}, actor, monday)).plans;
  assert.equal(plan.items.some(item => item.step === "thank"), false);
  assert.ok(plan.items.some(item => item.step === "day-of" && item.eventId === show.id));
  await service.approvePlan("band-a", plan.id, actor, monday);
  const original = structuredClone(db.plans);
  show.status = "completed";
  await assert.rejects(service.draftPlan("band-a", {}, actor, saturday), { status: 409 });
  assert.deepEqual(db.plans, original);
  const { ShowPromotionService } = require("../dist/operations/show-promotion.service.js");
  db.client.bandEvent.findFirst = async () => ({ ...show, artist: { name: "Stalemate" }, approvals: [], tasks: [] });
  const kit = await new ShowPromotionService(db.prisma, {}, {}).get("band-a", show.id, saturday);
  assert.deepEqual(kit.timing.remaining, ["thank"]);
  assert.equal(kit.approval, null);
  assert.equal(db.approvals.length, plan.items.length);
  assert.deepEqual(db.forbidden, []);
});
