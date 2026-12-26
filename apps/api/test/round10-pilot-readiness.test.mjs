import "reflect-metadata";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import admin from "../dist/admin/admin-bands.controller.js";
import bandsService from "../dist/admin/admin-bands.service.js";
import auth from "../dist/auth/auth.service.js";
import prisma from "../dist/prisma/prisma.service.js";
import auditMod from "../dist/audit/audit.service.js";
import usage from "../dist/common/artist-ai-usage.js";
import switches from "../dist/common/band-kill-switches.js";
import processorMod from "../dist/workflow-automation/workflow-job-processor.service.js";
import proof from "../dist/summary/monthly-summary.service.js";

const { AdminBandsController } = admin;
const { AdminBandsService, adminBandsPayloadLeaksContent } = bandsService;
const { AuditService } = auditMod;
const { reserveAiUsage } = usage;
const {
  AI_DISABLED_MESSAGE,
  INTEGRATIONS_PAUSED_MESSAGE,
  pauseOutboundAdapters,
  readBandKillSwitches
} = switches;
const { WorkflowJobProcessorService } = processorMod;
const { MonthlySummaryService } = proof;

const CONTENT_KEYS = [
  "email", "emails", "pitch", "pitches", "message", "messages", "song", "songs",
  "note", "notes", "venue", "venues", "contact", "contacts", "fromEmail", "body", "snippet"
];

function keysOf(value, found = []) {
  if (!value || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    for (const item of value) keysOf(item, found);
    return found;
  }
  for (const [key, nested] of Object.entries(value)) {
    found.push(key);
    keysOf(nested, found);
  }
  return found;
}

