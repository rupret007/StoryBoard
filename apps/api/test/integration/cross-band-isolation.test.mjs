import "reflect-metadata";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NestFactory } from "@nestjs/core";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import { artistChecks, indirectArtistChecks, schemaModels } from "../../../../scripts/artist-audit-checks.mjs";
import { runCheck } from "../../../../scripts/audit-artist-references.mjs";
import { routes } from "../artist-routes.mjs";
import session from "../../dist/auth/session-cookie.js";
import prisma from "../../dist/prisma/prisma.service.js";
import queue from "../../dist/queue/storyboard-queue.service.js";
import scheduler from "../../dist/booking-agent/booking-agent.scheduler.js";
import pkce from "../../dist/integrations/oauth-pkce-store.js";
import upload from "../../dist/social/social-media-upload-adapter.js";

import { assertZeroProviderCalls } from "../../../../scripts/test/helpers/nock-zero-call.mjs";
import pitch from "../../../../packages/shared/test/fixtures/outreach/pet-shop-fixed.json" with { type: "json" };
import hash from "../../dist/approvals/approval-content-hash.js";
import { classifySocialInbox, draftSocialInboxReply } from "@storyboard/shared";
const { approvalContentHash } = hash;

function guardedPitch(artistId, venueId) {
  return { artistId, title: "Pitch", sourceKey: "same-local-pitch", status: "pending", actionType: "outbound_email_batch",
    payload: { intent: pitch.intent, drafts: [{ venueId, message: {
      to: "buyer@example.test", subject: pitch.subject, body: pitch.body
    } }] } };
}

async function removeArtists(db, artists) {
  const where = { artistId: { in: artists } };
  // Campaign recipients restrict deletion of the band's prospects.
  await db.bookingCampaign.deleteMany({ where });
  assert.equal(await db.bookingCampaign.count({ where }), 0, "fixture campaigns survived teardown");
  await db.auditEvent.deleteMany({ where });
  await db.artist.deleteMany({ where: { id: { in: artists } } });
  assert.equal(await db.auditEvent.count({ where }), 0, "fixture audit events survived teardown");
}

