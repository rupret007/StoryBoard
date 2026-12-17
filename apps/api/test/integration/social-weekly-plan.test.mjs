import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { createRequire } from "node:module";
import { bandAddDays, bandInstantDay, socialWeekForInstant } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const require = createRequire(import.meta.url);
const { Test } = require("@nestjs/testing");
const { FastifyAdapter } = require("@nestjs/platform-fastify");
const { ConfigService } = require("@nestjs/config");
const { createPrismaClient } = require("../../dist/lib/prisma.js");
const { PrismaService } = require("../../dist/prisma/prisma.service.js");
const { AuditService } = require("../../dist/audit/audit.service.js");
const { AuthService } = require("../../dist/auth/auth.service.js");
const { SignupPolicyService } = require("../../dist/auth/signup-policy.service.js");
const { SessionAuthGuard } = require("../../dist/auth/session-auth.guard.js");
const { MembershipService } = require("../../dist/auth/membership.service.js");
const { RolePolicyService } = require("../../dist/auth/role-policy.service.js");
const { SocialWeeklyPlanService } = require("../../dist/manager/social-weekly-plan.service.js");
const { SocialWeeklyPlanController, SocialAnalyticsSnapshotController } = require("../../dist/manager/social-weekly-plan.controller.js");
const { signSessionPayload } = require("../../dist/auth/session-cookie.js");

const secret = "social-weekly-plan-integration-secret";
const token = "c".repeat(32);
const client = createPrismaClient();
const artists = [];
const operators = [];

after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: operators } } });
  await client.$disconnect();
});

function evening(day) {
  for (const stamp of ["02:00:00.000Z", "01:00:00.000Z"]) {
    const instant = new Date(`${bandAddDays(day, 1)}T${stamp}`);
    if (bandInstantDay(instant, "America/Chicago", "America/Chicago") === day) return instant;
  }
  throw new Error(`No Chicago evening for ${day}`);
}

