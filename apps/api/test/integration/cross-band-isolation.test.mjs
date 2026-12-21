import "reflect-metadata";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NestFactory } from "@nestjs/core";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import { routes } from "../artist-routes.mjs";
import session from "../../dist/auth/session-cookie.js";
import prisma from "../../dist/prisma/prisma.service.js";
import queue from "../../dist/queue/storyboard-queue.service.js";
import scheduler from "../../dist/booking-agent/booking-agent.scheduler.js";
import pkce from "../../dist/integrations/oauth-pkce-store.js";
import upload from "../../dist/social/social-media-upload-adapter.js";

const secret = randomUUID();
Object.assign(process.env, {
  DATABASE_URL: requireTestDatabaseUrl(), NODE_ENV: "test", SESSION_SECRET: secret,
  WEB_URL: "http://localhost:3000", REDIS_URL: "redis://localhost:6379",
  ENABLE_QUEUE_WORKER: "false", OPENAI_ENABLED: "false", AUTH_DEV_BYPASS: "false"
});
const { AppModule } = await import("../../dist/app.module.js");

async function seedRecords(db, artistId, operatorId) {
  const now = new Date();
  const name = "Band B only";
  const city = "Chicago";
  const title = name;
  const email = "b@example.test";
  const workstream = "live";
  const ids = {};
  async function add(key, model, data, scoped = true) {
    const row = await db[model].create({ data: scoped ? { artistId, ...data } : data });
    ids[key] = row.id;
    return row;
  }
  await add("venues", "venue", { name, city });
  await add("contacts", "contact", { fullName: name });
  await add("booking-organizations", "bookingOrganization", { name });
  const opportunity = await add("booking-opportunities", "bookingOpportunity", { title });
  await add("booking-prospects", "bookingProspect", { name, city, kind: "venue" });
  await add("market-sprints", "bookingMarketSprint", { name, city });
  await add("booking-campaigns", "bookingCampaign", { name, subjectTemplate: title, bodyTemplate: title });
  await add("recipientId", "bookingCampaignRecipient", {
    campaignId: ids["booking-campaigns"], prospectId: ids["booking-prospects"]
  }, false);
  await add("booking-replies", "bookingReply", {
    recipientId: ids.recipientId, providerMessageId: randomUUID(), providerThreadId: randomUUID(), fromEmail: email, receivedAt: now
  });
  await add("booking-agent/opt-outs", "bookingOptOut", { kind: "email", value: email, source: "manual" });
  await add("tasks", "task", { title });
  await add("prerequisiteTaskId", "task", { title: "Prerequisite" });
  await add("dependency", "taskDependency", { taskId: ids.tasks, prerequisiteTaskId: ids.prerequisiteTaskId });
  await add("approvals", "approvalRequest", { title, actionType: "test", payload: {} });
  await add("workflow/notifications", "workflowNotification", { title, body: title, recipientOperatorId: operatorId, kind: "approval_created" });
  const event = await add("events", "bandEvent", { title, type: "gig", startsAt: now });
  await add("itemId", "eventScheduleItem", { eventId: event.id, title, startsAt: now }, false);
  await add("projects", "artistProject", { name, type: "tour" });
  await add("songs", "song", { title });
  const setlist = await add("setlists", "setlist", { name });
  await add("deals", "dealOffer", { title });
  await add("agreementId", "agreement", { title, dealOfferId: ids.deals, version: 1, renderedText: title });
  await add("expenses", "expense", { category: "other", description: title, amountMinor: 100, incurredAt: now });
  await add("invoices", "invoice", { number: "001", recipientName: name, subtotalMinor: 100, totalMinor: 100 });
  await add("settlements", "settlement", { eventId: event.id });
  await add("merch/items", "merchItem", { name, priceMinor: 100 });
  await add("merch/sales", "merchSale", { itemId: ids["merch/items"], quantity: 1, unitPriceMinor: 100 });
  await add("manager/members", "bandMember", { name });
  const bandMemberId = ids["manager/members"];
  await add("members/unavailability", "memberUnavailability", { bandMemberId, startsOn: now, endsOn: now });
  await add("time-off/rules", "memberUnavailabilityRule", { bandMemberId, startsOn: now, frequency: "weekly", weekday: 1 });
  await add("ledger/entries", "memberLedgerEntry", { bandMemberId, kind: "payment", amountMinor: 100, occurredOn: now });
  await add("manager/conversations", "managerConversation", { title });
  await add("manager/goals", "managerGoal", { title, workstream });
  await add("manager/initiatives", "managerInitiative", { title, workstream });
  await add("manager/decisions", "managerDecision", { title, workstream, options: [] });
  await add("manager/memory", "managerMemoryFact", { key: "test", value: name, sourceType: "manual" });
  await add("band-memory", "bandMemoryRule", { text: name, createdByOperatorId: operatorId });
  await add("manager/social-weekly-plans", "socialWeeklyPlan", { weekStart: now, items: [] });
  await add("manager/social-analytics-snapshots", "socialAnalyticsSnapshot", { capturedAt: now, platform: "facebook", metrics: {} });
  await add("fans", "fan", { email, consent: true, consentAt: now });
  await add("networking/connections", "networkConnection", { name, nameKey: name, kind: "band" });
  const connectionId = ids["networking/connections"];
  await add("touchId", "networkTouch", { connectionId, kind: "note", occurredAt: now, summary: title });
  await add("entryId", "networkLedgerEntry", { connectionId, direction: "we_owe", what: title, openedOn: now });
  const file = { filename: "fixture.jpg", mimeType: "image/jpeg" };
  await add("assets", "bandAsset", { ...file, kind: "photo", title, byteSize: 1, sha256: "0".repeat(64), storageKey: randomUUID() });
  await add("social/media", "socialMediaAsset", { ...file, kind: "photo", publicUrl: "https://example.test/fixture.jpg" });
  await add("selectionId", "socialPageSelection", { operatorId, encryptedPayload: "fixture", expiresAt: now });
  await add("social/posts", "socialPost", { note: title, voiceKey: "unknown" });
  Object.assign(ids, {
    "booking/opportunities": opportunity.id, "exports/events": event.id, eventId: event.id, bandMemberId, venueId: ids.venues
  });
  const patches = {
    "/band-memory/:id": { enabled: false },
    "/assets/:id": { title }, "/booking-campaigns/:id": { name },
    "/booking-campaigns/:id/recipients/:recipientId": { outcomeNote: name },
    "/booking-opportunities/:id": { title },
    "/booking-opportunities/:id/stage": { stage: "outreach", expectedUpdatedAt: opportunity.updatedAt },
    "/booking-organizations/:id": { name }, "/booking-prospects/:id": { name },
    "/booking-replies/:id": { processingStatus: "reviewed" }, "/contacts/:id": { fullName: name },
    "/deals/:id": { title }, "/events/:id": { title },
    "/events/:id/participants": { bandMemberId, response: "available" },
    "/events/:id/schedule/:itemId": { title }, "/expenses/:id": { description: name },
    "/fans/:id": { name }, "/invoices/:id": { recipientName: name },
    "/manager/decisions/:id": { title }, "/manager/goals/:id": { title },
    "/manager/initiatives/:id": { title }, "/manager/members/:id": { name },
    "/manager/memory/:id": { value: name }, "/market-sprints/:id": { name },
    "/merch/items/:id": { name }, "/networking/connections/:id": { name },
    "/networking/ledger/:entryId": { settledOn: "2030-01-01" }, "/projects/:id": { name },
    "/setlists/:id": { name, expectedUpdatedAt: setlist.updatedAt }, "/settlements/:id": { grossMinor: 100 },
    "/show-money/:eventId": { guaranteeMinor: 100, expectedUpdatedAt: event.updatedAt },
    "/songs/:id": { title }, "/tasks/:id": { title }, "/venue-relationships/:venueId": { tier: null },
    "/venues/:id": { name }, "/workflow/notifications/:id/read": {},
    "/approvals/:id/card": { decision: "reject", expectedRevision: 1, contentHash: "a".repeat(64), mailbox: "mock", idempotencyKey: "cross-band-card-attempt" },
    "/approvals/:id/content": { expectedRevision: 1, idempotencyKey: "cross-band-edit-attempt", body: "Cross band edit attempt" }
  };
  return { ids, patches };
}