function captureState(app, db, artists) {
  const jobs = [];
  const record = (...args) => jobs.push(structuredClone(args));
  app.get(queue.StoryboardQueueService).queue = { add: record, addBulk: record, upsertJobScheduler: record, close() {} };
  return async () => {
    const rows = {};
    // JSON-LD exports are generated directly from the artist, event and venue.
    for (const model of ["bookingReply", "bandMemoryRule", "approvalRequest", "approvalDecision", "outreachGuardrailReport",
      "auditEvent", "bandEvent", "venue", "artist"]) {
      rows[model] = await db[model].findMany({
        where: { [model === "artist" ? "id" : "artistId"]: { in: artists } }, orderBy: { id: "asc" }
      });
    }
    rows.socialReplyDraft = await db.socialReplyDraft.findMany({
      where: { inboxItem: { artistId: { in: artists } } }, orderBy: { id: "asc" }
    });
    return { rows, jobs: structuredClone(jobs) };
  };
}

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
  await add("routines", "bandRoutine", {
    campaignId: ids["booking-campaigns"], campaignArtistId: artistId, sourceText: title,
    grammarVersion: "band_routine_v1", ruleJson: {}, timeZone: "America/Chicago",
    weekday: 1, hour: 9, minute: 0, dailyCap: 1, stopConditions: [],
    evidenceHash: "a".repeat(64), createdByOperatorId: operatorId
  });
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
  await add("approvals", "approvalRequest", guardedPitch(artistId, ids.venues));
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
  const comment = await add("commentId", "socialInboxItem", {
    platform: "instagram", kind: "comment", externalId: "foreign-comment", authorLabel: name,
    body: "Great show!", triage: "thanks", needsReply: true
  });
  const drafted = draftSocialInboxReply({
    voice: "unknown", triage: classifySocialInbox("Great show!"), platform: "instagram",
    message: "Great show!", confirmedFacts: [], excludeNames: ["B", "Jeff", "BandDuder"]
  });
  await add("draftId", "socialReplyDraft", {
    inboxItemId: comment.id, body: drafted.body, status: drafted.status
  }, false);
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
      await db.memberLedgerEntry.deleteMany({ where: { artistId: { in: artists } } });
      await removeArtists(db, artists);
      await db.operator.deleteMany({ where: { id: { in: operators } } });
    } finally { await app.close(); }
  });
  const http = app.getHttpAdapter().getInstance();
  const registered = new Set();
  const expected = new Set(routes.map(({ key }) => key));
  http.addHook("onRoute", ({ method, url }) => {
    const key = method + " " + url;
    if (method === "HEAD" && expected.has("GET " + url) && !expected.has(key)) return;
    registered.add(key);
  });
  await app.init();
  await http.ready();
  assert.deepEqual(registered, expected, "controller inventory differs from Fastify");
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
  const snapshot = captureState(app, db, artists);
  const before = await snapshot();
  // First prove this is a real, actionable draft on B. A blocked fixture could hide a broken scope check.
  const ownerB = session.signSessionPayload({
    v: 1, operatorId: operators[1], currentArtistId: b, iat: Date.now(), exp: Date.now() + 600000
  }, secret);
  const review = "/manager/social-inbox/comment-review/";
  const authorized = await http.inject({
    method: "GET", url: review + ids.draftId,
    headers: { ...headers, cookie: session.SESSION_COOKIE_NAME + "=" + ownerB, "x-artist-id": b }
  });
  assert.equal(authorized.statusCode, 200, authorized.body);
  assert.equal(authorized.json().itemId, ids.commentId);
  const payloadA = { ...authorized.json(), artistId: a, operatorId: operators[0] };
  const attempt = draftId => http.inject({
    method: "POST", url: review + draftId + "/approve", headers: { ...headers, "x-artist-id": a },
    payload: { ...payloadA, draftId }
  });
  for (const change of [{ action: "skip" }, { action: "edit", reply: "Thanks for listening!" }]) {
    const revise = draftId => http.inject({
      method: "POST", url: review + draftId + "/revise", headers: { ...headers, "x-artist-id": a },
      payload: { ...change, review: { ...payloadA, draftId } }
    });
    const denied = await revise(ids.draftId);
    const missing = await revise(randomUUID());
    assert.equal(denied.statusCode, 409);
    assert.deepEqual(denied.body, missing.body);
    assert.equal(missing.statusCode, denied.statusCode);
  }
  const foreign = await attempt(ids.draftId);
  const absent = await attempt(randomUUID());
  assert.equal(foreign.statusCode, 404);
  assert.deepEqual([foreign.statusCode, foreign.body], [absent.statusCode, absent.body]);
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
      if (target === a) {
        const missing = await http.inject({ method, url: path.replace(/:\w+/g, () => randomUUID()),
          headers: { ...headers, "x-artist-id": a }, query, payload });
        assert.equal(response.statusCode, 404, key);
        assert.deepEqual([response.statusCode, response.body], [missing.statusCode, missing.body], key);
      } else if (response.statusCode !== 403) {
        failures.push([key, "B band", response.statusCode, response.body.slice(0, 220)]);
      }
    }
  }
  t.diagnostic(`${probes - failures.length}/${probes} probes denied (403 for band selection, 404 for records)`);
  assert.deepEqual(failures, []);
  assert.deepEqual(await snapshot(), before);
});

