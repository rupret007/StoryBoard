import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href);
  return module.default ?? module;
};

const [
  { createPrismaClient }, { AuditService }, { AuthService }, { SESSION_COOKIE_NAME, signSessionPayload },
  { MembershipService }, { RolePolicyService }, { ApprovalsService },
  { BookingRepliesController }, { BookingRepliesService },
  { BookingHoldsController }, { BookingHoldsService },
  { SimulatedMailbox }, { mockAdapters }, { GMAIL_SCOPE, GMAIL_READONLY_SCOPE }
] = await Promise.all([
  load("lib/prisma.js"), load("audit/audit.service.js"), load("auth/auth.service.js"), load("auth/session-cookie.js"),
  load("auth/membership.service.js"), load("auth/role-policy.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/booking-replies.controller.js"), load("booking/booking-replies.service.js"),
  load("booking/booking-holds.controller.js"), load("booking/booking-holds.service.js"),
  load("booking-agent/simulated-mailbox.js"), load("integrations/adapters/mock/mock-adapters.js"),
  load("integrations/google-oauth.constants.js")
]);

const dayISO = (offset) => {
  const date = new Date(Date.now() + offset * 86_400_000);
  return date.toISOString().slice(0, 10);
};

async function buildApp(client, artistId, mailbox, sessionSecret) {
  const prisma = { client };
  const audit = new AuditService(prisma);
  const config = {
    get: (key) => ({ GMAIL_REPLY_SYNC_ENABLED: true, OPENAI_ENABLED: false })[key],
    getOrThrow: (key) => { assert.equal(key, "SESSION_SECRET"); return sessionSecret; }
  };
  const registry = {
    artistHasGoogleConnection: async (id) => id === artistId,
    resolveForArtist: async (id) => {
      assert.equal(id, artistId);
      return {
        ...mockAdapters, gmail: {
          id: "gmail", mode: "real",
          sendMessage: mailbox.sendMessage.bind(mailbox),
          draftMessage: mailbox.draftMessage.bind(mailbox),
          getTrackedThread: mailbox.getTrackedThread.bind(mailbox)
        }
      };
    }
  };
  const approvals = new ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const holds = new BookingHoldsService(prisma);
  const module = await Test.createTestingModule({
    controllers: [BookingRepliesController, BookingHoldsController],
    providers: [
      { provide: AuthService, useValue: new AuthService(config, prisma, null) },
      { provide: MembershipService, useValue: new MembershipService(prisma) },
      { provide: RolePolicyService, useValue: new RolePolicyService(prisma) },
      { provide: ApprovalsService, useValue: approvals },
      { provide: BookingHoldsService, useValue: holds },
      { provide: BookingRepliesService, useValue: new BookingRepliesService(prisma, config, registry, audit, approvals, holds) }
    ]
  }).compile();
  return module.createNestApplication(new FastifyAdapter(), { logger: false });
}

