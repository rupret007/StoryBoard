import "reflect-metadata";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";

const require = createRequire(import.meta.url);
const { AuthService } = require("../dist/auth/auth.service.js");
const { SignupPolicyService } = require("../dist/auth/signup-policy.service.js");
const { MembershipService } = require("../dist/auth/membership.service.js");
const { SessionAuthGuard } = require("../dist/auth/session-auth.guard.js");
const { signSessionPayload } = require("../dist/auth/session-cookie.js");
const { BookingLoopController } = require("../dist/booking/booking-loop.controller.js");
const { BookingLoopService } = require("../dist/booking/booking-loop.service.js");
const { holdDetail, holdTiming, stalledOpportunityWhere, venuePipelineActions } = require("../dist/booking/booking-pipeline-actions.js");
const { PrismaService } = require("../dist/prisma/prisma.service.js");

const active = "test-band";
const empty = "new-test-band";
const other = "example-band";
const operatorId = "test-operator";
const now = new Date("2030-06-15T12:00:00Z");
const cutoff = new Date("2030-06-08T12:00:00Z");

test("weekly loop is session-authenticated, artist-scoped, and readable by viewers", async (t) => {
  const venues = [
    { artistId: active, id: "test-hall", name: "Test Hall", city: "Test City", fitScore: 42 },
    { artistId: other, id: "example-hall", name: "Example Hall", city: "Example City", fitScore: 100 },
    { artistId: active, id: "test-room", name: "Test Room", city: "Test City", fitScore: 85 }
  ];
  const reads = [];
  function scoped(model, read) {
    return async (query) => {
      const { artistId } = query.where;
      assert.ok([active, empty].includes(artistId), model);
      reads.push(artistId);
      return read(query, artistId === active);
    };
  }
  const client = {
    dealOffer: { count: scoped("offers", () => 0), findMany: scoped("offer preview", () => []) },
    bandEvent: { count: scoped("shows", () => 0), findMany: scoped("show preview", () => []) },
    operator: { findUnique: async () => ({ id: operatorId, email: "operator@example.com" }) },
    artistMembership: {
      findUnique: async ({ where: { operatorId_artistId: key } }) => {
        assert.equal(key.operatorId, operatorId);
        return key.artistId === active ? { role: "viewer" } : key.artistId === empty ? { role: "owner" } : null;
      }
    },
    bookingReply: { count: scoped("replies", ({ where }, populated) => {
      assert.equal(where.processingStatus, "unread");
      assert.deepEqual(where.OR, [{ intent: null }, { intent: { notIn: ["decline", "out_of_office"] } }]);
      return populated ? 3 : 0;
    }) },
    bookingOpportunity: { count: scoped("pipeline actions", () => 0), findMany: scoped("pipeline", ({ where }, populated) => {
      if (where.stage !== "outreach") return [];
      assert.equal(where.stage, "outreach");
      assert.deepEqual(where.bookingReplies.none, { artistId: where.artistId });
      assert.deepEqual(where.campaignRecipients.none.OR[1], {
        deliveries: { some: { artistId: where.artistId, status: "sent" } }
      });
      return populated ? [{ id: "test-outreach" }, { id: "test-borderline" }] : [];
    }) },
    auditEvent: { findMany: scoped("outreach dates", ({ where, orderBy, distinct }) => {
      assert.deepEqual(where.aggregateId.in, ["test-outreach", "test-borderline"]);
      assert.deepEqual(orderBy, { createdAt: "desc" });
      assert.deepEqual(distinct, ["aggregateId"]);
      return [
        { aggregateId: "test-borderline", createdAt: cutoff },
        { aggregateId: "test-outreach", createdAt: new Date(cutoff.getTime() - 1) }
      ];
    }) },
    bookingProspect: {
      count: scoped("campaign follow-ups", ({ where }, populated) => {
        const { some, none } = where.campaignRecipients;
        assert.deepEqual(some.deliveries.some, { artistId: where.artistId, status: "sent", sentAt: { lt: cutoff } });
        assert.deepEqual(none.OR[0].OR[1], { replies: { some: { artistId: where.artistId } } });
        assert.deepEqual(none.OR[1].deliveries.some.sentAt, { gte: cutoff });
        return populated ? 2 : 0;
      }),
      findMany: scoped("prospects", ({ where, take }, populated) => {
        assert.equal(take, 10);
        assert.equal(where.venueId, null);
        assert.equal(where.campaignRecipients.none.campaign.artistId, where.artistId);
        return populated ? [{ id: "test-prospect", name: "Test Festival", city: "Test City" }] : [];
      }),
      findFirst: scoped("ready prospect", ({ where }, populated) => {
        assert.equal(where.status, "qualified");
        assert.equal(where.contact.artistId, where.artistId);
        return populated ? { id: "test-prospect" } : null;
      })
    },
    venue: { findMany: scoped("venues", ({ where, take }) => {
      if (where.nextContactAt || where.programmingMonths) return [];
      assert.equal(take, 10);
      assert.deepEqual(where.opportunities.none, { artistId: where.artistId, stage: { not: "target" } });
      return venues.filter((venue) => venue.artistId === where.artistId).map(({ artistId, ...venue }) => venue);
    }) },
    documentTemplate: { findFirst: scoped("pitch template", ({ where, orderBy }, populated) => {
      assert.equal(where.kind, "pitch_first");
      assert.deepEqual(orderBy, { version: "desc" });
      return populated ? { id: "test-template" } : null;
    }) },
    approvalRequest: { count: scoped("draft approvals", ({ where }, populated) => {
      assert.equal(where.actionType, "outbound_email_batch");
      assert.deepEqual(where.status.in, ["proposed", "pending"]);
      assert.deepEqual(where.OR, [
        { bookingCampaign: { artistId: where.artistId } }, { campaignDeliveries: { some: { artistId: where.artistId } } }
      ]);
      return populated ? 4 : 0;
    }) }
  };
  const prisma = { client };
  const signingKey = randomBytes(32).toString("hex");
  const module = await Test.createTestingModule({
    controllers: [BookingLoopController],
    providers: [
      AuthService, SignupPolicyService, MembershipService, SessionAuthGuard,
      { provide: PrismaService, useValue: prisma },
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: signingKey }) },
      { provide: BookingLoopService, useValue: { get: (artistId) => new BookingLoopService(prisma).get(artistId, now) } }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  t.after(() => app.close());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const timestamp = Date.now();
  const cookie = `sb_session=${signSessionPayload({
    v: 1, operatorId, currentArtistId: empty, iat: timestamp, exp: timestamp + 60_000
  }, signingKey)}`;
  const get = (headers) => app.inject({ method: "GET", url: "/booking-loop", headers });
  assert.equal((await get({})).statusCode, 401);
  assert.equal((await get({ cookie, "x-artist-id": other })).statusCode, 403);
  assert.deepEqual(reads, []);

  const viewer = await get({ cookie, "x-artist-id": active });
  assert.equal(viewer.statusCode, 200);
  const plan = viewer.json();
  assert.equal(plan.artistId, active);
  const legacy = plan.steps.filter((step) => !("items" in step));
  assert.deepEqual(legacy.map(({ count }) => count), [3, 3, 3, 1, 4]);
  assert.equal(legacy[3].href, "/booking?tab=campaigns&from=weekly-loop#new-campaign");
  assert.equal(plan.nextStepId, "replies");
  assert.deepEqual(plan.targets.map(({ name }) => name), ["Test Room", "Test Hall", "Test Festival"]);
  assert.equal(plan.firstRun, null);
  assert.ok(reads.length > 0 && reads.every((artistId) => artistId === active));

  reads.length = 0;
  const firstRun = await get({ cookie });
  assert.equal(firstRun.statusCode, 200);
  const emptyPlan = firstRun.json();
  assert.equal(emptyPlan.artistId, empty);
  assert.deepEqual(emptyPlan.steps.map(({ count }) => count), Array(10).fill(0));
  assert.equal(emptyPlan.steps.find(({ id }) => id === "draft").href, "/booking?tab=campaigns#first-pitch-template");
  assert.equal(emptyPlan.nextStepId, null);
  assert.equal(emptyPlan.firstRun.href, "/setup?goal=dates");
  assert.ok(reads.length > 0 && reads.every((artistId) => artistId === empty));
});

