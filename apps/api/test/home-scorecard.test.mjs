import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { defaultBandAutomationSettings } from "@storyboard/shared";
import prospects from "../dist/booking/booking-prospects.service.js";
import scorecards from "../dist/dashboard/home-scorecard.service.js";
import dashboardHome from "../dist/dashboard/dashboard-home.service.js";
import controllers from "../dist/dashboard/dashboard.controller.js";

const { HomeScorecardService } = scorecards;
const { DashboardHomeService } = dashboardHome;
const { DashboardController } = controllers;

const artistId = "a";
const prospect = { id: "prospect", artistId, sourceSystem: "ticketmaster", sourceRef: "venue:123",
  sourceMetadata: { discoverySources: { ticketmaster: { mode: "real" } } } };
const recipient = { id: "recipient", prospect, campaign: { artistId, id: "campaign" } };
const approvalFor = (to, messageId = "19a00123") => ({
  artistId, status: "executed", actionType: "outbound_email_send_batch",
  payload: {
    campaign: { campaignId: recipient.campaign.id, deliveryMode: "send_on_execution", recipients: [{ recipientId: recipient.id }] },
    drafts: [{ message: { to } }],
    executionResult: { gmailMode: "real", sent: [{ status: "sent", recipientId: recipient.id, messageId }] }
  }
});
const delivery = { artistId, recipient, approval: approvalFor("buyer@club.live"), status: "sent", sentAt: new Date(), providerMessageId: "19a00123" };
const reply = { artistId, recipient, providerMessageId: "19a00234", providerThreadId: "19a00123", fromEmail: "buyer@club.live" };
const show = { artistId, type: "gig", status: "confirmed" };
const log = { artistId, post: { note: "Announcement" }, postId: "post", targetId: "target", platform: "facebook", accountExternalId: "account",
  target: { postId: "post", platform: "facebook" }, externalPostId: "post123", adapterMode: "real",
  outcome: "sent", requestSummary: { deliveryState: "published" } };

function database(fixtures = {}) {
  const db = { artist: { findUniqueOrThrow: async ({ where }) => ({ slug: where.id === "sample" ? "demo-band" : "live" }) } };
  for (const model of ["bookingProspect", "bookingCampaignDelivery", "bookingReply", "bandEvent", "socialSendLog"]) {
    db[model] = { findMany: async ({ where, select, take, cursor }) => {
      // Discovery looks up saved refs without paging, so take is optional here.
      assert.ok(where.artistId && (take === undefined || take <= 250) && !select?.body);
      const rows = (fixtures[model] ?? []).map((row, i) => ({ id: String(i), ...row })).filter((row) => {
        if (where.artistId !== row.artistId) return false;
        if (model === "bookingCampaignDelivery") return row.status === where.status && (!where.sentAt || !!row.sentAt);
        if (model === "bandEvent") return row.type === where.type && where.status.in.includes(row.status);
        if (model === "socialSendLog") return row.adapterMode === where.adapterMode && row.outcome === where.outcome &&
          row.requestSummary.deliveryState === where.requestSummary.equals && where.platform.in.includes(row.platform);
        return true;
      });
      const offset = cursor ? rows.findIndex((row) => row.id === cursor.id) + 1 : 0;
      return rows.slice(offset, offset + take);
    } };
  }
  return db;
}

test("empty live bands have measured zeroes, scheduling stays unsupported and demo results have no numbers", async () => {
  const service = new HomeScorecardService({ client: database() });
  const live = await service.read("a");
  const sample = await service.read("sample");
  assert.equal(sample.workspace, "sample");
  for (const key of ["venuesResearched", "pitchesSent", "bookingReplies", "showsBooked", "postsPublished"]) {
    assert.deepEqual(live[key], { state: "available", value: 0 });
    assert.equal(sample[key].value, undefined);
  }
  assert.deepEqual(live.postsScheduled, { state: "not_tracked" });
});