test("dual-member foreign writes, exports and guardrails match missing records without side effects", async (t) => {
  // The operator genuinely belongs to BOTH bands. A handler that resolves
  // ownership from "any of the operator's memberships" instead of the one
  // artistId actually resolved for this request would wrongly let this
  // through; a single-membership operator could never expose that bug.
  t.mock.method(queue.StoryboardQueueService.prototype, "onModuleInit", () => {});
  t.mock.method(scheduler.BookingAgentScheduler.prototype, "onApplicationBootstrap", () => {});
  t.mock.method(pkce.OAuthPkceStore.prototype, "onModuleInit", () => {});
  const app = await NestFactory.create(AppModule, new upload.SocialMediaUploadAdapter(), { logger: false, abortOnError: false });
  const db = app.get(prisma.PrismaService).client;
  const artists = [], operators = [];
  t.after(async () => {
    try {
      await removeArtists(db, artists);
      await db.operator.deleteMany({ where: { id: { in: operators } } });
    } finally { await app.close(); }
  });
  const http = app.getHttpAdapter().getInstance();
  await app.init();
  await http.ready();

  for (const name of ["Dual A", "Dual B"]) {
    const artist = await db.artist.create({ data: { name, slug: randomUUID() } });
    artists.push(artist.id);
  }
  const [a, b] = artists;
  const operator = await db.operator.create({ data: { email: randomUUID() + "@example.test" } });
  operators.push(operator.id);
  await db.artistMembership.create({ data: { artistId: a, operatorId: operator.id, role: "owner" } });
  await db.artistMembership.create({ data: { artistId: b, operatorId: operator.id, role: "owner" } });

  const campaign = await db.bookingCampaign.create({ data: { artistId: b, name: "Tour", subjectTemplate: "Show", bodyTemplate: "Hi" } });
  const prospect = await db.bookingProspect.create({ data: { artistId: b, kind: "venue", name: "Club", city: "Chicago" } });
  const recipient = await db.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id } });
  const inbound = await db.bookingReply.create({ data: { artistId: b, recipientId: recipient.id, fromEmail: "buyer@example.test",
    providerThreadId: randomUUID(), providerMessageId: randomUUID(), receivedAt: new Date() } });
  const bRule = await db.bandMemoryRule.create({ data: { artistId: b, text: "Band B only rule", createdByOperatorId: operator.id } });
  const venue = await db.venue.create({ data: { artistId: b, name: "Club", city: "Chicago" } });
  const event = await db.bandEvent.create({ data: { artistId: b, title: "Private show", type: "gig",
    status: "confirmed", venueId: venue.id, startsAt: new Date(), timezone: "America/Chicago", address: "1 Test St, Chicago, IL" } });
  const bApproval = await db.approvalRequest.create({ data: guardedPitch(b, venue.id) });
  const approved = { ...guardedPitch(b, venue.id), sourceKey: "approved-pitch", id: randomUUID(), status: "approved" };
  const executable = await db.approvalRequest.create({ data: { ...approved,
    approvedSnapshot: hash.freezeApproval(approved), contentHash: approvalContentHash(approved) } });
  const aVenue = await db.venue.create({ data: { artistId: a, name: "Club", city: "Chicago" } });
  await db.approvalRequest.create({ data: guardedPitch(a, aVenue.id) });

  const token = session.signSessionPayload({
    v: 1, operatorId: operator.id, currentArtistId: a, iat: Date.now(), exp: Date.now() + 600000
  }, secret);
  const resolvedIntoA = { cookie: session.SESSION_COOKIE_NAME + "=" + token, origin: process.env.WEB_URL };
  const resolvedIntoB = { ...resolvedIntoA, "x-artist-id": b };
  const snapshot = captureState(app, db, artists);
  const exportShow = () => http.inject({ method: "GET", url: `/exports/events/${event.id}/music-event.jsonld`, headers: resolvedIntoB });
  const exported = await exportShow();
  assert.equal(exported.statusCode, 200, exported.body);
  const before = await snapshot();
  const review = { expectedRevision: bApproval.revision, contentHash: approvalContentHash(bApproval), idempotencyKey: randomUUID() };
  await assertZeroProviderCalls(async () => {
    for (const [method, path, id, payload] of [
      ["PATCH", "/band-memory/:id", bRule.id, { enabled: false }],
      ["DELETE", "/band-memory/:id", bRule.id],
      ["PUT", "/venues/:id/do-not-contact", venue.id, { doNotContact: true, reason: "Private" }],
      ["GET", "/exports/events/:id/music-event.jsonld", event.id],
      ["GET", "/approvals/:id", bApproval.id],
      ["GET", "/approvals/:id/decisions", bApproval.id],
      ["GET", "/approvals/:id/guardrails", bApproval.id],
      ["POST", "/booking-replies/:id/answer-report", inbound.id, { action: "answer", channel: "text", version: "a".repeat(64) }],
      ["POST", "/approvals/:id/decide", bApproval.id, { ...review, decision: "approve" }],
      ["POST", "/approvals/:id/execute", executable.id, {
        expectedRevision: executable.revision, contentHash: executable.contentHash, idempotencyKey: randomUUID()
      }]
    ]) {
      const request = value => http.inject({ method, url: path.replace(":id", value), headers: resolvedIntoA, payload });
      const denied = await request(id);
      const missing = await request(randomUUID());
      assert.equal(denied.statusCode, 404, method + " " + path + " " + denied.body);
      assert.deepEqual([denied.statusCode, denied.body], [missing.statusCode, missing.body], path);
    }
  });
  assert.deepEqual(await snapshot(), before);
  assert.equal((await exportShow()).body, exported.body);
  const report = await http.inject({ method: "GET", url: `/approvals/${bApproval.id}/guardrails`, headers: resolvedIntoB });
  assert.equal(report.statusCode, 200, report.body);
  assert.equal(report.json().approvalId, bApproval.id);
  assert.equal(report.json().artistId, b);
  assert.equal(await db.outreachGuardrailReport.count({ where: { artistId: b, approvalId: bApproval.id } }), 1);

  // The same operator, explicitly switched into band B, can reach the same records —
  // proving the earlier denials were tenant scoping, not a lack of underlying access.
  const allowed = await Promise.all([
    http.inject({ method: "GET", url: `/approvals/${bApproval.id}`, headers: resolvedIntoB }),
    http.inject({ method: "GET", url: `/approvals/${bApproval.id}/decisions`, headers: resolvedIntoB }),
    http.inject({ method: "PATCH", url: `/band-memory/${bRule.id}`, headers: resolvedIntoB, payload: { enabled: false } })
  ]);
  for (const response of allowed) {
    assert.equal(response.statusCode, 200, `expected 200 while resolved into B, got ${response.statusCode}: ${response.body}`);
  }
});

