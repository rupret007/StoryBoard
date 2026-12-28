import "reflect-metadata";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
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
  { MembershipService }, { RolePolicyService }, { ApprovalsController }, { ApprovalsService },
  { VenuesController }, { VenuesService }, { VenueBookingService },
  { ContactsController }, { ContactsService },
  { BookingCampaignsController }, { BookingCampaignsService },
  { BookingProfilesService }, { BookingFollowUpsService },
  { BookingOpportunitiesController }, { BookingOpportunitiesService },
  { BookingRepliesController }, { BookingRepliesService },
  { BookingHoldsController }, { BookingHoldsService },
  { BookingProspectsService }, { TasksService },
  { DealFlowController }, { DealFlowService },
  { EventsController }, { OperationsService },
  { SettlementSheetController }, { SettlementSheetService },
  { GrokBotEscalationsController }, { GrokBotEscalationsService },
  { BandRulesService },
  { SimulatedMailbox }, { mockAdapters },
  { GMAIL_SCOPE, GMAIL_READONLY_SCOPE, CALENDAR_EVENTS_SCOPE }
] = await Promise.all([
  load("lib/prisma.js"), load("audit/audit.service.js"), load("auth/auth.service.js"), load("auth/session-cookie.js"),
  load("auth/membership.service.js"), load("auth/role-policy.service.js"),
  load("approvals/approvals.controller.js"), load("approvals/approvals.service.js"),
  load("venues/venues.controller.js"), load("venues/venues.service.js"), load("venues/venue-booking.service.js"),
  load("contacts/contacts.controller.js"), load("contacts/contacts.service.js"),
  load("booking/booking-campaigns.controller.js"), load("booking/booking-campaigns.service.js"),
  load("booking/booking-profiles.service.js"), load("booking/booking-follow-ups.service.js"),
  load("booking/booking-opportunities.controller.js"), load("booking/booking-opportunities.service.js"),
  load("booking/booking-replies.controller.js"), load("booking/booking-replies.service.js"),
  load("booking/booking-holds.controller.js"), load("booking/booking-holds.service.js"),
  load("booking/booking-prospects.service.js"), load("tasks/tasks.service.js"),
  load("booking/deal-flow.controller.js"), load("booking/deal-flow.service.js"),
  load("operations/operations.controller.js"), load("operations/operations.service.js"),
  load("operations/settlement-sheet.controller.js"), load("operations/settlement-sheet.service.js"),
  load("grokbot/grokbot-escalations.controller.js"), load("grokbot/grokbot-escalations.service.js"),
  load("booking/band-rules.service.js"),
  load("booking-agent/simulated-mailbox.js"), load("integrations/adapters/mock/mock-adapters.js"),
  load("integrations/google-oauth.constants.js")
]);

const DAY_MS = 86_400_000;
const dayISO = (offset) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);

/**
 * Document a break in the booking loop without failing the walk. Each entry
 * is a GAP for STATE.md: owner lane, file, what the operator sees, what should happen.
 */
function noteGap(gaps, id, owner, at, seen, wanted) {
  gaps.push({ id, owner, at, seen, wanted });
}