test("only real discovery, provider receipts, qualifying gigs and published destinations count once", async () => {
  const client = database({
    bookingProspect: [prospect, prospect,
      { ...prospect, sourceRef: "venue:456", sourceMetadata: { signalType: "venue", providerId: "456" } },
      { ...prospect, sourceRef: "venue:mock-1", sourceMetadata: { signalType: "venue", providerId: "mock-1" } }, { ...prospect, sourceMetadata: null }, { ...prospect, sourceRef: "venue:2", notes: "fictional demo venue" }],
    bookingCampaignDelivery: [delivery, delivery, { ...delivery, sentAt: null, providerMessageId: "missing" },
      ...["pending", "drafted", "sending", "failed", "unknown"].map((status) => ({ ...delivery, status, providerMessageId: status })),
      ...["mock-sent-1", "unknown", null, "manual:1"].map((providerMessageId) => ({ ...delivery, providerMessageId })),
      { ...delivery, providerMessageId: "other", approval: approvalFor("buyer@example.com", "other") },
      { ...delivery, providerMessageId: "foreign", recipient: { ...recipient, prospect: { ...prospect, artistId: "b" } } }],
    bookingReply: [reply, reply, { ...reply, providerMessageId: "logged:1" }, { ...reply, providerMessageId: "demo-message" },
      { ...reply, providerMessageId: "second", recipient: { ...recipient, id: "demo-recipient" } }],
    bandEvent: [show, { ...show, status: "completed" }, { ...show, status: "hold" }, { ...show, status: "cancelled" },
      { ...show, type: "rehearsal" }, { ...show, title: "Sample data" }, { ...show, artistId: "b" }],
    socialSendLog: [log, log, { ...log, platform: "instagram", targetId: "ig", target: { ...log.target, platform: "instagram" } },
      { ...log, targetId: "other", adapterMode: "mock" }, { ...log, targetId: "missing", externalPostId: null },
      ...["private_upload", "processing", "simulated", "unknown", "draft_only"].map((deliveryState) =>
        ({ ...log, targetId: deliveryState, requestSummary: { deliveryState } }))]
  });
  const service = new HomeScorecardService({ client });
  const card = await service.read("a");
  assert.deepEqual([card.venuesResearched, card.pitchesSent, card.bookingReplies, card.showsBooked, card.postsPublished]
    .map((metric) => metric.value), [2, 1, 1, 2, 2]);
  assert.equal((await service.read("b")).showsBooked.value, 1);
});

test("pagination preserves all time results and one failed measurement stays unknown", async () => {
  const client = database({ bandEvent: Array(251).fill(show) });
  client.bookingReply.findMany = async () => { throw new Error("offline"); };
  const card = await new HomeScorecardService({ client }).read("a");
  assert.equal(card.showsBooked.value, 251);
  assert.deepEqual(card.bookingReplies, { state: "unavailable" });
});

test("membership rejection prevents any aggregate read", async () => {
  const controller = new DashboardController(null, { resolveArtistId: async () => { throw new Error("denied"); } });
  await assert.rejects(controller.home({ id: "operator" }, {}, "foreign"), /denied/);
});

test("automation failure leaves the scorecard available and receipts stay off Home", async () => {
  const empty = { findMany: async () => [], count: async () => 0 };
  const prisma = { client: { bookingOpportunity: empty, task: empty, venue: empty, contact: empty, bandEvent: empty } };
  const automation = { view: async () => { throw new Error("offline"); } };
  const dashboard = new DashboardHomeService(prisma, { getApprovalAttention: async () => ({ pendingDecision: 0 }) },
    {}, {}, {}, { read: async (artistId) => ({ artistId }) }, automation);
  const result = await dashboard.read("a", "operator", "owner");
  assert.equal(result.automation, null);
  assert.equal(result.scorecard.artistId, "a");
  automation.view = async (artistId, canEdit) => ({ artistId, canEdit, recent: ["private"] });
  const member = await dashboard.read("a", "operator", "member");
  assert.equal(member.automation.canEdit, false);
  assert.ok(!("recent" in member.automation));
});

