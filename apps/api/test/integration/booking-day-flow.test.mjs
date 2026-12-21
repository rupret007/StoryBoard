import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { approvalEmailPreviews, approvalOneStep, quickApprovalView } from "@storyboard/shared";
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
  { BookingHoldsController }, { BookingHoldsService }, { EventsController }, { OperationsService }, { DealFlowService },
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
  load("operations/operations.controller"), load("operations/operations.service"), load("booking/deal-flow.service"),
  load("booking-agent/simulated-mailbox"), load("integrations/adapters/mock/mock-adapters"),
  load("integrations/google-oauth.constants")
]);

const dayMs = 86_400_000;
const day = (daysAhead) => new Date(Date.now() + daysAhead * dayMs).toISOString().slice(0, 10);
const showDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "long" });

async function bookingDayApp(client, artistId, mailbox, sessionSecret, sendMessage) {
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
      return { ...mockAdapters, gmailReplyTracking: { kind: "band", mailboxId: createHash("sha256").update("band@example.test").digest("hex") }, gmail: {
        id: "gmail", mode: "real",
        sendMessage,
        draftMessage: mailbox.draftMessage.bind(mailbox),
        getTrackedThread: mailbox.getTrackedThread.bind(mailbox)
      } };
    }
  };
  const approvals = new ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const opportunities = new BookingOpportunitiesService(prisma, audit);
  const holds = new BookingHoldsService(prisma);
  const deals = new DealFlowService(prisma, approvals, opportunities);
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
      { provide: BookingRepliesService, useValue: new BookingRepliesService(prisma, config, registry, audit, approvals, holds, deals) },
      { provide: ReplyTriageService, useValue: new ReplyTriageService(prisma, approvals, registry) },
      { provide: BookingOpportunitiesService, useValue: opportunities },
      { provide: BookingHoldsService, useValue: holds },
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
      await client.auditEvent.deleteMany({ where: { artistId } });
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
  const rejectedRoom = { name: "Example Velvet Kite Room", email: "kite-room@example.test" };
  const sendAttempts = [];
  app = await bookingDayApp(client, artistId, mailbox, sessionSecret, async (message) => {
    sendAttempts.push(message.to);
    if (message.to === rejectedRoom.email) {
      throw Object.assign(new Error("Gmail rejected the request"), {
        response: { status: 403, data: { error: { code: 403 } } }
      });
    }
    return mailbox.sendMessage(message);
  });
  await app.init();
  const cookieFor = (operatorId) => `${SESSION_COOKIE_NAME}=${signSessionPayload({
    v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 300_000
  }, sessionSecret)}`;
  const [ownerCookie, memberCookie] = operatorIds.map(cookieFor);
  async function request(method, url, payload, { status = method === "POST" ? 201 : 200, cookie = ownerCookie } = {}) {
    if (method === "POST" && /^\/approvals\/[^/]+\/(approve|reject|execute)$/.test(url)) {
      const reviewed = await request("GET", url.slice(0, url.lastIndexOf("/")));
      payload = { ...payload, expectedRevision: reviewed.revision, contentHash: reviewed.contentHash, idempotencyKey: randomUUID() };
    }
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

  const campaignsPath = "/booking-campaigns";
  const followUpsPath = `${campaignsPath}/follow-ups`;
  assert.deepEqual(await request("GET", `${followUpsPath}/cadence`), { firstDays: 7, secondDays: 14 });
  async function preparePitch(rooms, deliveryMode) {
    const campaign = await request("POST", campaignsPath, {
      name: `Example pitch for ${rooms[0].name}`, deliveryMode,
      subjectTemplate: "Booking inquiry for {{prospectName}}",
      bodyTemplate: "Hi, we're {{artistName}}. We're looking to play in {{market}}. Could we open a show you already have booked at {{prospectName}}? {{bookingPitch}}"
    });
    assert.equal(campaign.defaultFollowUpDays, 7);
    for (const { name, email, opportunityId, venueId } of rooms) {
      const contact = await client.contact.create({ data: { artistId, fullName: "Example Booker", email, venueId } });
      const prospect = await client.bookingProspect.create({ data: {
        artistId, kind: "venue", status: "qualified", name, city, contactId: contact.id, venueId
      } });
      await request("POST", `${campaignsPath}/${campaign.id}/recipients`, { prospectId: prospect.id, opportunityId });
    }
    const campaignPath = `${campaignsPath}/${campaign.id}`;
    const preparePath = `${campaignPath}/prepare-approval`;
    const preparedAfter = Date.now();
    const { approval, previews } = await request("POST", preparePath, {});
    const preparedBefore = Date.now();
    for (const preview of previews) {
      const dueAt = Date.parse(preview.followUpDueAt);
      assert.ok(dueAt >= preparedAfter + 7 * dayMs && dueAt <= preparedBefore + 7 * dayMs,
        "The first follow-up defaults to seven days after preparing the pitch");
    }
    return { id: approval.id, campaignPath, preparePath, previews };
  }

  const venue = await client.venue.create({ data: { artistId, name: "Example Folded Moon Room", city } });
  const opportunity = await request("POST", "/booking-opportunities", { title: `Show at ${venue.name}`, venueId: venue.id });
  const mainRoom = { name: venue.name, email: "moon-room@example.test", venueId: venue.id, opportunityId: opportunity.id };
  const otherRooms = [
    { name: "Example Paper Lantern Room", email: "lantern-room@example.test" },
    { name: "Example Painted Window Room", email: "window-room@example.test" }
  ];
  const successfulRooms = [mainRoom, ...otherRooms];
  const batchRooms = [...otherRooms, rejectedRoom];
  const messages = () => [...successfulRooms, rejectedRoom].flatMap(({ email }) => mailbox.messagesFor(email));
  const originalSends = successfulRooms.map(({ email }) => [email, "send"]);
  const recordedSends = () => messages().map(({ to, kind }) => [to, kind]);
  const quickPitch = await preparePitch([mainRoom], "draft_only");
  const batchPitch = await preparePitch(batchRooms, "send_on_execution");
  const queuePath = "/approvals/work-queue";
  const settings = "/booking-replies/settings";
  const promptSettings = () => request("GET", `${settings}?includeSendStatus=1`);
  assert.equal((await request("GET", queuePath)).counts.pendingDecision, 2);
  assert.equal((await promptSettings()).hasSentPitch, false);
  assert.deepEqual(messages(), []);
  assert.deepEqual(sendAttempts, []);

  async function approveAndSend({ id }, rooms, { cookie = ownerCookie, decision } = {}) {
    const queue = await request("GET", queuePath, undefined, { cookie });
    assert.equal(queue.capabilities.canExecute, true);
    const item = queue.pendingDecision.find((pitch) => pitch.id === id);
    assert.ok(item?.capabilities.canApprove);
    const previews = approvalEmailPreviews(item.payload);
    const expected = rooms.map(({ name, email }) => ({
      to: email, subject: `Booking inquiry for ${name}`,
      body: `Hi, we're ${bandName}. We're looking to play in ${city}. Could we open a show you already have booked at ${name}? We play an original rock set.`
    }));
    assert.deepEqual(previews.sort((a, b) => a.to.localeCompare(b.to)), expected.sort((a, b) => a.to.localeCompare(b.to)));
    if (decision) {
      assert.equal(item.actionType, "outbound_email_batch");
      assert.equal(item.campaignId, item.payload.campaign.campaignId);
      assert.equal(quickApprovalView(item).subject, expected[0].subject);
    } else {
      assert.equal(approvalOneStep(item.actionType, previews)?.label, "Approve and send");
    }

    const count = sendAttempts.length;
    const { hasSentPitch } = await promptSettings();
    await request("POST", `/approvals/${id}/execute`, {}, { cookie, status: 400 });
    const approvedPitch = await request("POST", `/approvals/${id}/approve`, decision, { cookie });
    assert.equal(approvedPitch.status, "approved");
    assert.equal(approvedPitch.actionType, "outbound_email_send_batch");
    assert.deepEqual(approvedPitch.payload.drafts, item.payload.drafts);
    assert.equal(sendAttempts.length, count, "Recording the decision alone sends nothing");
    assert.equal((await promptSettings()).hasSentPitch, hasSentPitch);
    const result = await request("POST", `/approvals/${id}/execute`, {}, { cookie });
    await request("POST", `/approvals/${id}/execute`, {}, { cookie, status: result.executionState === "unknown" ? 409 : 400 });
    return result;
  }

  // Quick Approvals explicitly chooses Send for a saved campaign draft.
  const firstSend = await approveAndSend(quickPitch, [mainRoom], { cookie: memberCookie, decision: { send: true } });
  assert.equal(firstSend.status, "executed");
  assert.deepEqual(firstSend.payload.executionResult.sent.map(({ status }) => status), ["sent"]);
  assert.deepEqual(recordedSends(), [[mainRoom.email, "send"]]);
  const prompt = await promptSettings();
  assert.equal(prompt.hasSentPitch, true);
  assert.equal(prompt.deploymentEnabled, true);
  assert.equal(prompt.scopeReady, true);
  assert.equal(prompt.syncEnabled, false, "Sending a pitch leaves reply checks off until the owner opts in");

  await request("PATCH", settings, { syncEnabled: true }, { status: 403, cookie: memberCookie });
  const enabled = await request("PATCH", settings, { syncEnabled: true });
  assert.equal(enabled.syncEnabled, true);
  assert.equal(enabled.aiAnalysisEnabled, false);

  // The Approval Center approves a campaign that was already prepared to send.
  const partial = await approveAndSend(batchPitch, batchRooms);
  const rejectedPreview = batchPitch.previews.find(({ to }) => to === rejectedRoom.email);
  assert.equal(partial.status, "failed");
  assert.deepEqual(
    new Map(partial.payload.executionResult.sent.map(({ recipientId, status }) => [recipientId, status])),
    new Map(batchPitch.previews.map(({ recipientId, to }) => [recipientId, to === rejectedRoom.email ? "failed" : "sent"]))
  );
  assert.deepEqual(recordedSends(), originalSends);
  const expectedAttempts = [mainRoom.email, ...batchRooms.map(({ email }) => email)].sort();
  assert.deepEqual([...sendAttempts].sort(), expectedAttempts);
  assert.equal((await request("GET", queuePath)).counts.pendingDecision, 0);

  const rejectedCampaign = await request("GET", batchPitch.campaignPath);
  assert.equal(rejectedCampaign.approvalState.lifecycleStage, "send_rejected");
  assert.equal(rejectedCampaign.approvalState.canPrepareReplacement, true);
  const replacement = await request("POST", batchPitch.preparePath, {});
  assert.notEqual(replacement.approval.id, batchPitch.id);
  assert.equal(replacement.approval.status, "pending");
  assert.equal(replacement.approval.actionType, "outbound_email_send_batch");
  assert.deepEqual(replacement.previews, [rejectedPreview]);
  assert.deepEqual((await request("GET", queuePath)).pendingDecision.map(({ id }) => id), [replacement.approval.id]);
  const replay = await request("POST", batchPitch.preparePath, {});
  assert.equal(replay.approval.id, replacement.approval.id);
  await request("POST", `/approvals/${replacement.approval.id}/execute`, {}, { status: 400 });
  assert.deepEqual([...sendAttempts].sort(), expectedAttempts, "Preparing a replacement makes no provider attempt");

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
  assert.equal(booked.opportunity.targetDate, offeredAt);
  assert.equal(booked.event.startsAt, null);
  assert.equal(booked.event.endsAt, null);
  assert.equal(booked.event.timezone, null);
  // Record the agreed time separately once the venue has supplied it.
  await request("PATCH", `/events/${booked.event.id}`, { startsAt: offeredAt, timezone: "UTC" });
  const confirmed = await request("GET", `/events/${booked.event.id}`);
  assert.equal(confirmed.opportunityId, opportunity.id);
  assert.equal(confirmed.venueId, venue.id);
  assert.equal(confirmed.type, "gig");
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.startsAt, offeredAt);
  assert.equal(confirmed.guaranteeMinor, 50_000);
  assert.equal(confirmed.currency, "USD");
  assert.deepEqual(recordedSends(), originalSends);

  // Move one recipient's due date into the past to exercise the first scheduled follow-up.
  const { recipientId, followUpDueAt } = batchPitch.previews.find(({ to }) => to === otherRooms[0].email);
  const followUpForRecipient = async () => (await request("GET", followUpsPath)).find((row) => row.recipientId === recipientId);
  const upcoming = await followUpForRecipient();
  assert.equal(upcoming.followUpDueAt, followUpDueAt);
  assert.equal(upcoming.due, false);
  await request("PATCH", `${batchPitch.campaignPath}/recipients/${recipientId}`, {
    followUpDueAt: `${day(-1)}T12:00:00.000Z`
  });
  assert.equal((await followUpForRecipient()).step, 1);
  const followUp = await request("POST", `${followUpsPath}/prepare`, { recipientIds: [recipientId] });
  assert.equal(followUp.prepared, 1);
  const [{ approval: followUpApproval, step }] = followUp.approvals;
  assert.equal(step, 1);
  assert.equal(followUpApproval.status, "pending");
  assert.deepEqual([...sendAttempts].sort(), expectedAttempts);
  await request("POST", `/approvals/${followUpApproval.id}/approve`);
  assert.deepEqual([...sendAttempts].sort(), expectedAttempts);
  assert.equal((await request("POST", `/approvals/${followUpApproval.id}/execute`, {})).status, "executed");
  const [originalPitch, followUpMessage] = mailbox.messagesFor(otherRooms[0].email);
  assert.equal(followUpMessage.threadId, originalPitch.threadId);
  const delivery = await client.bookingCampaignDelivery.findUniqueOrThrow({
    where: { approvalId_recipientId: { approvalId: followUpApproval.id, recipientId } }
  });
  const next = await followUpForRecipient();
  assert.equal(next.followUpCount, 1);
  assert.equal(Date.parse(next.followUpDueAt), delivery.sentAt.getTime() + 14 * dayMs);
  assert.equal(next.due, false);
  assert.deepEqual([...sendAttempts].sort(), [...expectedAttempts, otherRooms[0].email].sort());
  assert.deepEqual(mailbox.messagesFor(rejectedRoom.email), []);
  assert.equal(mailbox.realProviderCalls, 0);
});