test("direct-hold-from-reply: offered dates are persisted and a one-tap hold creates the hold without re-entering the date", async (t) => {
  const client = createPrismaClient();
  const artistId = `test-reply-hold-${randomUUID()}`;
  const operatorIds = [];
  let app;
  t.after(async () => {
    try {
      await app?.close();
      await client.bookingReply.deleteMany({ where: { artistId } });
      await client.bookingCampaign.deleteMany({ where: { artistId } });
      await client.auditEvent.deleteMany({ where: { artistId } });
      await client.artist.deleteMany({ where: { id: artistId } });
      await client.operator.deleteMany({ where: { id: { in: operatorIds } } });
    } finally {
      await client.$disconnect();
    }
  });

  await client.artist.create({ data: { id: artistId, slug: artistId, name: "Example Reply Hold Band" } });
  const owner = await client.operator.create({ data: { email: `owner-${artistId}@example.test` } });
  operatorIds.push(owner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: owner.id, role: "owner" } });
  await client.artistBookingProfile.create({ data: {
    artistId, homeCity: "Oklahoma City", genres: ["Rock"], targetCapacityMin: 100, targetCapacityMax: 300,
    bookingPitch: "Original rock set."
  } });
  await client.integrationConnection.create({ data: {
    artistId, provider: "google", accountLabel: "band@example.test",
    scopes: [GMAIL_SCOPE, GMAIL_READONLY_SCOPE], status: "active"
  } });
  await client.artistBookingReplySettings.create({ data: { artistId, syncEnabled: true } });

  const venue = await client.venue.create({ data: { artistId, name: "Example Folded Moon Room", city: "Oklahoma City" } });
  const opportunity = await client.bookingOpportunity.create({ data: {
    artistId, venueId: venue.id, title: `Show at ${venue.name}`, stage: "conversation"
  } });
  const campaign = await client.bookingCampaign.create({ data: {
    artistId, name: "Example OKC pitch",
    subjectTemplate: "Booking inquiry", bodyTemplate: "Hi"
  } });
  const contact = await client.contact.create({ data: { artistId, fullName: "Example Booker", email: "moon-room@example.test", venueId: venue.id } });
  const prospect = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", status: "qualified", name: venue.name, city: "Oklahoma City", contactId: contact.id, venueId: venue.id
  } });
  const recipient = await client.bookingCampaignRecipient.create({ data: {
    campaignId: campaign.id, prospectId: prospect.id, contactId: contact.id, opportunityId: opportunity.id, status: "sent"
  } });

  const offeredA = dayISO(21);
  const offeredB = dayISO(28);
  const offeredC = dayISO(35);
  // Insert the reply directly with every offered date so the test does not
  // have to redrive the full sync-and-read path, which has its own coverage.
  const reply = await client.bookingReply.create({ data: {
    artistId, recipientId: recipient.id, opportunityId: opportunity.id,
    providerMessageId: `test-msg-${randomUUID()}`, providerThreadId: `test-thread-${randomUUID()}`,
    fromEmail: contact.email, subject: "Re: Booking inquiry",
    snippet: `We could offer ${offeredA}, ${offeredB} or ${offeredC}.`,
    summary: "Made an offer.", intent: "offer", analysisMode: "rules", analyzedAt: new Date(),
    proposedDate: new Date(`${offeredA}T12:00:00.000Z`),
    proposedDates: [offeredA, offeredB, offeredC],
    receivedAt: new Date()
  } });

  const sessionSecret = randomUUID();
  const mailbox = new SimulatedMailbox();
  app = await buildApp(client, artistId, mailbox, sessionSecret);
  await app.init();
  const cookie = `${SESSION_COOKIE_NAME}=${signSessionPayload({
    v: 1, operatorId: owner.id, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 300_000
  }, sessionSecret)}`;
  async function request(method, url, payload, { status = method === "POST" ? 201 : 200 } = {}) {
    const response = await app.inject({ method, url, headers: { cookie }, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, status, `${method} ${url} -> ${response.statusCode}: ${response.body}`);
    return response.json();
  }

  const replies = await request("GET", "/booking-replies");
  assert.equal(replies.length, 1);
  assert.deepEqual([...replies[0].proposedDates], [offeredA, offeredB, offeredC], "every offered date is readable in the booking inbox");

  // One tap on the second offered date puts the opportunity on hold on that
  // date without the operator ever touching the holds panel or retyping it.
  const expiresOn = dayISO(10);
  const held = await request("POST", `/booking-replies/${reply.id}/place-hold`, { date: offeredB, expiresOn });
  assert.equal(held.opportunity.stage, "hold");
  assert.equal(held.opportunity.targetDate.slice(0, 10), offeredB);
  // An audit entry is written on the reply so later readers see who picked
  // which offered date from the inbox.
  const audits = await client.auditEvent.findMany({ where: { artistId, aggregateType: "BookingReply", aggregateId: reply.id, action: "booking_reply.hold_placed" } });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].metadata.date, offeredB);

  const { holds } = await request("GET", "/booking/holds");
  assert.deepEqual(holds.map(({ id, date }) => [id, date]), [[opportunity.id, offeredB]]);

  // A date the venue did not offer is rejected so the operator does not
  // accidentally hold a day that was never on the table.
  const stray = dayISO(50);
  const rejected = await app.inject({
    method: "POST", url: `/booking-replies/${reply.id}/place-hold`,
    headers: { cookie }, payload: { date: stray, expiresOn }
  });
  assert.equal(rejected.statusCode, 400);
  assert.match(JSON.parse(rejected.body).message ?? "", /the dates the venue offered/i);

  // Keep the test hermetic: no real provider was ever reached.
  assert.equal(mailbox.realProviderCalls, 0);
});