test("generic create and patch cannot invent research or overwrite trusted discovery", async (t) => {
  const rows = [];
  const client = database({ bookingProspect: rows });
  Object.assign(client.bookingProspect, {
    findFirst: async ({ where }) => rows.find((row) => where.id ? row.id === where.id : row.sourceRef === where.sourceRef),
    create: async ({ data }) => {
      const row = { ...data, id: String(rows.length) };
      rows.push(row);
      return row;
    },
    update: async ({ where, data }) => Object.assign(rows[Number(where.id)], data)
  });
  const registry = { resolveForArtist: async () => ({ ticketmaster: { mode: "real",
    searchMarket: async () => ({ venues: [{ id: "456", name: "The Room" }], events: [] }) } }) };
  const service = new prospects.BookingProspectsService({ client }, { log: async () => {} }, null, registry);
  const count = async () => (await new HomeScorecardService({ client }).read(artistId)).venuesResearched.value;
  const sourceMetadata = { ...prospect.sourceMetadata, signalType: "venue", providerId: "123", venueProof: "forged", note: "keep" };
  const row = await service.create(artistId, { ...prospect, kind: "venue", name: "Room", city: "Austin", sourceMetadata });
  assert.deepEqual(row.sourceMetadata, { note: "keep" });
  assert.equal(await count(), 0);
  await service.patch(artistId, row.id, { sourceMetadata });
  assert.equal(await count(), 0);
  row.sourceMetadata = { discoverySources: { ticketmaster: { mode: "mock" } } };
  await service.patch(artistId, row.id, { sourceMetadata });
  assert.equal(row.sourceMetadata.discoverySources.ticketmaster.mode, "mock");
  assert.equal(await count(), 0);

  const secret = process.env.SESSION_SECRET;
  t.after(() => { if (secret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = secret; });
  process.env.SESSION_SECRET = "test-only-session-key";
  const { signals } = await service.discover(artistId, { city: "Austin" });
  assert.equal(signals.length, 1);
  await service.create(artistId, signals[0]);
  assert.equal(await count(), 1);
});

test("verified sent mail and inbound replies survive subsequent CRM edits", async () => {
  const linked = { ...recipient, prospect: { ...prospect } };
  const service = new HomeScorecardService({ client: database({
    bookingCampaignDelivery: [{ ...delivery, recipient: linked }], bookingReply: [{ ...reply, recipient: linked }]
  }) });
  for (const changes of [{}, { websiteUrl: "javascript:invalid" },
    { websiteUrl: null, sourceMetadata: { discoverySources: { ticketmaster: { mode: "mock" } } } },
    { contact: { artistId, email: "changed@example.com" } }]) {
    Object.assign(linked.prospect, changes);
    const card = await service.read(artistId);
    assert.deepEqual([card.pitchesSent.value, card.bookingReplies.value], [1, 1]);
  }
});

test("GET /dashboard/home retains automation, stats and tasks when scorecards reject", async () => {
  const empty = { findMany: async () => [], count: async () => 0 };
  const prisma = { client: { bookingOpportunity: empty, task: empty, venue: empty, contact: empty, bandEvent: empty } };
  const automation = { artistId, canEdit: true, settings: defaultBandAutomationSettings, inQuietHours: false,
    today: { booking_email_replies: 1, social_posts: 2, social_replies: 3 } };
  const dashboard = new DashboardHomeService(prisma, { getApprovalAttention: async () => ({ pendingDecision: 2 }) },
    {}, {}, {}, { read: async () => { throw new Error("offline"); } }, { view: async () => automation });
  const controller = new DashboardController(prisma, { resolveArtistId: async () => artistId }, null,
    { getRole: async () => "owner" }, dashboard);
  const result = await controller.home({ id: "operator" }, {}, artistId);
  assert.equal(result.scorecard, null);
  assert.deepEqual(result.automation, automation);
  assert.equal(result.stats.pendingApprovals, 2);
  assert.deepEqual(result.tasks, []);
});

test("a plausible message identifier without an actual provider receipt does not increase the Home total", async () => {
  const simulated = { ...delivery, providerMessageId: "19a00888", approval: approvalFor("buyer@club.live") };
  simulated.approval.payload.executionResult = { gmailMode: "mock",
    sent: [{ status: "sent", recipientId: recipient.id, messageId: simulated.providerMessageId }] };
  const missing = { ...delivery, providerMessageId: "19a00999", approval: { payload: {} } };
  const service = new HomeScorecardService({ client: database({ bookingCampaignDelivery: [simulated, missing] }) });
  assert.equal((await service.read(artistId)).pitchesSent.value, 0);
});

test("reserved test addresses cannot count as live pitches, including a follow-up", async () => {
  const deliveries = ["buyer@example.test", "buyer@venue.example.test", "buyer@room.test", "buyer@invalid.invalid",
    "buyer@example.org", "buyer@club.live"].map((to, i) => {
    const providerMessageId = "19a003" + i;
    const approval = approvalFor(to, providerMessageId);
    if (i % 2 === 0) {
      approval.payload.followUp = { ...approval.payload.campaign, step: 1 };
      delete approval.payload.campaign;
    }
    return { ...delivery, providerMessageId, approval };
  });
  const service = new HomeScorecardService({ client: database({ bookingCampaignDelivery: deliveries }) });
  assert.deepEqual((await service.read(artistId)).pitchesSent, { state: "available", value: 1 });
});