test("an A-only owner cannot select band B or access B records inside band A", async (t) => {
  // Keep the real HTTP guards, controllers, services and PostgreSQL. No workers or provider connections.
  t.mock.method(queue.StoryboardQueueService.prototype, "onModuleInit", () => {});
  t.mock.method(scheduler.BookingAgentScheduler.prototype, "onApplicationBootstrap", () => {});
  t.mock.method(pkce.OAuthPkceStore.prototype, "onModuleInit", () => {});
  const app = await NestFactory.create(AppModule, new upload.SocialMediaUploadAdapter(), { logger: false, abortOnError: false });
  const db = app.get(prisma.PrismaService).client;
  const artists = [], operators = [];
  t.after(async () => {
    try {
      await db.bookingCampaign.deleteMany({ where: { artistId: { in: artists } } });
      await db.memberLedgerEntry.deleteMany({ where: { artistId: { in: artists } } });
      await db.artist.deleteMany({ where: { id: { in: artists } } });
      await db.operator.deleteMany({ where: { id: { in: operators } } });
    } finally { await app.close(); }
  });
  const http = app.getHttpAdapter().getInstance();
  const registered = new Set();
  http.addHook("onRoute", ({ method, url }) => {
    if (method !== "HEAD") registered.add(method + " " + url);
  });
  await app.init();
  await http.ready();
  assert.deepEqual(registered, new Set(routes.map(({ key }) => key)), "controller inventory differs from Fastify");
  for (const name of ["A", "B"]) {
    const artist = await db.artist.create({ data: { name, slug: randomUUID() } });
    artists.push(artist.id);
    const operator = await db.operator.create({ data: { email: randomUUID() + "@example.test" } });
    operators.push(operator.id);
    await db.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  }
  const [a, b] = artists;
  const { ids, patches } = await seedRecords(db, b, operators[1]);
  const token = session.signSessionPayload({
    v: 1, operatorId: operators[0], currentArtistId: a, iat: Date.now(), exp: Date.now() + 600000
  }, secret);
  const headers = { cookie: session.SESSION_COOKIE_NAME + "=" + token, origin: process.env.WEB_URL };
  const control = await http.inject({ method: "GET", url: "/venues", headers });
  assert.equal(control.statusCode, 200);
  assert.deepEqual(control.json(), []);
  const failures = [];
  let probes = 0;
  for (const { verb: method, path, key, exempt } of routes) {
    if (exempt || !["GET", "PATCH", "DELETE"].includes(method)) continue;
    const prefix = path.slice(1).split("/:")[0];
    const url = path.replace(/:(\w+)/g, (_, param) => {
      if (param === "provider") return "meta";
      const id = ids[param === "id" ? prefix : param];
      assert.ok(id, "Seed a B record for " + key);
      return id;
    });
    const record = path.includes(":") && !path.includes(":provider");
    if (record && method === "PATCH") assert.ok(patches[path], "Provide a valid PATCH for " + key);
    // Exercise the explicit tenant selector AND the service's own record lookup.
    for (const target of record ? [b, a] : [b]) {
      const query = {};
      if (path === "/booking-prospects/discover") query.city = "Chicago";
      if (path.startsWith("/integrations/google") || path.startsWith("/memberships")) query.artistId = b;
      if (path === "/memberships" && method === "DELETE") query.operatorId = operators[1];
      const payload = method === "PATCH" ? (path === "/memberships"
        ? { artistId: b, operatorId: operators[1], role: "member" } : patches[path] ?? {}) : undefined;
      const response = await http.inject({ method, url, headers: { ...headers, "x-artist-id": target }, query, payload });
      probes++;
      if (![403, 404].includes(response.statusCode) || response.body.includes("Cannot " + method)) {
        failures.push([key, target === a ? "B record" : "B band", response.statusCode, response.body.slice(0, 220)]);
      }
    }
  }
  t.diagnostic(`${probes - failures.length}/${probes} probes denied with 403 or 404`);
  assert.deepEqual(failures, []);
});