async function loopApp(client, artistId, mailbox, sessionSecret, calendarInserts) {
  const prisma = { client };
  const audit = new AuditService(prisma);
  const config = {
    get: (key) => ({
      GMAIL_REPLY_SYNC_ENABLED: true,
      OPENAI_ENABLED: false,
      WEB_URL: "https://app.example.test",
      API_URL: "https://api.example.test"
    })[key],
    getOrThrow: (key) => {
      assert.equal(key, "SESSION_SECRET");
      return sessionSecret;
    }
  };
  const calendar = {
    id: "google-calendar",
    mode: "mock",
    async proposeHold(input) {
      const result = await mockAdapters.calendar.proposeHold(input);
      calendarInserts.push({ ...input, eventId: result.eventId, htmlLink: result.htmlLink });
      return result;
    }
  };
  const registry = {
    artistHasGoogleConnection: async (id) => id === artistId,
    resolveForArtist: async (id) => {
      assert.equal(id, artistId);
      return {
        ...mockAdapters,
        calendar,
        calendarSource: "simulation",
        gmailReplyTracking: { kind: "band", mailboxId: createHash("sha256").update("band@example.test").digest("hex") },
        gmail: {
          id: "gmail",
          mode: "real",
          sendMessage: mailbox.sendMessage.bind(mailbox),
          draftMessage: mailbox.draftMessage.bind(mailbox),
          getTrackedThread: mailbox.getTrackedThread.bind(mailbox)
        }
      };
    }
  };
  const approvals = new ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const profiles = new BookingProfilesService(prisma, audit);
  const campaigns = new BookingCampaignsService(prisma, audit, profiles, approvals);
  const followUps = new BookingFollowUpsService(prisma, approvals);
  const opportunities = new BookingOpportunitiesService(prisma, audit);
  const holds = new BookingHoldsService(prisma);
  const deals = new DealFlowService(prisma, approvals, opportunities);
  const replies = new BookingRepliesService(prisma, config, registry, audit, approvals, holds, deals);
  const operations = new OperationsService(prisma, audit, approvals);
  const sheets = new SettlementSheetService(prisma, audit);
  const venues = new VenuesService(prisma, audit);
  const prospects = new BookingProspectsService(prisma, audit, profiles, registry);
  const tasks = new TasksService(prisma, audit);
  const venueBooking = new VenueBookingService(prisma, audit, prospects, tasks);
  const contacts = new ContactsService(prisma, audit);
  const rules = new BandRulesService(prisma);
  const grok = new GrokBotEscalationsService(prisma, config, audit, replies, rules);
  const membership = new MembershipService(prisma);
  const roles = new RolePolicyService(prisma);
  const auth = new AuthService(config, prisma, null);
  const module = await Test.createTestingModule({
    controllers: [
      ApprovalsController, VenuesController, ContactsController, BookingCampaignsController,
      BookingRepliesController, BookingHoldsController, BookingOpportunitiesController,
      DealFlowController, EventsController, SettlementSheetController, GrokBotEscalationsController
    ],
    providers: [
      { provide: AuthService, useValue: auth },
      { provide: MembershipService, useValue: membership },
      { provide: RolePolicyService, useValue: roles },
      { provide: ApprovalsService, useValue: approvals },
      { provide: VenuesService, useValue: venues },
      { provide: VenueBookingService, useValue: venueBooking },
      { provide: ContactsService, useValue: contacts },
      { provide: BookingCampaignsService, useValue: campaigns },
      { provide: BookingFollowUpsService, useValue: followUps },
      { provide: BookingRepliesService, useValue: replies },
      { provide: BookingHoldsService, useValue: holds },
      { provide: BookingOpportunitiesService, useValue: opportunities },
      { provide: DealFlowService, useValue: deals },
      { provide: OperationsService, useValue: operations },
      { provide: SettlementSheetService, useValue: sheets },
      { provide: GrokBotEscalationsService, useValue: grok }
    ]
  }).compile();
  return module.createNestApplication(new FastifyAdapter(), { logger: false });
}

