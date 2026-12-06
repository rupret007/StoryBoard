import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { approvalEmailPreviews, approvalOneStep } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

async function load(path) {
  const module = await import(`../../dist/${path}.js`);
  return module.default ?? module;
}

const [
  { createPrismaClient }, { AuditService }, { AuthService }, { SESSION_COOKIE_NAME, signSessionPayload },
  { MembershipService }, { RolePolicyService }, { ApprovalsController }, { ApprovalsService },
  { BandRulesController }, { BandRulesService }, { BookingCampaignsController }, { BookingCampaignsService },
  { BookingProfilesService }, { BookingFollowUpsService }, { BookingOpportunitiesController }, { BookingOpportunitiesService },
  { BookingRepliesController }, { BookingRepliesService }, { ReplyTriageController }, { ReplyTriageService },
  { BookingHoldsController }, { BookingHoldsService }, { EventsController }, { OperationsService },
  { SimulatedMailbox }, { mockAdapters }, { GMAIL_SCOPE, GMAIL_READONLY_SCOPE }
] = await Promise.all([
  load("lib/prisma"), load("audit/audit.service"), load("auth/auth.service"), load("auth/session-cookie"),
  load("auth/membership.service"), load("auth/role-policy.service"),
  load("approvals/approvals.controller"), load("approvals/approvals.service"),
  load("booking/band-rules.controller"), load("booking/band-rules.service"),
  load("booking/booking-campaigns.controller"), load("booking/booking-campaigns.service"),
  load("booking/booking-profiles.service"), load("booking/booking-follow-ups.service"),
  load("booking/booking-opportunities.controller"), load("booking/booking-opportunities.service"),
  load("booking/booking-replies.controller"), load("booking/booking-replies.service"),
  load("booking/reply-triage.controller"), load("booking/reply-triage.service"),
  load("booking/booking-holds.controller"), load("booking/booking-holds.service"),
  load("operations/operations.controller"), load("operations/operations.service"),
  load("booking-agent/simulated-mailbox"), load("integrations/adapters/mock/mock-adapters"),
  load("integrations/google-oauth.constants")
]);

const day = (daysAhead) => new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);
const showDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "long" });

async function bookingDayApp(client, artistId, mailbox, sessionSecret) {
  const prisma = { client };
  const audit = new AuditService(prisma);
  const config = {
    get: (key) => ({ GMAIL_REPLY_SYNC_ENABLED: true, OPENAI_ENABLED: false })[key],
    getOrThrow: (key) => {
      assert.equal(key, "SESSION_SECRET");
      return sessionSecret;
    }
  };
  const registry = {
    artistHasGoogleConnection: async (id) => id === artistId,
    resolveForArtist: async (id) => {
      assert.equal(id, artistId);
      // Sync requires the connected Gmail mode. All three mail operations
      // still run entirely inside the simulated mailbox.
      return { ...mockAdapters, gmail: {
        id: "gmail", mode: "real",
        sendMessage: mailbox.sendMessage.bind(mailbox),
        draftMessage: mailbox.draftMessage.bind(mailbox),
        getTrackedThread: mailbox.getTrackedThread.bind(mailbox)
      } };
    }
  };
  const approvals = new ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const module = await Test.createTestingModule({
    controllers: [
      BandRulesController, ApprovalsController, BookingCampaignsController,
      BookingRepliesController, ReplyTriageController, BookingOpportunitiesController,
      BookingHoldsController, EventsController
    ],
    providers: [
      { provide: AuthService, useValue: new AuthService(config, prisma, null) },
      { provide: MembershipService, useValue: new MembershipService(prisma) },
      { provide: RolePolicyService, useValue: new RolePolicyService(prisma) },
      { provide: BandRulesService, useValue: new BandRulesService(prisma) },
      { provide: ApprovalsService, useValue: approvals },
      { provide: BookingCampaignsService, useValue: new BookingCampaignsService(prisma, audit, new BookingProfilesService(prisma, audit), approvals) },
      { provide: BookingFollowUpsService, useValue: new BookingFollowUpsService(prisma, approvals) },
      { provide: BookingRepliesService, useValue: new BookingRepliesService(prisma, config, registry, audit, approvals) },
      { provide: ReplyTriageService, useValue: new ReplyTriageService(prisma, approvals, registry) },
      { provide: BookingOpportunitiesService, useValue: new BookingOpportunitiesService(prisma, audit) },
      { provide: BookingHoldsService, useValue: new BookingHoldsService(prisma) },
      { provide: OperationsService, useValue: new OperationsService(prisma, audit, approvals) }
    ]
  }).compile();
  return module.createNestApplication(new FastifyAdapter(), { logger: false });
}