test("hold details use calendar-day offsets and check recurring time off and the show's recorded local date", async () => {
  const targetDate = new Date("2030-06-24T12:00:00Z");
  assert.equal(holdTiming("2030-06-15", now), "Today");
  assert.equal(holdTiming("2030-06-14", now), "1 day ago");
  assert.equal(holdTiming(null, now), "No target date");
  const client = {
    memberUnavailability: { findFirst: async ({ where }) => {
      assert.equal(where.artistId, active);
      return null;
    } },
    memberUnavailabilityRule: { findFirst: async ({ where }) => {
      assert.equal(where.artistId, active);
      assert.deepEqual(where.AND[1].OR[0], { frequency: "weekly", weekday: 1 });
      return { id: "test-rule", bandMemberId: "test-member", startsOn: now, untilOn: null,
        frequency: "weekly", weekday: 1, bandMember: { name: "Test Member" } };
    } },
    bandEvent: { findMany: async ({ where }) => {
      assert.equal(where.artistId, active);
      assert.deepEqual(where.OR, [{ opportunityId: null }, { opportunityId: { not: "test-hold" } }]);
      return [{ id: "test-gig", startsAt: new Date("2030-06-25T01:00:00Z"), timezone: "America/Chicago" }];
    } }
  };
  assert.equal(await holdDetail(client, active, { id: "test-hold", targetDate }, now),
    "in 9 days · Conflict: a member is away · Conflict: another show that day");
});