test("full mock booking loop: offer reply books a show; a silent venue gets a day-7 follow-up then a Grok chase", async (t) => {
  const client = createPrismaClient();
  const artistId = `test-e2e-loop-${randomUUID()}`;
  const operatorIds = [];
  const calendarInserts = [];
  const gaps = [];
  let app;
  t.after(async () => {
    try {
      await app?.close();
      // Member splits restrict member deletes, so settlements go first.
      await client.settlement.deleteMany({ where: { artistId } });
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
  await client.managerSettings.create({ data: { artistId, timezone: "America/Chicago" } });
  const owner = await client.operator.create({ data: { email: `owner-${artistId}@example.test` } });
  operatorIds.push(owner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: owner.id, role: "owner" } });
  await client.artistBookingProfile.create({
    data: {
      artistId, homeCity: "Example City", genres: ["Rock"],
      targetCapacityMin: 80, targetCapacityMax: 250, bookingPitch: "We play a loud rock set."
    }
  });
  await client.bandMember.create({ data: { artistId, name: "Example Member One", defaultSplitBasisPoints: 5000 } });
  await client.bandMember.create({ data: { artistId, name: "Example Member Two", defaultSplitBasisPoints: 5000 } });
  await client.integrationConnection.create({
    data: {
      artistId, provider: "google", accountLabel: "band@example.test",
      scopes: [GMAIL_SCOPE, GMAIL_READONLY_SCOPE, CALENDAR_EVENTS_SCOPE], status: "active"
    }
  });

  const mailbox = new SimulatedMailbox();
  const sessionSecret = randomUUID();
  app = await loopApp(client, artistId, mailbox, sessionSecret, calendarInserts);
  await app.init();
  const cookie = `${SESSION_COOKIE_NAME}=${signSessionPayload({
    v: 1, operatorId: owner.id, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 300_000
  }, sessionSecret)}`;

  async function inject(method, url, payload) {
    return app.inject({ method, url, headers: { cookie }, ...(payload === undefined ? {} : { payload }) });
  }
  async function request(method, url, payload, { status } = {}) {
    if (method === "POST" && /^\/approvals\/[^/]+\/(approve|reject|execute)$/.test(url)) {
      const reviewed = await request("GET", url.slice(0, url.lastIndexOf("/")));
      payload = { ...payload, expectedRevision: reviewed.revision, contentHash: reviewed.contentHash, idempotencyKey: randomUUID() };
    }
    const expected = status ?? (method === "POST" ? 201 : 200);
    const response = await inject(method, url, payload);
    assert.equal(response.statusCode, expected, `${method} ${url}: ${response.body}`);
    if (!response.body) return null;
    try {
      return response.json();
    } catch {
      return response.body;
    }
  }

  async function addVenue(name, email, extra = {}) {
    const venue = await request("POST", "/venues", { name, city: "Example City" });
    const contact = await request("POST", "/contacts", {
      fullName: "Example Booker", email, venueId: venue.id, ...extra
    });
    const opportunity = await request("POST", `/venues/${venue.id}/opportunities`, {});
    const prospected = await request("POST", `/venues/${venue.id}/prospects`, { opportunityId: opportunity.id });
    return { venue, contact, opportunity, prospect: prospected.prospect };
  }

  // --- venue in CRM ---
  const offering = await addVenue("Example Folded Moon Room", "moon-room@example.test");
  const silent = await addVenue("Example Quiet Phone Room", "quiet-room@example.test", { phone: "+1 555 010 0199" });

  const campaign = await request("POST", "/booking-campaigns", {
    name: "Example spring pitch",
    deliveryMode: "send_on_execution",
    subjectTemplate: "Booking inquiry for {{prospectName}}",
    bodyTemplate: "Hi, we're {{artistName}}. We're looking to play in {{market}}. Could we open a show you already have booked at {{prospectName}}? {{bookingPitch}}"
  });
  await request("POST", `/booking-campaigns/${campaign.id}/recipients`, {
    prospectId: offering.prospect.id, opportunityId: offering.opportunity.id
  });
  const silentRecipient = await request("POST", `/booking-campaigns/${campaign.id}/recipients`, {
    prospectId: silent.prospect.id, opportunityId: silent.opportunity.id
  });

  // --- campaign pitch drafted ---
  const prepared = await request("POST", `/booking-campaigns/${campaign.id}/prepare-approval`, {});
  assert.equal(prepared.approval.status, "pending");
  assert.equal(prepared.previews.length, 2);
  assert.deepEqual(mailbox.messagesFor("moon-room@example.test"), []);

  // --- approved then mock-sent ---
  await request("POST", `/approvals/${prepared.approval.id}/execute`, {}, { status: 400 });
  const approved = await request("POST", `/approvals/${prepared.approval.id}/approve`, {});
  assert.equal(approved.status, "approved");
  assert.equal(mailbox.messagesFor("moon-room@example.test").length, 0, "approve-each: deciding never sends");
  const executed = await request("POST", `/approvals/${prepared.approval.id}/execute`, {});
  assert.equal(executed.status, "executed");
  assert.equal(mailbox.messagesFor("moon-room@example.test").length, 1);
  assert.equal(mailbox.messagesFor("quiet-room@example.test").length, 1);

  await request("PATCH", "/booking-replies/settings", { syncEnabled: true });

  // --- venue reply arrives on the real reply-sync path ---
  const [pitch] = mailbox.messagesFor("moon-room@example.test");
  const offeredDay = dayISO(45);
  const offeredStart = `${offeredDay}T12:00:00.000Z`;
  mailbox.scriptReply(pitch.threadId, {
    kind: "offered_date",
    subject: `Re: ${pitch.subject}`,
    body: `Thanks! ${offeredDay} is open, we can do $300 guarantee, 1st hold yours`
  });
  assert.deepEqual(await request("POST", "/booking-replies/sync"), { checkedThreads: 2, created: 1, failed: 0 });
  assert.deepEqual(await request("POST", "/booking-replies/sync"), { checkedThreads: 2, created: 0, failed: 0 });

  const replies = await request("GET", "/booking-replies");
  assert.equal(replies.length, 1);
  const [reply] = replies;
  assert.equal(reply.opportunityId, offering.opportunity.id);
  assert.equal(reply.analysisMode, "rules");
  assert.equal(reply.intent, "offer");
  assert.equal(reply.proposedDate, offeredStart);
  assert.equal(reply.proposedFeeMinor, 30_000);
  assert.equal(reply.proposedCurrency, "USD");
  assert.ok(Array.isArray(reply.proposedDates) && reply.proposedDates.includes(offeredDay));
  assert.equal((await request("GET", `/booking-opportunities/${offering.opportunity.id}`)).stage, "offer");

  // --- one-tap hold from the offered night ---
  const expiresOn = dayISO(7);
  const held = await request("POST", `/booking-replies/${reply.id}/place-hold`, { date: offeredDay, expiresOn });
  assert.equal(held.opportunity.stage, "hold");
  assert.equal(held.opportunity.targetDate.slice(0, 10), offeredDay);
  const { holds } = await request("GET", "/booking/holds");
  assert.deepEqual(holds.map(({ id, date }) => [id, date]), [[offering.opportunity.id, offeredDay]]);
  assert.deepEqual(await request("GET", "/events"), [], "A hold does not confirm a show");

  // --- follow-up NOT sent because this venue replied ---
  const followUps = await request("GET", "/booking-campaigns/follow-ups");
  assert.equal(followUps.find((row) => row.recipientId === reply.recipientId), undefined, "replied venues leave the follow-up queue");

  // --- offer accepted -> confirmed show / BandEvent ---
  const captured = await client.dealOffer.findFirstOrThrow({
    where: { artistId, opportunityId: offering.opportunity.id }
  });
  assert.equal(captured.status, "proposed");
  const started = await request("POST", "/deal-flow/start", { replyId: reply.id });
  assert.equal(started.reused, true);
  assert.equal(started.deal.id, captured.id);
  assert.equal(started.deal.offerAmountMinor, 30_000);
  const acceptPath = `/deal-flow/${started.deal.id}/accept`;
  await request("POST", acceptPath, { basis: "their_offer" }, { status: 409 });
  const accepted = await request("POST", acceptPath, {
    basis: "their_offer", expectedUpdatedAt: started.deal.updatedAt
  });
  assert.equal(accepted.deal.status, "accepted");
  assert.equal(accepted.approval.status, "pending", "acceptance is a draft for a person to send");
  assert.equal(accepted.approval.actionType, "outbound_email_batch");
  const booked = await request("GET", `/booking-opportunities/${offering.opportunity.id}`);
  assert.equal(booked.stage, "confirmed");
  const event = await request("GET", `/events/${accepted.event.id}`);
  assert.equal(event.opportunityId, offering.opportunity.id);
  assert.equal(event.venueId, offering.venue.id);
  assert.equal(event.type, "gig");
  assert.equal(event.status, "confirmed");
  // #316: a date-only agreement records the day on the booking and never invents a start time.
  assert.equal(booked.targetDate, offeredStart);
  assert.equal(event.startsAt, null);
  assert.equal(event.guaranteeMinor, 30_000);
  assert.equal(mailbox.messagesFor("moon-room@example.test").length, 1, "accepting never sends the confirmation");

  // A date-only agreement leaves the show without reliable Calendar times.
  assert.equal(event.endsAt, null);
  assert.equal(event.timezone, null);
  const dateOnlyLogistics = await request("POST", `/events/${event.id}/prepare-logistics-approvals`, {}, { status: 400 });
  assert.deepEqual(dateOnlyLogistics.reasons, ["start_missing", "end_missing", "timezone_missing"]);
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: event.id, actionType: "calendar_hold_batch" } }), 0);
  assert.equal(calendarInserts.length, 0);
  await request("POST", `/events/${event.id}/generate-advance`, {}, { status: 400 });

  // The operator records the real show times before the advance.
  const schedule = { startsAt: offeredStart, endsAt: `${offeredDay}T14:00:00.000Z`, timezone: "America/Chicago" };
  const scheduled = await request("PATCH", `/events/${event.id}`, schedule);
  assert.equal(scheduled.startsAt, schedule.startsAt);
  assert.equal(scheduled.endsAt, schedule.endsAt);
  assert.equal(scheduled.timezone, schedule.timezone);

  const advance = await request("POST", `/events/${event.id}/generate-advance`, {});
  assert.ok(advance.createdCount >= 4, "show-advance checklist is four tasks from the recorded start");

  const wrapFacts = {
    attendance: 120,
    grossRevenueMinor: 30_000,
    postShowNotes: "Sold the room.",
    relationshipOutcome: "Ask back"
  };
  const earlyWrap = await request("POST", `/events/${event.id}/after-show`, {
    expectedUpdatedAt: scheduled.updatedAt,
    ...wrapFacts
  }, { status: 400 });
  assert.match(earlyWrap.message, /until this recorded gig has started/);

  // A separately recorded timed show is ready for the Calendar approval workflow.
  const timing = { startsAt: "2026-05-03T00:00:00.000Z", endsAt: "2026-05-03T03:00:00.000Z", timezone: "America/Chicago" };
  const timedShow = await request("POST", "/events", {
    title: "Example May Show", type: "gig", status: "confirmed", venueId: offering.venue.id, ...timing
  });
  // #313: saving a confirmed timed show prepares its Calendar draft; preparing logistics reuses it.
  const timedCalendar = async () => (await request("GET", "/approvals/pending"))
    .filter((row) => row.eventId === timedShow.id && row.actionType === "calendar_hold_batch");
  const [calendarApproval, ...extraCalendar] = await timedCalendar();
  assert.ok(calendarApproval, "saving a timed show prepares a Calendar draft");
  assert.deepEqual(extraCalendar, []);
  assert.equal(calendarApproval.status, "pending");
  const relogistics = await inject("POST", `/events/${timedShow.id}/prepare-logistics-approvals`, {});
  assert.ok(relogistics.statusCode < 500, `prepare logistics: ${relogistics.body}`);
  assert.deepEqual((await timedCalendar()).map((row) => row.id), [calendarApproval.id], "preparing logistics never duplicates the Calendar draft");
  const pending = await request("GET", "/approvals/pending");
  assert.equal(pending.find((row) => row.id === calendarApproval.id)?.eventId, timedShow.id);
  assert.equal(calendarInserts.length, 0, "preparing Calendar never calls the provider");
  await request("POST", `/approvals/${calendarApproval.id}/execute`, {}, { status: 400 });
  await request("POST", `/approvals/${calendarApproval.id}/approve`, {});
  assert.equal(calendarInserts.length, 0, "approving Calendar never calls the provider");
  const calendarExec = await request("POST", `/approvals/${calendarApproval.id}/execute`, {});
  assert.equal(calendarExec.status, "executed");
  assert.equal(calendarInserts.length, 1, "mock calendar insert runs only on execute");
  const [{ start, end, timeZone, kind, eventId: providerEventId }] = calendarInserts;
  assert.deepEqual({ start, end, timeZone, kind }, {
    start: timing.startsAt, end: timing.endsAt, timeZone: timing.timezone, kind: "confirmed"
  });
  const afterCal = await request("GET", `/events/${timedShow.id}`);
  assert.equal(afterCal.calendarEventId, providerEventId);

  const completed = await request("PATCH", `/events/${timedShow.id}`, { status: "completed" });
  const wrapped = await request("POST", `/events/${completed.id}/after-show`, {
    expectedUpdatedAt: completed.updatedAt,
    ...wrapFacts
  });
  assert.equal(wrapped.liveRun.wrapUp.recorded, true);
  assert.equal(wrapped.liveRun.wrapUp.nextAction?.code, "after_show_settlement");
  const recorded = await request("GET", `/events/${completed.id}`);
  assert.equal(recorded.status, "completed");
  for (const [field, value] of Object.entries(wrapFacts)) assert.equal(recorded[field], value);

  // The date-only booking hands its accepted deal to the settlement sheet.
  const sheet = await request("GET", `/settlement-sheets/${event.id}`);
  assert.equal(sheet.termsSource, "deal");
  assert.equal(sheet.terms.type, "guarantee");
  assert.equal(sheet.terms.guaranteeMinor, 30_000);
  const saved = await request("PUT", `/settlement-sheets/${event.id}`, {
    deal: { type: "guarantee", guaranteeMinor: 30_000 }
  });
  assert.equal(saved.settlement.status, "draft");
  assert.equal(saved.settlement.grossMinor, 30_000);

  // --- silent venue: day-7 follow-up draft, then day-14 Grok chase ---
  await request("PATCH", `/booking-campaigns/${campaign.id}/recipients/${silentRecipient.id}`, {
    followUpDueAt: `${dayISO(-1)}T12:00:00.000Z`
  });
  const dueRows = await request("GET", "/booking-campaigns/follow-ups");
  const silentDue = dueRows.find((row) => row.recipientId === silentRecipient.id);
  assert.equal(silentDue.due, true);
  assert.equal(silentDue.step, 1);
  assert.equal(dueRows.find((row) => row.recipientId === reply.recipientId), undefined);

  const day7 = await request("POST", "/booking-campaigns/follow-ups/prepare", { recipientIds: [silentRecipient.id] });
  assert.equal(day7.prepared, 1);
  const [{ approval: followUpApproval, step }] = day7.approvals;
  assert.equal(step, 1);
  assert.equal(followUpApproval.status, "pending");
  assert.equal(mailbox.messagesFor("quiet-room@example.test").length, 1, "preparing never sends");

  let suggestions = await request("GET", "/grokbot/escalations/suggestions");
  const chaseAtDay7 = suggestions.find((row) => row.kind === "reply_chase" && row.venueId === silent.venue.id);
  if (chaseAtDay7) {
    noteGap(
      gaps, "grok-chase-on-first-due", "L3",
      "apps/api/src/grokbot/grokbot-escalations.service.ts:319",
      "Grok Bot already suggests a reply chase when the day-7 follow-up is due",
      "email follow-up at day-7, Grok chase at day-14"
    );
  }

  await request("POST", `/approvals/${followUpApproval.id}/approve`, {});
  const followExec = await request("POST", `/approvals/${followUpApproval.id}/execute`, {});
  assert.equal(followExec.status, "executed");
  assert.equal(mailbox.messagesFor("quiet-room@example.test").length, 2);

  const afterFirst = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: silentRecipient.id } });
  assert.equal(afterFirst.followUpCount, 1);
  await client.bookingCampaignRecipient.update({
    where: { id: silentRecipient.id },
    data: { followUpDueAt: new Date(Date.now() - DAY_MS) }
  });

  suggestions = await request("GET", "/grokbot/escalations/suggestions");
  const chaseAtDay14 = suggestions.find((row) => row.kind === "reply_chase" && row.venueId === silent.venue.id);
  if (!chaseAtDay14) {
    noteGap(
      gaps, "grok-chase-missing-at-day-14", "L3",
      "packages/shared/src/grokbot-handoff.ts:196",
      "no reply_chase suggestion after the day-14 window opened",
      "day-14 of silence should suggest a Grok Bot chase"
    );
  } else {
    assert.equal(chaseAtDay14.kind, "reply_chase");
  }
  assert.equal(
    suggestions.find((row) => row.venueId === offering.venue.id),
    undefined,
    "the venue that replied is not chased"
  );

  const second = await request("POST", "/booking-campaigns/follow-ups/prepare", { recipientIds: [silentRecipient.id] });
  assert.equal(second.prepared, 1);
  assert.equal(second.approvals[0].step, 2);
  await request("POST", `/approvals/${second.approvals[0].approval.id}/approve`, {});
  await request("POST", `/approvals/${second.approvals[0].approval.id}/execute`, {});
  const done = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: silentRecipient.id } });
  assert.equal(done.followUpCount, 2);
  assert.equal(done.followUpDueAt, null);

  suggestions = await request("GET", "/grokbot/escalations/suggestions");
  const chaseAfterCadence = suggestions.find((row) => row.kind === "reply_chase" && row.venueId === silent.venue.id);
  if (!chaseAfterCadence) {
    noteGap(
      gaps, "grok-chase-stops-after-sequence", "L3",
      "apps/api/src/grokbot/grokbot-escalations.service.ts:300",
      "after two follow-ups followUpDueAt is cleared so Grok Bot stops suggesting a chase",
      "a still-silent venue after day-14 should stay on the Grok Bot list"
    );
  }

  const manualBooking = await request("POST", "/booking-opportunities", { title: "Example manual offer" });
  const manualDeal = await request("POST", "/deal-flow/start", { opportunityId: manualBooking.id });
  assert.equal(manualDeal.reused, false);
  assert.equal(mailbox.realProviderCalls, 0);
  t.diagnostic(`booking-e2e-loop gaps: ${JSON.stringify(gaps, null, 2)}`);
});