test("booking day: approved rules and pitches lead to a checked reply, held date and confirmed show", async (t) => {
  const client = createPrismaClient();
  const artistId = `test-booking-day-${randomUUID()}`;
  const operatorIds = [];
  let app;
  t.after(async () => {
    try {
      await app?.close();
      await client.bookingCampaign.deleteMany({ where: { artistId } });
      await client.artist.deleteMany({ where: { id: artistId } });
      await client.operator.deleteMany({ where: { id: { in: operatorIds } } });
    } finally {
      await client.$disconnect();
    }
  });

  const bandName = "Example Paper Comets";
  await client.artist.create({ data: { id: artistId, slug: artistId, name: bandName } });
  for (const role of ["owner", "member"]) {
    const { id } = await client.operator.create({ data: { email: `${role}-${artistId}@example.test` } });
    operatorIds.push(id);
    await client.artistMembership.create({ data: { artistId, operatorId: id, role } });
  }
  const city = "Oklahoma City";
  await client.artistBookingProfile.create({ data: {
    artistId, homeCity: city, genres: ["Rock"], targetCapacityMin: 100, targetCapacityMax: 300,
    bookingPitch: "We play an original rock set."
  } });
  // Only saved scope metadata is needed. No OAuth credentials are involved.
  await client.integrationConnection.create({ data: {
    artistId, provider: "google", accountLabel: "band@example.test",
    scopes: [GMAIL_SCOPE, GMAIL_READONLY_SCOPE], status: "active"
  } });

  const mailbox = new SimulatedMailbox();
  const sessionSecret = randomUUID();
  app = await bookingDayApp(client, artistId, mailbox, sessionSecret);
  await app.init();
  const cookieFor = (operatorId) => `${SESSION_COOKIE_NAME}=${signSessionPayload({
    v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 300_000
  }, sessionSecret)}`;
  const [ownerCookie, memberCookie] = operatorIds.map(cookieFor);
  async function request(method, url, payload, { status = method === "POST" ? 201 : 200, cookie = ownerCookie } = {}) {
    const response = await app.inject({ method, url, headers: { cookie }, ...(payload === undefined ? {} : { payload }) });
    assert.equal(response.statusCode, status, `${method} ${url}: ${response.body}`);
    return response.json();
  }

  await request("GET", "/band-rules", undefined, { status: 401, cookie: "" });
  const rules = await request("PATCH", "/band-rules", { feeFloorMinor: 40_000, preferredNights: [5, 6] });
  assert.equal(rules.approved, false);
  await request("POST", "/band-rules/approve", { updatedAt: rules.updatedAt }, { status: 403, cookie: memberCookie });
  const approved = await request("POST", "/band-rules/approve", { updatedAt: rules.updatedAt });
  assert.equal(approved.approved, true);

  async function preparePitch(rooms) {
    const campaign = await request("POST", "/booking-campaigns", {
      name: `Example pitch for ${rooms[0].name}`, deliveryMode: "send_on_execution",
      subjectTemplate: "Booking inquiry for {{prospectName}}",
      bodyTemplate: "Hi, do you have an opening for {{artistName}}? {{bookingPitch}}"
    });
    for (const { name, email, opportunityId, venueId } of rooms) {
      const contact = await client.contact.create({ data: { artistId, fullName: "Example Booker", email, venueId } });
      const prospect = await client.bookingProspect.create({ data: {
        artistId, kind: "venue", status: "qualified", name, city, contactId: contact.id, venueId
      } });
      await request("POST", `/booking-campaigns/${campaign.id}/recipients`, { prospectId: prospect.id, opportunityId });
    }
    const { approval } = await request("POST", `/booking-campaigns/${campaign.id}/prepare-approval`, {});
    return approval.id;
  }

  const venue = await client.venue.create({ data: { artistId, name: "Example Folded Moon Room", city } });
  const opportunity = await request("POST", "/booking-opportunities", { title: `Show at ${venue.name}`, venueId: venue.id });
  const mainRoom = { name: venue.name, email: "moon-room@example.test", venueId: venue.id, opportunityId: opportunity.id };
  const otherRooms = [
    { name: "Example Paper Lantern Room", email: "lantern-room@example.test" },
    { name: "Example Painted Window Room", email: "window-room@example.test" }
  ];
  const pitchGroups = [[mainRoom], otherRooms];
  const pitchIds = [];
  for (const rooms of pitchGroups) pitchIds.push(await preparePitch(rooms));

  const queue = await request("GET", "/approvals/work-queue");
  assert.equal(queue.counts.pendingDecision, pitchIds.length);
  const allRooms = pitchGroups.flat();
  const sends = () => allRooms.flatMap(({ email }) => mailbox.messagesFor(email));
  assert.deepEqual(sends(), []);

  for (const [index, id] of pitchIds.entries()) {
    const item = queue.pendingDecision.find((pitch) => pitch.id === id);
    assert.ok(item?.capabilities.canApprove);
    const previews = approvalEmailPreviews(item.payload);
    const expected = pitchGroups[index].map(({ name, email }) => ({
      to: email, subject: `Booking inquiry for ${name}`,
      body: `Hi, do you have an opening for ${bandName}? We play an original rock set.`
    }));
    assert.deepEqual(previews.sort((a, b) => a.to.localeCompare(b.to)), expected.sort((a, b) => a.to.localeCompare(b.to)));
    assert.equal(approvalOneStep(item.actionType, previews)?.label, "Approve and send");

    // These are the two requests made by the Approval Center's reviewed button.
    const count = sends().length;
    await request("POST", `/approvals/${id}/execute`, {}, { status: 400 });
    assert.equal((await request("POST", `/approvals/${id}/approve`)).status, "approved");
    assert.equal(sends().length, count, "Recording the decision alone sends nothing");
    const result = await request("POST", `/approvals/${id}/execute`, {});
    assert.equal(result.status, "executed");
    assert.deepEqual(result.payload.executionResult.sent.map(({ status }) => status), previews.map(() => "sent"));
    await request("POST", `/approvals/${id}/execute`, {}, { status: 400 });
  }
  assert.deepEqual(sends().map(({ to, kind }) => [to, kind]), allRooms.map(({ email }) => [email, "send"]));
  assert.equal((await request("GET", "/approvals/work-queue")).counts.pendingDecision, 0);

  const settings = "/booking-replies/settings";
  assert.equal((await request("GET", settings)).syncEnabled, false);
  await request("PATCH", settings, { syncEnabled: true }, { status: 403, cookie: memberCookie });
  const enabled = await request("PATCH", settings, { syncEnabled: true });
  assert.equal(enabled.syncEnabled, true);
  assert.equal(enabled.aiAnalysisEnabled, false);

  const offeredDay = day(33);
  const offeredAt = `${offeredDay}T12:00:00.000Z`;
  const [pitch] = mailbox.messagesFor(mainRoom.email);
  mailbox.scriptReply(pitch.threadId, {
    kind: "offered_date",
    subject: `Re: ${pitch.subject}`,
    body: `We can offer ${showDay.format(new Date(offeredAt))}. We can pay a $500 guarantee. Would that work?`
  });
  assert.deepEqual(await request("POST", "/booking-replies/sync"), { checkedThreads: 3, created: 1, failed: 0 });
  assert.deepEqual(await request("POST", "/booking-replies/sync"), { checkedThreads: 3, created: 0, failed: 0 });
  const replies = await request("GET", "/booking-replies");
  assert.equal(replies.length, 1);
  const [reply] = replies;
  assert.equal(reply.providerThreadId, pitch.threadId);
  assert.equal(reply.opportunityId, opportunity.id);
  assert.equal(reply.analysisMode, "rules");
  assert.equal(reply.intent, "offer");
  assert.equal(reply.proposedDate, offeredAt);
  assert.equal(reply.proposedFeeMinor, 50_000);
  assert.equal(reply.proposedCurrency, "USD");
  assert.equal((await request("GET", `/booking-opportunities/${opportunity.id}`)).stage, "offer");

  const inbox = await request("GET", "/reply-triage");
  assert.deepEqual(inbox.needsYou.map(({ id, canPrepareReply }) => [id, canPrepareReply]), [[reply.id, true]]);
  const answer = await request("POST", `/reply-triage/campaign/${reply.id}/prepare-reply`, {});
  const reviewedAnswer = await request("GET", `/approvals/${answer.approval.id}`);
  assert.equal(reviewedAnswer.status, "pending");
  assert.equal(reviewedAnswer.actionType, "outbound_email_batch");
  const [draft] = reviewedAnswer.payload.drafts;
  assert.equal(draft.message.threadId, pitch.threadId);
  assert.equal(draft.message.to, mainRoom.email);
  assert.equal(draft.message.subject, `Re: ${pitch.subject}`);
  assert.match(draft.message.body, /thanks/i);

  const applied = await request("POST", `/booking-replies/${reply.id}/apply-terms`);
  assert.ok(applied.termsAppliedAt);
  const pickedDate = reply.proposedDate.slice(0, 10);
  const conflictPreview = await request("GET", `/booking/opportunities/conflicts-preview?date=${pickedDate}&excludeOpportunityId=${opportunity.id}`);
  assert.deepEqual(conflictPreview.conflicts, []);
  const bookingPath = `/booking/opportunities/${opportunity.id}`;
  const held = await request("POST", `${bookingPath}/hold`, { date: pickedDate, expiresOn: day(7) });
  assert.equal(held.opportunity.stage, "hold");
  const { holds } = await request("GET", "/booking/holds");
  assert.deepEqual(holds.map(({ id, date }) => [id, date]), [[opportunity.id, offeredDay]]);
  assert.deepEqual(await request("GET", "/events"), [], "A hold does not confirm a show");

  const booked = await request("POST", `${bookingPath}/booked`, { date: pickedDate });
  assert.equal(booked.opportunity.stage, "confirmed");
  assert.equal(booked.opportunity.holdExpiresOn, null);
  const confirmed = await request("GET", `/events/${booked.event.id}`);
  assert.equal(confirmed.opportunityId, opportunity.id);
  assert.equal(confirmed.venueId, venue.id);
  assert.equal(confirmed.type, "gig");
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.startsAt, offeredAt);
  assert.equal(confirmed.guaranteeMinor, 50_000);
  assert.equal(confirmed.currency, "USD");
  assert.deepEqual(sends().map(({ to, kind }) => [to, kind]), allRooms.map(({ email }) => [email, "send"]));
  assert.equal(mailbox.realProviderCalls, 0);
});
