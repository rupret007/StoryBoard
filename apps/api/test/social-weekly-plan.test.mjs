import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { socialWeekForInstant, bandAddDays, bandInstantDay } from "@storyboard/shared";

const require = createRequire(import.meta.url);
const { Test } = require("@nestjs/testing");
const { FastifyAdapter } = require("@nestjs/platform-fastify");
const { ConfigService } = require("@nestjs/config");
const { SocialWeeklyPlanService } = require("../dist/manager/social-weekly-plan.service.js");
const { SocialWeeklyPlanController, SocialAnalyticsSnapshotController } = require("../dist/manager/social-weekly-plan.controller.js");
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
  const audits = [];
  const forbidden = [];
  const week = socialWeekForInstant(clock, "America/Chicago");
  const showDay = bandAddDays(week.weekStart, 5);
  const shows = [
    { id: "show-a", artistId: "band-a", type: "gig", status: "confirmed", title: "Example Hall", startsAt: evening(showDay), timezone: "America/Chicago", locationName: "Example Hall" },
    { id: "show-b", artistId: "band-b", type: "gig", status: "confirmed", title: "Private Room", startsAt: evening(showDay), timezone: "America/Chicago", locationName: "Private Room" },
    { id: "show-open", artistId: "band-a", type: "gig", status: "confirmed", title: "Undated Room", startsAt: null, timezone: "America/Chicago", locationName: "Undated Room" }
  ];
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
    "band-a": { id: "band-a", name: "Stalemate" },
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
      findMany: async ({ where }) => shows.filter((row) => matches(row, where)),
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
      findMany: async ({ where }) => snapshots.filter((row) => matches(row, where)),
      findFirst: async ({ where }) => snapshots.find((row) => matches(row, where)) ?? null
    },
    socialPost: { create: refuse("socialPost.create"), update: refuse("socialPost.update") },
    approvalRequest: { create: refuse("approvalRequest.create") },
    socialSendLog: { create: refuse("socialSendLog.create") },
    integrationConnection: { findMany: refuse("integrationConnection.findMany") },
    auditEvent: { create: async ({ data }) => { audits.push(data); return data; } },
    $transaction: async (fn) => fn(client)
  };
  return { client, plans, snapshots, audits, forbidden, prisma: { client } };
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

test("the session guard blocks anonymous, cross-band, and viewer drafts", async () => {
  const db = memory(new Date());
  const module = await Test.createTestingModule({
    controllers: [SocialWeeklyPlanController, SocialAnalyticsSnapshotController],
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
    assert.deepEqual(db.forbidden, []);
  } finally {
    await app.close();
  }
});