test("stale opportunities use a strict cutoff and exclude both kinds of due follow-up", () => {
  const prospect = { artistId: active };
  const recipient = { campaign: { artistId: active } };
  assert.deepEqual(stalledOpportunityWhere(active, now, ["test-outreach"], prospect, recipient), {
    artistId: active, stage: { in: ["outreach", "conversation", "offer"] },
    updatedAt: { lt: new Date("2030-06-05T12:00:00Z") }, id: { notIn: ["test-outreach"] },
    bookingProspects: { none: prospect },
    campaignRecipients: { none: { AND: [recipient, { prospect }] } }
  });
});

test("venue actions use artist-scoped active stages and suppress opening reminders after a real pitch", async () => {
  const nextContactAt = new Date("2030-06-15T12:00:00Z");
  const venues = [
    { id: "example-hall", name: "Example Hall", programmingMonths: [7], nextContactAt },
    { id: "example-room", name: "Example Room", programmingMonths: [7], nextContactAt: null }
  ];
  const scoped = (read) => async ({ where }) => {
    assert.equal(where.artistId, active);
    return read(where);
  };
  const actions = await venuePipelineActions({
    venue: { findMany: scoped((where) => {
      if (!where.nextContactAt) return venues;
      assert.equal(where.nextContactAt.lte, now);
      assert.deepEqual(where.opportunities.none, { artistId: active, stage: { in: ["conversation", "offer", "hold", "confirmed"] } });
      return venues.slice(0, 1);
    }) },
    managerSettings: { findUnique: scoped(() => ({ timezone: "UTC" })) },
    bookingOpportunity: { findMany: scoped(() => []) },
    bookingProspect: { findMany: scoped(() => []) },
    bookingAgentAction: { findMany: scoped(() => []) },
    bookingCampaignDelivery: { findMany: scoped((where) => {
      assert.equal(where.status, "sent");
      return [{ sentAt: now, recipient: { prospect: { venueId: "example-hall" }, opportunity: null } }];
    }) }
  }, active, now);
  assert.deepEqual(actions.venue_recontact_due.items.map(({ id }) => id), ["example-hall"]);
  assert.deepEqual(actions.venue_season_opening.items.map(({ id, detail }) => [id, detail]), [["example-room", "Books from July"]]);
});