test("fixture teardown removes audit events without an Artist foreign key", async () => {
  const service = new prisma.PrismaService();
  const db = service.client;
  const id = randomUUID();
  try {
    await db.artist.create({ data: { id, name: "Cleanup", slug: id } });
    await db.auditEvent.create({ data: { artistId: id, aggregateId: id, aggregateType: "Artist", action: "test", metadata: {} } });
    await removeArtists(db, [id]);
    assert.equal(await db.auditEvent.count({ where: { artistId: id } }), 0);
    assert.equal(await db.artist.count({ where: { id } }), 0);
  } finally {
    await db.auditEvent.deleteMany({ where: { artistId: id } });
    await db.artist.deleteMany({ where: { id } });
    await service.onModuleDestroy();
  }
});

test("generated checks catch SocialPostTarget, BandEvent.liveSetlistItem and SocialSendLog.target mismatches", async (t) => {
  // SocialPostTarget has no artistId of its own and (unlike the networking
  // tables) no same-band database trigger protects it. The generated audit
  // check in scripts/artist-audit-checks.mjs is the only thing that catches
  // a post from band A fanning out to an account that belongs to band B.
  const connectionString = requireTestDatabaseUrl();
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString });
  await client.connect();
  t.after(async () => {
    try { await client.query("ROLLBACK"); } finally { await client.end(); }
  });
  await client.query("BEGIN");

  const a = randomUUID(), b = randomUUID(), postId = randomUUID(), accountId = randomUUID(), targetId = randomUUID();

  await client.query('INSERT INTO "Artist" (id, name, slug, "createdAt", "updatedAt") VALUES ($1, $2, $2, now(), now())', [a, "Audit A"]);
  await client.query('INSERT INTO "Artist" (id, name, slug, "createdAt", "updatedAt") VALUES ($1, $2, $2, now(), now())', [b, "Audit B"]);
  await client.query(
    'INSERT INTO "SocialPost" (id, "artistId", note, "voiceKey", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, now(), now())',
    [postId, a, "Fixture post", "unknown"]
  );
  // The account belongs to band B while the post it is targeted from belongs to band A.
  await client.query(
    'INSERT INTO "SocialAccount" (id, "artistId", platform, "accountLabel", "externalAccountId", "voiceKey", scopes, "createdAt", "updatedAt") ' +
    "VALUES ($1, $2, $3, $4, $5, $6, ARRAY[]::text[], now(), now())",
    [accountId, b, "facebook", "Fixture account", randomUUID(), "unknown"]
  );
  await client.query(
    'INSERT INTO "SocialPostTarget" (id, "postId", "accountId", platform, caption, "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, now(), now())',
    [targetId, postId, accountId, "facebook", "Fixture caption"]
  );

  const models = schemaModels();
  // The existing externalPostId column is null. Treat it as an optional
  // first FK in this test metadata to exercise the real sibling comparison.
  const optionalFirst = structuredClone(models);
  optionalFirst.SocialPostTarget.fields.unshift({ name: "optional", type: "SocialPost",
    relationFromFields: ["externalPostId"], relationToFields: ["id"] });
  const sibling = indirectArtistChecks(optionalFirst).find(c => c.relation.startsWith("SocialPostTarget.post ↔ SocialPostTarget.account"));
  assert.deepEqual((await runCheck(client, sibling)).rows.map(row => row.recordId), [targetId]);
  const check = indirectArtistChecks(models).find((c) => c.relation === "SocialPostTarget.post ↔ SocialPostTarget.account (indirect ownership)");
  assert.ok(check, "expected a generated SocialPostTarget indirect-ownership check");
  const { total, rows } = await runCheck(client, check);
  assert.equal(total, 1, "the deliberately cross-band row must be caught exactly once");
  assert.equal(rows[0].recordId, targetId);
  assert.equal(rows[0].relatedId, accountId);
  assert.equal(rows[0].recordArtistId, a);
  assert.equal(rows[0].relatedArtistId, b);

  const setlist = randomUUID(), item = randomUUID(), event = randomUUID(), log = randomUUID();
  await client.query(`INSERT INTO "Setlist" (id, "artistId", name, "updatedAt") VALUES ($1,$2,'Set',now())`, [setlist, a]);
  await client.query(`INSERT INTO "SetlistItem" (id, "setlistId", "sortOrder") VALUES ($1,$2,1)`, [item, setlist]);
  await client.query(`INSERT INTO "BandEvent" (id, "artistId", title, type, "liveSetlistItemId", "updatedAt")
    VALUES ($1,$2,'Show','gig',$3,now())`, [event, b, item]);
  const otherPost = randomUUID();
  await client.query(`INSERT INTO "SocialPost" (id,"artistId",note,"voiceKey","updatedAt")
    VALUES ($1,$2,'Other','unknown',now())`, [otherPost, b]);
  await client.query(`INSERT INTO "SocialSendLog" (id,"artistId","postId","targetId","approvalRequestId",platform,
    "voiceKey",outcome,"requestSummary","durationMs","adapterMode")
    VALUES ($1,$2,$3,$4,$5,'facebook','unknown','simulated','{}',0,'mock')`, [log, b, otherPost, targetId, randomUUID()]);
  const generated = artistChecks(models);
  for (const [relation, recordId, relatedId] of [
    ["BandEvent.liveSetlistItem → SetlistItem", event, item],
    ["SocialSendLog.target → SocialPostTarget", log, targetId]
  ]) {
    assert.deepEqual(await runCheck(client, generated.find(c => c.relation === relation)), {
      total: 1, rows: [{ recordId, relatedId, recordArtistId: b, relatedArtistId: a }]
    });
  }
});