async function adminApp(t, { audits, prismaClient, recentFailures = [] }) {
  const config = { PLATFORM_ADMIN_EMAIL: "admin@example.test", BOOTSTRAP_OWNER_EMAIL: "owner@example.test" };
  const module = await Test.createTestingModule({
    controllers: [AdminBandsController],
    providers: [
      { provide: ConfigService, useValue: { get: (key) => config[key] } },
      AdminBandsService,
      { provide: AuditService, useValue: { log: async (entry) => { audits.push(entry); return entry; } } },
      { provide: prisma.PrismaService, useValue: { client: prismaClient } },
      { provide: (await import("../dist/queue/storyboard-queue.service.js")).default.StoryboardQueueService, useValue: { recentFailures: async () => recentFailures } },
      { provide: auth.AuthService, useValue: {
        parseSessionFromRequest: (req) => req.headers.user && { operatorId: req.headers.user },
        loadOperatorOrThrow: async (id) => ({ id, email: id }),
        isDevBypassSession: () => false
      } }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter());
  t.after(() => app.close());
  await app.init();
  return app;
}

function bandPrisma(overrides = {}) {
  const plan = {
    artistId: "band-1",
    plan: "pilot",
    limits: {},
    aiDisabled: false,
    jobsPaused: false,
    integrationsPaused: false,
    killSwitchReason: null,
    killSwitchUpdatedAt: null,
    ...overrides.plan
  };
  return {
    artist: {
      findMany: async () => [{ id: "band-1", slug: "example-band", name: "Example Band" }],
      findUnique: async ({ where }) => where.id === "band-1" ? { id: "band-1" } : null
    },
    artistPlan: {
      findMany: async () => [plan],
      findUnique: async () => plan,
      upsert: async ({ update }) => Object.assign(plan, update)
    },
    artistAiUsageDaily: {
      groupBy: async () => [{ artistId: "band-1", _sum: { calls: 3, inputTokens: 10, outputTokens: 4 } }]
    },
    integrationConnection: {
      findMany: async () => [{ artistId: "band-1", status: "active", healthStatus: "healthy", accountLabel: "secret@example.test" }]
    },
    ...overrides.client
  };
}

test("GET /admin/bands rejects non-platform-admins with 403 and never leaks band content keys", async (t) => {
  const audits = [];
  const app = await adminApp(t, { audits, prismaClient: bandPrisma() });
  const read = (user) => app.inject({ method: "GET", url: "/admin/bands", headers: user ? { user } : {} });
  assert.equal((await read()).statusCode, 401);
  assert.equal((await read("owner@example.test")).statusCode, 403);
  assert.equal(audits.length, 0);
  const response = await read("admin@example.test");
  assert.equal(response.statusCode, 200);
  const payload = response.json();
  assert.equal(adminBandsPayloadLeaksContent(payload), false);
  for (const key of keysOf(payload)) {
    assert.equal(CONTENT_KEYS.includes(key), false, `leaked key ${key}`);
  }
  assert.equal(payload.bands[0].name, "Example Band");
  assert.equal(payload.bands[0].usage.aiCalls, 3);
  assert.doesNotMatch(JSON.stringify(payload), /secret@example\.test|pitch|venue contact/i);
});

test("admin band views and kill-switch toggles write audit events", async (t) => {
  const audits = [];
  const client = bandPrisma();
  const app = await adminApp(t, { audits, prismaClient: client });
  const headers = { user: "admin@example.test" };
  assert.equal((await app.inject({ method: "GET", url: "/admin/bands", headers })).statusCode, 200);
  assert.equal(audits[0].action, "admin.bands.viewed");
  const denied = await app.inject({
    method: "PATCH",
    url: "/admin/bands/band-1/kill-switches",
    headers: { user: "owner@example.test" },
    payload: { aiDisabled: true }
  });
  assert.equal(denied.statusCode, 403);
  const toggled = await app.inject({
    method: "PATCH",
    url: "/admin/bands/band-1/kill-switches",
    headers,
    payload: { aiDisabled: true, jobsPaused: true, integrationsPaused: true, reason: "pilot pause" }
  });
  assert.equal(toggled.statusCode, 200);
  assert.equal(toggled.json().aiDisabled, true);
  assert.equal(audits.at(-1).action, "admin.bands.kill_switch.updated");
  assert.equal(audits.at(-1).metadata.aiDisabled, true);
});

test("aiDisabled refuses AI reservation with 403 and writes no quota row", async () => {
  let queries = 0;
  await assert.rejects(
    () => reserveAiUsage(
      { client: {
        artistPlan: { findUnique: async () => ({ limits: {}, aiDisabled: true }) },
        $queryRaw: async () => { queries += 1; return []; }
      } },
      { get: () => undefined },
      "band-1",
      "manager"
    ),
    (error) => {
      assert.equal(error.getStatus(), 403);
      assert.equal(error.message, AI_DISABLED_MESSAGE);
      return true;
    }
  );
  assert.equal(queries, 0);
});

test("missing ArtistPlan schema during rollout leaves kill switches off", async () => {
  const missing = Object.assign(new Error("missing"), { code: "P2021" });
  const switchesOff = await readBandKillSwitches({
    client: { artistPlan: { findUnique: async () => { throw missing; } } }
  }, "band-1");
  assert.deepEqual(switchesOff, {
    aiDisabled: false, jobsPaused: false, integrationsPaused: false,
    killSwitchReason: null, killSwitchUpdatedAt: null
  });
});

test("jobsPaused skips fan-out targets and queued band jobs without throwing", async () => {
  const processor = new WorkflowJobProcessorService(
    { client: {
      artist: { findMany: async () => [{ id: "band-1" }, { id: "band-2" }] },
      artistPlan: {
        findMany: async ({ where }) => where.jobsPaused ? [{ artistId: "band-1" }] : [],
        findUnique: async ({ where }) => where.artistId === "band-1"
          ? { aiDisabled: false, jobsPaused: true, integrationsPaused: false }
          : { aiDisabled: false, jobsPaused: false, integrationsPaused: false }
      }
    } },
    { log: async () => {} },
    { get: () => undefined },
    {}, {}, {}, {}, {}, {}, {}, {}, {}, {}
  );
  assert.deepEqual(await processor.scanTargets("digest.generate.daily", new Date()), ["band-2"]);
  const skipped = await processor.process({ name: "digest.generate.daily", data: { artistId: "band-1", windowMs: Date.now() } });
  assert.deepEqual(skipped, { ok: true, skipped: true, reason: "jobsPaused" });
});

test("jobsPaused still lets the daily scan queue owner-requested band deletion when due", async () => {
  const now = new Date("2027-01-09T18:00:00Z");
  const processor = new WorkflowJobProcessorService({ client: {
    artist: { findMany: async ({ where }) => {
      assert.deepEqual(where, { deletionRequestedAt: { not: null }, deletionScheduledFor: { lte: now } });
      return [{ id: "paused-band" }];
    } },
    artistPlan: { findMany: async () => [{ artistId: "paused-band" }] }
  } });
  assert.deepEqual(await processor.scanTargets("band.deletion.execute", now), ["paused-band"]);
});

test("integrationsPaused blocks outbound adapter writes and leaves reads alone", async () => {
  const registry = pauseOutboundAdapters({
    gmail: {
      id: "gmail", mode: "mock",
      draftMessage: async () => ({ draftId: "d", preview: "x" }),
      sendMessage: async () => ({ messageId: "m", preview: "x" }),
      getTrackedThread: async () => []
    },
    calendar: { id: "google-calendar", mode: "mock", proposeHold: async () => ({ eventId: "e", htmlLink: null }) },
    drive: {
      id: "google-drive", mode: "mock",
      uploadDraftMeta: async () => ({ fileId: "f", viewUrl: "u" }),
      ensureStoryboardFolder: async () => ({ folderId: "f", webViewLink: null }),
      listFolderFiles: async () => []
    },
    bandsintown: {}, ticketmaster: {}, youtube: {}, spotify: {}
  });
  await assert.rejects(() => registry.gmail.sendMessage({ to: "a", subject: "s", body: "b" }), (error) => {
    assert.equal(error.getStatus(), 403);
    assert.equal(error.message, INTEGRATIONS_PAUSED_MESSAGE);
    return true;
  });
  await assert.rejects(() => registry.calendar.proposeHold({ title: "t", start: "s", end: "e" }), (error) => {
    assert.equal(error.getStatus(), 403);
    assert.equal(error.message, INTEGRATIONS_PAUSED_MESSAGE);
    return true;
  });
  assert.deepEqual(await registry.gmail.getTrackedThread("thread"), []);
  const paused = await readBandKillSwitches({
    client: { artistPlan: { findUnique: async () => ({ integrationsPaused: true }) } }
  }, "band-1");
  assert.equal(paused.integrationsPaused, true);
});

test("integrationsPaused skips invite system mail without sending", async () => {
  const { InvitesService } = (await import("../dist/memberships/invites.service.js")).default;
  let sends = 0;
  const invites = [];
  const service = new InvitesService(
    { client: {
      artistMembershipInvite: {
        findFirst: async () => null,
        create: async ({ data }) => { const row = { id: "invite-1", ...data }; invites.push(row); return row; },
        update: async ({ where, data }) => Object.assign(invites.find((row) => row.id === where.id), data)
      },
      artist: { findUnique: async () => ({ name: "Test Band" }) },
      artistPlan: { findUnique: async () => ({ integrationsPaused: true }) }
    } },
    { log: async () => ({}) },
    { assertOwner: async () => {} },
    {},
    { get: () => 14, getOrThrow: () => "https://app.example.test" },
    { enqueueInviteSend: async () => {} },
    { send: async () => { sends += 1; return { status: "sent", adapter: "http" }; } }
  );
  const created = await service.createInvite({
    artistId: "band-1", email: "player@example.test", role: "member",
    actorOperatorId: "owner", actorLabel: "owner@example.test", sendViaSystemMail: true
  });
  assert.equal(sends, 0);
  assert.equal(created.deliveryChannel, "skipped");
  assert.equal(invites[0].deliveryChannel, "skipped");
});

test("anonymized proof output contains zero band, venue, or email strings and never auto-publishes", async () => {
  const identity = {
    artist: { name: "Rad Dad", slug: "rad-dad" },
    members: [{ name: "Alex Rivera", email: "alex@example.test" }],
    venues: [{ name: "The Blue Room" }],
    contacts: [{ name: "Pat Booker", email: "pat@example.test" }]
  };
  const service = new MonthlySummaryService({
    client: {
      bookingCampaignDelivery: { count: async () => 4 },
      bookingReply: { count: async () => 2 },
      bandEvent: { count: async () => 1 },
      settlement: { findMany: async () => [{ netMinor: 12500, currency: "USD" }] },
      memberSplit: { findMany: async () => [{ amountMinor: 8000 }] },
      artist: { findUnique: async () => identity.artist },
      bandMember: { findMany: async () => identity.members },
      venue: { findMany: async () => identity.venues },
      contact: { findMany: async () => identity.contacts }
    }
  }, { log: async () => ({}) });

  const summary = await service.build("band-1", "2026-12", new Date("2026-12-20T00:00:00.000Z"));
  assert.equal(summary.pitchesSent, 4);
  assert.equal(summary.proof.published, false);
  assert.equal(summary.proof.pendingOwnerApproval, true);

  const draft = await service.draftProof("band-1", { id: "owner", email: "owner@example.test" }, "2026-12");
  assert.equal(draft.status, "draft");
  assert.equal(draft.pendingOwnerApproval, true);
  assert.equal(draft.published, false);
  const blob = JSON.stringify(draft).toLowerCase();
  for (const token of ["rad dad", "rad-dad", "alex rivera", "alex@example.test", "the blue room", "pat booker", "pat@example.test"]) {
    assert.equal(blob.includes(token), false, token);
  }
  const page = readFileSync(new URL("../../web/src/app/(app)/summary/monthly-what-worked.tsx", import.meta.url), "utf8");
  assert.match(page, /never publishes/);
  assert.doesNotMatch(page, /publishProof|auto-publish|public page/i);
});

test("round 10 routes stay registered as platform-admin exemptions", () => {
  const routes = readFileSync(new URL("./artist-routes.mjs", import.meta.url), "utf8");
  assert.match(routes, /GET \/admin\/bands/);
  assert.match(routes, /PATCH \/admin\/bands\/:artistId\/kill-switches/);
});