test("direct-hold-from-reply: a reply with no offered dates cannot be held from a date in the body", async (t) => {
  const client = createPrismaClient();
  const artistId = `test-reply-hold-none-${randomUUID()}`;
  const operatorIds = [];
  let app;
  t.after(async () => {
    try {
      await app?.close();
      await client.bookingReply.deleteMany({ where: { artistId } });
      await client.bookingCampaign.deleteMany({ where: { artistId } });
      await client.auditEvent.deleteMany({ where: { artistId } });
      await client.artist.deleteMany({ where: { id: artistId } });
      await client.operator.deleteMany({ where: { id: { in: operatorIds } } });
    } finally {
      await client.$disconnect();
    }
  });

  await client.artist.create({ data: { id: artistId, slug: artistId, name: "Example Reply Hold Band" } });
  const owner = await client.operator.create({ data: { email: `owner-${artistId}@example.test` } });
  operatorIds.push(owner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: owner.id, role: "owner" } });
  await client.artistBookingProfile.create({ data: {
    artistId, homeCity: "Oklahoma City", genres: ["Rock"], targetCapacityMin: 100, targetCapacityMax: 300,
    bookingPitch: "Original rock set."
  } });
  await client.integrationConnection.create({ data: {
    artistId, provider: "google", accountLabel: "band@example.test",
    scopes: [GMAIL_SCOPE, GMAIL_READONLY_SCOPE], status: "active"
  } });
  await client.artistBookingReplySettings.create({ data: { artistId, syncEnabled: true } });

  const venue = await client.venue.create({ data: { artistId, name: "Example Folded Moon Room", city: "Oklahoma City" } });
  const opportunity = await client.bookingOpportunity.create({ data: {
    artistId, venueId: venue.id, title: `Show at ${venue.name}`, stage: "conversation"
  } });
  const campaign = await client.bookingCampaign.create({ data: {
    artistId, name: "Example OKC pitch",
    subjectTemplate: "Booking inquiry", bodyTemplate: "Hi"
  } });
  const contact = await client.contact.create({ data: { artistId, fullName: "Example Booker", email: "moon-room@example.test", venueId: venue.id } });
  const prospect = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", status: "qualified", name: venue.name, city: "Oklahoma City", contactId: contact.id, venueId: venue.id
  } });
  const recipient = await client.bookingCampaignRecipient.create({ data: {
    campaignId: campaign.id, prospectId: prospect.id, contactId: contact.id, opportunityId: opportunity.id, status: "sent"
  } });

  // The body names a calendar day, but the reader stored no offered dates.
  const mentioned = dayISO(21);
  const reply = await client.bookingReply.create({ data: {
    artistId, recipientId: recipient.id, opportunityId: opportunity.id,
    providerMessageId: `test-msg-${randomUUID()}`, providerThreadId: `test-thread-${randomUUID()}`,
    fromEmail: contact.email, subject: "Re: Booking inquiry",
    snippet: `We are around ${mentioned}, but nothing is offered yet.`,
    summary: "No date offered.", intent: "unknown", analysisMode: "rules", analyzedAt: new Date(),
    proposedDate: null,
    proposedDates: [],
    receivedAt: new Date()
  } });

  const sessionSecret = randomUUID();
  const mailbox = new SimulatedMailbox();
  app = await buildApp(client, artistId, mailbox, sessionSecret);
  await app.init();
  const cookie = `${SESSION_COOKIE_NAME}=${signSessionPayload({
    v: 1, operatorId: owner.id, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 300_000
  }, sessionSecret)}`;

  const expiresOn = dayISO(10);
  const rejected = await app.inject({
    method: "POST", url: `/booking-replies/${reply.id}/place-hold`,
    headers: { cookie }, payload: { date: mentioned, expiresOn }
  });
  assert.equal(rejected.statusCode, 400);
  assert.match(JSON.parse(rejected.body).message ?? "", /didn't offer a date/i);
  const still = await client.bookingOpportunity.findUnique({ where: { id: opportunity.id } });
  assert.equal(still.stage, "conversation");
  assert.equal(mailbox.realProviderCalls, 0);
});