test("drafting a weekly plan is local, band-scoped, and secret-free", async () => {
  const suffix = randomUUID().slice(0, 8);
  const stalemate = await client.artist.create({ data: { name: "Stalemate", slug: `stalemate-plan-${suffix}` } });
  const radDad = await client.artist.create({ data: { name: "Rad Dad", slug: `rad-dad-plan-${suffix}` } });
  artists.push(stalemate.id, radDad.id);
  const member = await client.operator.create({ data: { email: `member-${suffix}@example.test` } });
  const viewer = await client.operator.create({ data: { email: `viewer-${suffix}@example.test` } });
  operators.push(member.id, viewer.id);
  await client.artistMembership.createMany({ data: [
    { artistId: stalemate.id, operatorId: member.id, role: "member" },
    { artistId: stalemate.id, operatorId: viewer.id, role: "viewer" }
  ] });
  const week = socialWeekForInstant(new Date(), "America/Chicago");
  const showDay = bandAddDays(week.weekStart, 5);
  await client.bandEvent.create({
    data: {
      artistId: stalemate.id, type: "gig", status: "confirmed", title: "Example Hall",
      locationName: "Example Hall", timezone: "America/Chicago", startsAt: evening(showDay)
    }
  });
  await client.bandEvent.create({
    data: {
      artistId: radDad.id, type: "gig", status: "confirmed", title: "Private Room",
      locationName: "Private Room", timezone: "America/Chicago", startsAt: evening(showDay)
    }
  });
  await client.socialMediaAsset.create({
    data: {
      artistId: stalemate.id, filename: "stage-check", mimeType: "image/jpeg", kind: "photo",
      uploadStatus: "ready", publicUrl: `https://cdn.example/public/${token}`, storageKey: "data/social-media/secret-file"
    }
  });
  await client.socialAnalyticsSnapshot.create({
    data: {
      artistId: stalemate.id, platform: "instagram", capturedAt: new Date(),
      metrics: { impressions: 12, access_token: token, refresh_token: "refresh-secret" }
    }
  });
  await client.socialAnalyticsSnapshot.create({
    data: { artistId: radDad.id, platform: "facebook", capturedAt: new Date(), metrics: { impressions: 4, note: "Private count" } }
  });

  const module = await Test.createTestingModule({
    controllers: [SocialWeeklyPlanController, SocialAnalyticsSnapshotController],
    providers: [
      AuthService, SignupPolicyService, SessionAuthGuard, MembershipService, RolePolicyService,
      AuditService, SocialWeeklyPlanService,
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: secret, SIGNUP_MODE: "invite" }) },
      { provide: PrismaService, useValue: { client } }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const cookie = (operatorId) => `sb_session=${signSessionPayload({
    v: 1, operatorId, currentArtistId: stalemate.id, iat: Date.now(), exp: Date.now() + 60_000
  }, secret)}`;
  const headers = (operatorId) => ({ cookie: cookie(operatorId), "x-artist-id": stalemate.id, "content-type": "application/json" });
  try {
    assert.equal((await app.inject({ method: "POST", url: "/manager/social-weekly-plans/draft", payload: {} })).statusCode, 401);
    assert.equal((await app.inject({
      method: "POST", url: "/manager/social-weekly-plans/draft", payload: {},
      headers: { ...headers(member.id), "x-artist-id": radDad.id }
    })).statusCode, 403);
    assert.equal((await app.inject({
      method: "POST", url: "/manager/social-weekly-plans/draft", payload: {}, headers: headers(viewer.id)
    })).statusCode, 403);
    assert.equal(await client.socialWeeklyPlan.count({ where: { artistId: stalemate.id } }), 0);
    assert.equal(await client.socialPost.count({ where: { artistId: { in: artists } } }), 0);

    const drafted = await app.inject({
      method: "POST", url: "/manager/social-weekly-plans/draft", payload: {}, headers: headers(member.id)
    });
    assert.equal(drafted.statusCode, 200, drafted.body);
    const plan = drafted.json();
    assert.equal(plan.artistId, stalemate.id);
    assert.equal(plan.voiceKey, "stalemate");
    assert.equal(plan.publishes, false);
    assert.equal(plan.externalWrites, false);
    assert.match(drafted.body, /Example Hall/);
    assert.match(drafted.body, /An idea for later, not a post/);
    assert.doesNotMatch(drafted.body, /Private Room|Private count|singalong|storageKey|access_token|refresh-secret|https:\/\//);
    assert.doesNotMatch(drafted.body, new RegExp(token));
    assert.equal(await client.socialWeeklyPlan.count({ where: { artistId: stalemate.id } }), 1);
    assert.equal(await client.socialWeeklyPlan.count({ where: { artistId: radDad.id } }), 0);
    assert.equal((await client.socialWeeklyPlan.findFirst({ where: { artistId: stalemate.id } })).status, "drafted");
    assert.equal(await client.socialPost.count({ where: { artistId: { in: artists } } }), 0);
    assert.equal(await client.approvalRequest.count({ where: { artistId: { in: artists } } }), 0);
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);
    assert.equal(await client.auditEvent.count({ where: { artistId: stalemate.id, action: "social_weekly_plan.drafted" } }), 1);

    const refreshed = await app.inject({
      method: "POST", url: "/manager/social-weekly-plans/draft", payload: {}, headers: headers(member.id)
    });
    assert.equal(refreshed.statusCode, 200, refreshed.body);
    assert.equal(await client.socialWeeklyPlan.count({ where: { artistId: stalemate.id } }), 1);
    assert.equal(await client.auditEvent.count({ where: { artistId: stalemate.id, action: "social_weekly_plan.draft_refreshed" } }), 1);

    const read = await app.inject({
      method: "GET", url: "/manager/social-analytics-snapshots", headers: headers(viewer.id)
    });
    assert.equal(read.statusCode, 200, read.body);
    assert.equal(read.json().externalReads, false);
    assert.equal(read.json().snapshots.length, 1);
    assert.equal(read.json().snapshots[0].metrics.impressions, 12);
    assert.equal(read.json().snapshots[0].redacted, true);
    assert.doesNotMatch(read.body, /Private count|access_token|refresh-secret/);
    assert.doesNotMatch(read.body, new RegExp(token));
    assert.equal(await client.socialPost.count({ where: { artistId: { in: artists } } }), 0);
  } finally {
    await app.close();
  }
});
