import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

const testDatabaseUrl = requireTestDatabaseUrl();
process.env.DATABASE_URL = testDatabaseUrl;

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };

const [
  prismaMod,
  auditMod,
  contactsMod,
  bookingMod,
  tasksMod,
  profilesMod,
  prospectsMod,
  campaignsMod,
  approvalsMod,
  approvalsControllerMod,
  membershipMod,
  rolesMod,
  telegramMod,
  mockAdaptersMod,
  managerMod,
  managerEvaluationMod,
  operationsMod,
  merchMod,
  fansMod
] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("contacts/contacts.service.js"),
  load("booking/booking-opportunities.service.js"),
  load("tasks/tasks.service.js"),
  load("booking/booking-profiles.service.js"),
  load("booking/booking-prospects.service.js"),
  load("booking/booking-campaigns.service.js"),
  load("approvals/approvals.service.js"),
  load("approvals/approvals.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js"),
  load("workflow-automation/telegram-registration.service.js"),
  load("integrations/adapters/mock/mock-adapters.js"),
  load("manager/manager.service.js"),
  load("manager/manager-evaluation.js"),
  load("operations/operations.service.js"),
  load("operations/merch.service.js"),
  load("operations/fans.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);

// This reset truncates every band, so `test:integration` runs files one at a
// time (--test-concurrency=1); other files' fixtures would vanish mid-test.
async function resetDatabase() {
  await client.$executeRawUnsafe(
    'TRUNCATE TABLE "Artist", "Operator" RESTART IDENTITY CASCADE'
  );
}

before(resetDatabase);
after(async () => {
  await resetDatabase();
  await client.$disconnect();
});

test("database integration: booking loop follows offers and holds through show logistics and settlement", async () => {
  const { BookingLoopService } = await load("booking/booking-loop.service.js");
  const { id: artistId } = await client.artist.create({ data: { name: "Test Band", slug: "test-booking-actions" } });
  const now = new Date("2030-12-02T12:00:00Z");
  const day = (date) => new Date(`2030-${date}T12:00:00Z`);
  const holdDay = day("12-11");
  const member = await client.bandMember.create({ data: { artistId, name: "Test Member" } });
  await client.memberUnavailability.create({
    data: { artistId, bandMemberId: member.id, startsOn: holdDay, endsOn: holdDay, note: "Example private note" }
  });
  const offer = await client.dealOffer.create({
    data: { artistId, title: "Example Offer", status: "proposed", expiresAt: holdDay, buyerEmail: "buyer@example.com" }
  });
  const noExpiry = await client.dealOffer.create({ data: { artistId, title: "Example Open Offer", status: "negotiating" } });
  await client.dealOffer.create({ data: { artistId, title: "Example Accepted Offer", status: "accepted" } });
  const hold = await client.bookingOpportunity.create({
    data: { artistId, title: "Example Hold", stage: "hold", targetDate: holdDay }
  });
  const stalled = await client.bookingOpportunity.create({
    data: { artistId, title: "Example Conversation", stage: "conversation", updatedAt: day("11-20") }
  });
  const outreach = await client.bookingOpportunity.create({
    data: { artistId, title: "Example Outreach", stage: "outreach", updatedAt: day("11-20") }
  });
  await client.auditEvent.create({ data: { artistId, aggregateType: "BookingOpportunity", aggregateId: outreach.id,
    action: "booking.created", metadata: { stage: "outreach" }, createdAt: day("11-20") } });
  const campaignOutreach = await client.bookingOpportunity.create({
    data: { artistId, title: "Example Campaign Outreach", stage: "outreach", updatedAt: day("11-20") }
  });
  const prospect = await client.bookingProspect.create({
    data: { artistId, kind: "festival", name: "Example Festival", city: "Test City" }
  });
  const approval = await client.approvalRequest.create({
    data: { artistId, title: "Example Campaign Approval", status: "approved", actionType: "outbound_email_batch", payload: {} }
  });
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "Example Campaign", subjectTemplate: "Example subject", bodyTemplate: "Example body", approvalRequestId: approval.id }
  });
  const recipient = await client.bookingCampaignRecipient.create({
    data: { campaignId: campaign.id, prospectId: prospect.id, opportunityId: campaignOutreach.id, status: "sent" }
  });
  await client.bookingCampaignDelivery.create({
    data: { artistId, approvalId: approval.id, recipientId: recipient.id, status: "sent", sentAt: day("11-20") }
  });

  const gig = (title, startsAt, extra = {}) =>
    client.bandEvent.create({ data: { artistId, type: "gig", status: "confirmed", title, startsAt, ...extra } });
  const advance = await gig("Example Upcoming Show", day("12-05"), { doorsAt: day("12-05") });
  await gig("Example Distant Show", day("12-24"));
  const settle = await gig("Example Past Show", day("11-15"));
  const finalized = await gig("Example Settled Show", day("11-20"));
  await client.settlement.create({ data: { artistId, eventId: finalized.id, status: "finalized" } });

  const plan = await new BookingLoopService(prisma).get(artistId, now);
  const steps = Object.fromEntries(plan.steps.map((step) => [step.id, step]));
  assert.equal(plan.nextStepId, "offers");
  assert.equal(steps["follow-ups"].count, 2);
  for (const [key, ids] of Object.entries({
    offers: [offer.id, noExpiry.id], holds: [hold.id], stalled: [stalled.id], advance: [advance.id], settle: [settle.id]
  })) {
    assert.equal(steps[key].count, ids.length, key);
    assert.deepEqual(steps[key].items.map(({ id }) => id), ids);
  }
  assert.deepEqual(steps.offers.items.map(({ detail }) => detail), ["Expires Dec 11", "No expiry"]);
  assert.equal(steps.holds.items[0].detail, "in 9 days · Conflict: a member is away");
  assert.equal(steps.advance.items[0].detail, "Missing load-in time");
  assert.equal(steps.advance.items[0].href, `/operations/events/${advance.id}`);
  assert.doesNotMatch(JSON.stringify(plan), /buyer@example\.com|Example private note/);
});

test("database integration: finalized settlement, cash entries and ledger export", async () => {
  const { LedgerService } = await load("operations/ledger.service.js");
  const { LedgerController } = await load("operations/operations.controller.js");
  const artist = await client.artist.create({ data: { name: "Test Band", slug: "test-ledger-band" } });
  const operator = await client.operator.create({ data: { email: "ledger-owner@example.com" } });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  const member = await client.bandMember.create({ data: { artistId: artist.id, name: "Test Member" } });
  const event = await client.bandEvent.create({ data: { artistId: artist.id, type: "gig", title: "Example Hall" } });
  const ops = new operationsMod.OperationsService(prisma, audit);
  const ledger = new LedgerController(ops, new membershipMod.MembershipService(prisma),
    new rolesMod.RolePolicyService(prisma), new LedgerService(prisma, audit));
  const req = { storyboardSession: { currentArtistId: artist.id } };
  const settlement = await ops.createSettlement(artist.id, {
    eventId: event.id, grossMinor: 10000, currency: "USD", splits: [{ bandMemberId: member.id, basisPoints: 10000 }]
  }, operator.email, operator.id);
  assert.equal((await ledger.summary({}, operator, req))[0].balanceMinor, 0);
  await ops.finalizeSettlement(artist.id, settlement.id, operator.email, operator.id);
  await ledger.create({ bandMemberId: member.id, kind: "payment", amountMinor: 2500, occurredOn: "2000-01-01" }, operator, req);
  await ledger.create({ bandMemberId: member.id, kind: "reimbursement", amountMinor: 1000, occurredOn: "2000-01-02", note: "Example fuel" }, operator, req);
  const cad = await ledger.create({ bandMemberId: member.id, kind: "payment", amountMinor: 3000,
    currency: "cad", occurredOn: "2000-01-03" }, operator, req);
  assert.equal(cad.currency, "CAD");
  assert.deepEqual(await ledger.currencies(operator, req), ["CAD", "USD"]);
  assert.equal((await ledger.summary({ currency: "CAD" }, operator, req))[0].balanceMinor, -3000);
  const [row] = await ledger.summary({}, operator, req);
  assert.deepEqual(row, { bandMemberId: member.id, name: member.name, active: true, earnedMinor: 10000,
    reimbursedMinor: 1000, paidMinor: 2500, advancedMinor: 0, adjustmentMinor: 0, balanceMinor: 8500 });
  const reply = { headers() {}, type() {} };
  const csv = await ledger.export({}, operator, req, reply);
  assert.match(csv, /2000-01-01,"Test Member",payment,"",-25.00,-25.00,""/);
  assert.match(csv, /2000-01-02,"Test Member",reimbursement,"",10.00,-15.00,"Example fuel"/);
  assert.match(csv, /"Test Member",earned,"Example Hall",100.00,85.00,""/);
  assert.doesNotMatch(csv, /2000-01-03/);
});

test("database integration: the calendar serves a gig and rehearsal to a band viewer", async () => {
  const { EventsController } = await load("operations/operations.controller.js");
  const { AuthService } = await load("auth/auth.service.js");
  const { OperationsService } = operationsMod;
  const { MembershipService } = membershipMod;
  const { RolePolicyService } = rolesMod;
  const artist = await client.artist.create({ data: { name: "Test Calendar Band", slug: "test-calendar-band" } });
  const [owner, viewer] = await Promise.all([
    client.operator.create({ data: { email: "calendar-owner@example.com" } }),
    client.operator.create({ data: { email: "calendar-viewer@example.com" } })
  ]);
  await client.artistMembership.createMany({ data: [
    { artistId: artist.id, operatorId: owner.id, role: "owner" },
    { artistId: artist.id, operatorId: viewer.id, role: "viewer" }
  ] });
  const venue = await client.venue.create({ data: { artistId: artist.id, name: "Example Hall", city: "Test City" } });
  const operations = new OperationsService(prisma, audit);
  const gig = await operations.createEvent(artist.id, {
    type: "gig", status: "confirmed", title: "Test Gig", currency: "USD",
    startsAt: "2042-06-06T00:30:00Z", timezone: "America/Chicago", venueId: venue.id
  }, owner.email, owner.id);
  const rehearsal = await operations.createEvent(artist.id, {
    type: "rehearsal", status: "confirmed", title: "Test Rehearsal", currency: "USD",
    startsAt: "2042-06-05T17:00:00Z", locationName: "Example Studio"
  }, owner.email, owner.id);

  const module = await Test.createTestingModule({
    controllers: [EventsController],
    providers: [
      { provide: OperationsService, useValue: operations },
      { provide: MembershipService, useValue: new MembershipService(prisma) },
      { provide: RolePolicyService, useValue: new RolePolicyService(prisma) },
      { provide: AuthService, useValue: {
        parseSessionFromRequest: () => ({ operatorId: viewer.id, currentArtistId: artist.id }),
        loadOperatorOrThrow: async () => viewer,
        isDevBypassSession: () => false
      } }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter());
  try {
    await app.init();
    const response = await app.inject({ method: "GET", url: "/events/calendar?from=2042-06-05&to=2042-06-05" });
    assert.equal(response.statusCode, 200, response.body);
    const events = response.json();
    assert.deepEqual(events.map(({ id, type, localDate }) => [id, type, localDate]), [
      [rehearsal.id, "rehearsal", "2042-06-05"], [gig.id, "gig", "2042-06-05"]
    ]);
    assert.deepEqual(events.map(({ venue }) => venue), [
      { name: "Example Studio", city: null }, { name: "Example Hall", city: "Test City" }
    ]);
  } finally {
    await app.close();
  }
});

test("database integration: band week shows upcoming band work to a viewer", async () => {
  const { DashboardController } = await load("dashboard/dashboard.controller.js");
  const { id: artistId } = await client.artist.create({ data: { name: "Test Band Week", slug: "test-band-week" } });
  const viewer = await client.operator.create({ data: { email: "band-week-viewer@example.com" } });
  await client.artistMembership.create({ data: { artistId, operatorId: viewer.id, role: "viewer" } });
  const member = await client.bandMember.create({ data: { artistId, name: "Test Member", linkedOperatorId: viewer.id } });
  const at = (days) => new Date(Date.now() + days * 86_400_000);
  const showTime = at(3);
  const showDay = showTime.toISOString().slice(0, 10);
  const createEvent = (type, title, startsAt, status = "confirmed") => client.bandEvent.create({
    data: { artistId, type, title, startsAt, status, timezone: "UTC", locationName: "Example Hall", productionNotes: "Example private note" }
  });
  const [show, rehearsal, , withSettlement, item] = await Promise.all([
    createEvent("gig", "Example Gig", showTime),
    createEvent("rehearsal", "Example Rehearsal", at(4)),
    createEvent("gig", "Example Unsettled Gig", at(-5)),
    createEvent("gig", "Example Settled Gig", at(-6)),
    client.merchItem.create({ data: { artistId, name: "Example Tee", priceMinor: 1000, onHand: 2, lowStockAt: 2 } }),
    createEvent("gig", "Example Cancelled Gig", at(1), "cancelled"),
    createEvent("gig", "Example Old Gig", at(-61)),
    client.merchItem.create({ data: { artistId, name: "Example Hat", priceMinor: 1000, onHand: 2 } }),
    client.memberUnavailabilityRule.create({
      data: { artistId, bandMemberId: member.id, frequency: "weekly", weekday: showTime.getUTCDay(),
        startsOn: new Date(showDay), untilOn: new Date(showDay), note: "Example private note" }
    }),
    client.task.createMany({ data: [
      { artistId, bandMemberId: member.id, title: "Example open task" },
      { artistId, bandMemberId: member.id, title: "Example completed task", status: "done" },
      { artistId, title: "Example unassigned task" }
    ] })
  ]);
  await client.settlement.create({ data: { artistId, eventId: withSettlement.id, status: "finalized" } });
  const controller = new DashboardController(prisma, new membershipMod.MembershipService(prisma), {});
  assert.deepEqual(await controller.bandWeek(viewer, { storyboardSession: { currentArtistId: artistId } }), {
    nextShow: { id: show.id, title: show.title, startsAt: showTime, status: "confirmed", timezone: "UTC", locationName: "Example Hall" },
    nextRehearsal: { id: rehearsal.id, title: rehearsal.title, startsAt: rehearsal.startsAt, status: "confirmed", timezone: "UTC", locationName: "Example Hall" },
    away: [{ bandMemberId: member.id, name: member.name, date: showDay, recurring: true }],
    conflicts: 1,
    lowStock: [{ id: item.id, name: item.name, variant: null, onHand: 2, lowStockAt: 2 }],
    unsettledShows: 1,
    myOpenTasks: 1
  });
});

test("merch sales and undo update real stock and concurrent sales cannot oversell", async () => {
  const artist = await client.artist.create({ data: { name: "Test Band", slug: "test-merch-band" } });
  const event = await client.bandEvent.create({ data: { artistId: artist.id, type: "gig", title: "Example Hall Show" } });
  const otherEvent = await client.bandEvent.create({ data: { artistId: artist.id, type: "gig", title: "Example Hall Second Show" } });
  const actor = await client.operator.create({ data: { email: "merch-owner@example.com" } });
  const merch = new merchMod.MerchService(prisma, audit);
  const operations = new operationsMod.OperationsService(prisma, audit);
  const item = await merch.createItem(artist.id, { name: "Example Tee", onHand: 10, priceMinor: 1500, lowStockAt: 8 }, actor);
  const record = (quantity) => merch.recordSale(artist.id, { itemId: item.id, eventId: event.id, quantity }, actor);
  const stock = async () => (await client.merchItem.findUniqueOrThrow({ where: { id: item.id, artistId: artist.id } })).onHand;

  assert.equal((await merch.items(artist.id))[0].lowStock, false);
  const sale = await record(2);
  assert.equal(await stock(), 8);
  assert.equal((await merch.items(artist.id))[0].lowStock, true);
  assert.equal((await merch.lowStockItems(artist.id))[0].id, item.id);
  assert.equal((await merch.summary(artist.id, event.id)).grossMinor, 3000);
  await merch.undoSale(artist.id, sale.id, actor);
  assert.equal(await stock(), 10);
  assert.equal((await merch.summary(artist.id, event.id)).units, 0);

  const attempts = await Promise.allSettled([record(6), record(6)]);
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(attempts.find((result) => result.status === "rejected")?.reason?.getStatus(), 409);
  assert.equal(await stock(), 4);
  assert.equal((await merch.summary(artist.id, event.id)).units, 6);

  await merch.recordSale(artist.id, { itemId: item.id, eventId: otherEvent.id, quantity: 1 }, actor);
  await operations.createSettlement(artist.id, { eventId: event.id, grossMinor: 10000, currency: "USD", splits: [] }, actor.email, actor.id);
  const [settlement] = await operations.settlements(artist.id);
  assert.equal(settlement.grossMinor, 10000);
  assert.equal(settlement.merch.grossMinor, 9000);
  assert.equal(settlement.merch.units, 6);
  assert.equal(settlement.merch.pendingMinor, 9000);

  // Applying merch to the gross is enforced on the server: it is idempotent and never double counts.
  const apply = () => operations.patchSettlement(artist.id, settlement.id, {}, actor.email, actor.id, { applyMerch: true });
  const settled = await Promise.allSettled([apply(), apply()]);
  assert.equal(settled.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(settled.find((result) => result.status === "rejected")?.reason?.getStatus(), 409);
  let [after] = await operations.settlements(artist.id);
  assert.equal(after.grossMinor, 19000);
  assert.equal(after.merchAppliedMinor, 9000);
  assert.equal(after.merch.pendingMinor, 0);
  await assert.rejects(apply, (error) => error?.getStatus?.() === 409);
  assert.equal((await operations.settlements(artist.id))[0].grossMinor, 19000);

  // Merch sold afterwards adds only the new amount.
  await record(1);
  [after] = await operations.settlements(artist.id);
  assert.equal(after.merch.grossMinor, 10500);
  assert.equal(after.merch.pendingMinor, 1500);
  await apply();
  [after] = await operations.settlements(artist.id);
  assert.equal(after.grossMinor, 20500);
  assert.equal(after.merchAppliedMinor, 10500);
  await assert.rejects(apply, (error) => error?.getStatus?.() === 409);

  // Other bands cannot apply this band's settlement, and finalized settlements stay immutable.
  const otherBand = await client.artist.create({ data: { name: "Test Other Band", slug: "test-merch-other-band" } });
  await assert.rejects(() => operations.patchSettlement(otherBand.id, settlement.id, {}, actor.email, actor.id, { applyMerch: true }),
    (error) => error?.getStatus?.() === 404);
  await client.settlement.update({ where: { id: settlement.id }, data: { status: "finalized" } });
  await assert.rejects(apply, (error) => error?.getStatus?.() === 400);
  assert.equal((await operations.settlements(artist.id))[0].grossMinor, 20500);
});

test("database integration: tenant links, roles, registration binding, and audits", async () => {
  const [artistA, artistB] = await Promise.all([
    client.artist.create({ data: { name: "Artist A", slug: "artist-a-test" } }),
    client.artist.create({ data: { name: "Artist B", slug: "artist-b-test" } })
  ]);
  const [owner, viewer] = await Promise.all([
    client.operator.create({ data: { email: "owner@test.invalid" } }),
    client.operator.create({ data: { email: "viewer@test.invalid" } })
  ]);
  await client.artistMembership.createMany({
    data: [
      { artistId: artistA.id, operatorId: owner.id, role: "owner" },
      { artistId: artistA.id, operatorId: viewer.id, role: "viewer" }
    ]
  });

  const rolePolicy = new rolesMod.RolePolicyService(prisma);
  await rolePolicy.assertOwner(owner.id, artistA.id);
  await assert.rejects(
    () => rolePolicy.assertCanMutateWorkflow(viewer.id, artistA.id),
    (error) => error?.getStatus?.() === 403
  );

  const foreignVenue = await client.venue.create({
    data: { artistId: artistB.id, name: "Foreign venue", city: "Elsewhere" }
  });
  const ownedVenue = await client.venue.create({
    data: { artistId: artistA.id, name: "Owned venue", city: "Home" }
  });
  const foreignOpportunity = await client.bookingOpportunity.create({
    data: { artistId: artistB.id, title: "Foreign opportunity" }
  });
  const contacts = new contactsMod.ContactsService(prisma, audit);
  const booking = new bookingMod.BookingOpportunitiesService(prisma, audit);
  const tasks = new tasksMod.TasksService(prisma, audit);
  await assert.rejects(
    () =>
      contacts.create(artistA.id, {
        fullName: "Cross-artist contact",
        venueId: foreignVenue.id
      }),
    (error) => error?.getStatus?.() === 404
  );
  assert.equal(
    await client.contact.count({ where: { artistId: artistA.id } }),
    0
  );
  assert.equal(
    await client.auditEvent.count({ where: { artistId: artistA.id } }),
    0
  );

  const contact = await contacts.create(artistA.id, {
    fullName: "Owned contact",
    venueId: ownedVenue.id
  });
  assert.equal(contact.venueId, ownedVenue.id);
  assert.equal(
    await client.auditEvent.count({
      where: { artistId: artistA.id, action: "contact.created" }
    }),
    1
  );

  await assert.rejects(
    () =>
      booking.create(artistA.id, {
        title: "Cross-artist booking",
        venueId: foreignVenue.id
      }),
    (error) => error?.getStatus?.() === 404
  );
  assert.equal(
    await client.bookingOpportunity.count({ where: { artistId: artistA.id } }),
    0
  );
  const opportunity = await booking.create(artistA.id, {
    title: "Owned opportunity",
    venueId: ownedVenue.id
  });

  await assert.rejects(
    () =>
      tasks.create(artistA.id, {
        title: "Cross-artist task",
        opportunityId: foreignOpportunity.id
      }),
    (error) => error?.getStatus?.() === 404
  );
  assert.equal(await client.task.count({ where: { artistId: artistA.id } }), 0);
  const prerequisiteTask = await tasks.create(artistA.id, {
    title: "Confirm the performance date"
  });
  const ownedTask = await tasks.create(artistA.id, {
    title: "Owned opportunity task",
    opportunityId: opportunity.id,
    dueAt: "2026-07-15"
  });
  const foreignTask = await client.task.create({ data: { artistId: artistB.id, title: "Foreign prerequisite" } });
  const lateTask = await client.task.create({ data: { artistId: artistA.id, title: "Late prerequisite", dueAt: new Date("2026-07-20T00:00:00.000Z") } });
  await Promise.all([
    tasks.addPrerequisite(artistA.id, ownedTask.id, prerequisiteTask.id, owner.email, owner.id),
    tasks.addPrerequisite(artistA.id, ownedTask.id, prerequisiteTask.id, owner.email, owner.id)
  ]);
  assert.equal(await client.taskDependency.count({ where: { artistId: artistA.id } }), 1);
  await assert.rejects(() => tasks.addPrerequisite(artistA.id, prerequisiteTask.id, ownedTask.id, owner.email, owner.id), /create a task cycle/);
  await assert.rejects(() => tasks.addPrerequisite(artistA.id, ownedTask.id, lateTask.id, owner.email, owner.id), /due after the task/);
  await assert.rejects(() => tasks.addPrerequisite(artistA.id, ownedTask.id, foreignTask.id, owner.email, owner.id), (error) => error?.getStatus?.() === 404);
  await assert.rejects(() => tasks.patch(artistA.id, ownedTask.id, { status: "done" }, owner.email, owner.id), /Complete every prerequisite/);
  await tasks.patch(artistA.id, prerequisiteTask.id, { status: "done" }, owner.email, owner.id);
  await tasks.patch(artistA.id, ownedTask.id, { status: "done" }, owner.email, owner.id);
  await assert.rejects(() => tasks.patch(artistA.id, prerequisiteTask.id, { status: "todo" }, owner.email, owner.id), /cannot be reopened/);
  await tasks.removePrerequisite(artistA.id, ownedTask.id, prerequisiteTask.id, owner.email, owner.id);

  const registration = new telegramMod.TelegramRegistrationService(
    prisma,
    audit,
    { get: (key) => (key === "TELEGRAM_REGISTRATION_TTL_MINUTES" ? 5 : undefined) }
  );
  const issued = await registration.createRegistrationToken({
    artistId: artistA.id,
    createdByOperatorId: owner.id,
    operatorLabel: "owner@test.invalid"
  });
  await registration.handleWebhookUpdate({
    message: { text: `/start ${issued.startPayload}`, chat: { id: 987654 } }
  });
  const linkedArtist = await client.artist.findUniqueOrThrow({
    where: { id: artistA.id }
  });
  const token = await client.telegramRegistrationToken.findFirstOrThrow({
    where: { artistId: artistA.id }
  });
  assert.equal(linkedArtist.telegramChatId, "987654");
  assert.ok(token.consumedAt);
  assert.equal(token.boundChatId, "987654");

  await registration.handleWebhookUpdate({
    message: { text: `/start ${issued.startPayload}`, chat: { id: 111111 } }
  });
  const auditActions = await client.auditEvent.findMany({
    where: { artistId: artistA.id },
    select: { action: true },
    orderBy: { createdAt: "asc" }
  });
  assert.deepEqual(
    auditActions.map((event) => event.action),
    [
      "contact.created",
      "booking.created",
      "task.created",
      "task.created",
      "task.prerequisite_added",
      "task.updated",
      "task.updated",
      "task.prerequisite_removed",
      "telegram.registration.token_created",
      "telegram.registration.bound",
      "telegram.registration.failed"
    ]
  );
});

test("database integration: approval work queue is tenant-scoped and viewer-safe", async () => {
  const [artist, foreignArtist] = await Promise.all([
    client.artist.create({ data: { name: "Approval Queue Artist", slug: "approval-queue-artist-test" } }),
    client.artist.create({ data: { name: "Foreign Approval Queue Artist", slug: "foreign-approval-queue-artist-test" } })
  ]);
  const [owner, member, viewer, foreignOperator] = await Promise.all([
    client.operator.create({ data: { email: "approval-owner@test.invalid" } }),
    client.operator.create({ data: { email: "approval-member@test.invalid" } }),
    client.operator.create({ data: { email: "approval-viewer@test.invalid" } }),
    client.operator.create({ data: { email: "approval-foreign@test.invalid" } })
  ]);
  await client.artistMembership.createMany({
    data: [
      { artistId: artist.id, operatorId: owner.id, role: "owner" },
      { artistId: artist.id, operatorId: member.id, role: "member" },
      { artistId: artist.id, operatorId: viewer.id, role: "viewer" },
      { artistId: foreignArtist.id, operatorId: foreignOperator.id, role: "owner" }
    ]
  });

  const [pending, ready, active, unknown, failed, nonExecutable, foreignApproval] = await Promise.all([
    client.approvalRequest.create({ data: { artistId: artist.id, title: "Review buyer draft", status: "pending", actionType: "outbound_email_batch", payload: { drafts: [] } } }),
    client.approvalRequest.create({ data: { artistId: artist.id, title: "Create show folder", status: "approved", actionType: "drive_ensure_folder", payload: { folderName: "Show files" }, approvedAt: new Date() } }),
    client.approvalRequest.create({ data: { artistId: artist.id, title: "Calendar hold still running", status: "approved", actionType: "calendar_hold_batch", payload: { holds: [] }, approvedAt: new Date(), executionAttemptedAt: new Date() } }),
    client.approvalRequest.create({ data: { artistId: artist.id, title: "Reconcile Calendar hold", status: "approved", actionType: "calendar_hold_batch", payload: { holds: [] }, approvedAt: new Date(), executionAttemptedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } }),
    client.approvalRequest.create({ data: { artistId: artist.id, title: "Reconcile campaign send", status: "failed", actionType: "outbound_email_send_batch", payload: { drafts: [] }, approvedAt: new Date(), executionAttemptedAt: new Date() } }),
    client.approvalRequest.create({ data: { artistId: artist.id, title: "Recorded release checklist", status: "approved", actionType: "release_checklist_draft", payload: { steps: [] }, approvedAt: new Date() } }),
    client.approvalRequest.create({ data: { artistId: foreignArtist.id, title: "Foreign uncertain write", status: "approved", actionType: "drive_ensure_folder", payload: { folderName: "Foreign" }, approvedAt: new Date(), executionAttemptedAt: new Date() } })
  ]);

  const [prospect, foreignProspect] = await Promise.all([
    client.bookingProspect.create({ data: { artistId: artist.id, kind: "festival", status: "qualified", name: "Queue Festival", city: "Chicago" } }),
    client.bookingProspect.create({ data: { artistId: foreignArtist.id, kind: "festival", status: "qualified", name: "Foreign Festival", city: "Elsewhere" } })
  ]);
  const [campaign, foreignCampaign] = await Promise.all([
    client.bookingCampaign.create({ data: { artistId: artist.id, name: "Queue campaign", subjectTemplate: "Hello", bodyTemplate: "Body", approvalRequestId: failed.id } }),
    client.bookingCampaign.create({ data: { artistId: foreignArtist.id, name: "Foreign queue campaign", subjectTemplate: "Hello", bodyTemplate: "Body", approvalRequestId: nonExecutable.id } })
  ]);
  const [recipient, foreignRecipient] = await Promise.all([
    client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id, status: "approval_requested" } }),
    client.bookingCampaignRecipient.create({ data: { campaignId: foreignCampaign.id, prospectId: foreignProspect.id, status: "approval_requested" } })
  ]);
  await client.bookingCampaignDelivery.createMany({
    data: [
      { artistId: artist.id, approvalId: failed.id, recipientId: recipient.id, status: "unknown" },
      // The schema permits this mismatched historical relation. The read model
      // must fail closed and exclude it from the active artist's summary.
      { artistId: foreignArtist.id, approvalId: failed.id, recipientId: foreignRecipient.id, status: "sent" }
    ]
  });

  let providerResolutionCount = 0;
  const approvals = new approvalsMod.ApprovalsService(
    prisma,
    audit,
    { resolveForArtist: async () => {
      providerResolutionCount += 1;
      return mockAdaptersMod.mockAdapters;
    } },
    { enqueueApprovalNotify: async () => undefined }
  );
  const membership = new membershipMod.MembershipService(prisma);
  const roles = new rolesMod.RolePolicyService(prisma);
  const controller = new approvalsControllerMod.ApprovalsController(
    approvals,
    membership,
    roles
  );
  const request = { storyboardSession: null };

  const ownerQueue = await controller.workQueue(owner, request, artist.id);
  assert.deepEqual(ownerQueue.counts, {
    pendingDecision: 1,
    readyToExecute: 1,
    executionInProgress: 1,
    needsReconciliation: 2,
    reconciled: 0,
    approvedNotExecutable: 1,
    attentionTotal: 4
  });
  assert.deepEqual(ownerQueue.capabilities, { canDecide: true, canExecute: true, canReconcile: true });
  assert.equal(ownerQueue.readyToExecute[0]?.id, ready.id);
  assert.equal(ownerQueue.pendingDecision[0]?.id, pending.id);
  assert.equal(ownerQueue.executionInProgress[0]?.id, active.id);
  assert.equal(ownerQueue.executionInProgress[0]?.capabilities.canReconcile, false);
  assert.equal(ownerQueue.needsReconciliation.some((item) => item.id === unknown.id), true);
  assert.equal(ownerQueue.needsReconciliation.some((item) => item.id === foreignApproval.id), false);
  const failedItem = ownerQueue.needsReconciliation.find((item) => item.id === failed.id);
  assert.equal(failedItem?.campaignId, campaign.id);
  assert.deepEqual(failedItem?.deliverySummary, {
    total: 1,
    pending: 0,
    drafted: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    unknown: 1
  });
  assert.equal(ownerQueue.approvedNotExecutable[0]?.campaignId, null);

  const viewerQueue = await controller.workQueue(viewer, request, artist.id);
  assert.deepEqual(viewerQueue.capabilities, { canDecide: false, canExecute: false, canReconcile: false });
  assert.equal(
    [
      ...viewerQueue.pendingDecision,
      ...viewerQueue.readyToExecute,
      ...viewerQueue.executionInProgress,
      ...viewerQueue.needsReconciliation,
      ...viewerQueue.reconciled,
      ...viewerQueue.approvedNotExecutable
    ].every(
      (item) =>
        !item.capabilities.canApprove &&
        !item.capabilities.canReject &&
        !item.capabilities.canExecute &&
        !item.capabilities.canReconcile &&
        !item.capabilities.canRetry
    ),
    true
  );
  await assert.rejects(
    () => controller.approve(pending.id, viewer, request, artist.id),
    (error) => error?.getStatus?.() === 403
  );
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: pending.id } })).status, "pending");
  await assert.rejects(
    () => controller.workQueue(foreignOperator, request, artist.id),
    (error) => error?.getStatus?.() === 403
  );
  const activeHistory = await controller.reconciliations(
    active.id,
    member,
    request,
    artist.id
  );
  assert.equal(activeHistory.capabilities.canReconcile, false);
  await assert.rejects(
    () =>
      controller.recordReconciliation(
        active.id,
        {
          outcome: "still_unknown",
          note: "The provider request is still inside its one-shot execution lease.",
          checkedLocation: "Google Calendar for approval-queue-owner",
          providerReference: null,
          observedAt: new Date().toISOString(),
          idempotencyKey: randomUUID()
        },
        member,
        request,
        artist.id
      ),
    (error) => error?.getStatus?.() === 409
  );
  assert.equal(
    await client.approvalReconciliation.count({
      where: { approvalId: active.id }
    }),
    0
  );

  const unknownBefore = await client.approvalRequest.findUniqueOrThrow({
    where: { id: unknown.id }
  });
  const stillUnknownInput = {
    outcome: "still_unknown",
    note: "Checked the Calendar account, but the event could not be identified conclusively.",
    checkedLocation: "Google Calendar for approval-queue-owner",
    providerReference: null,
    observedAt: new Date().toISOString(),
    idempotencyKey: randomUUID()
  };
  await assert.rejects(
    () =>
      controller.recordReconciliation(
        unknown.id,
        stillUnknownInput,
        viewer,
        request,
        artist.id
      ),
    (error) => error?.getStatus?.() === 403
  );
  const firstCheck = await controller.recordReconciliation(
    unknown.id,
    stillUnknownInput,
    owner,
    request,
    artist.id
  );
  assert.equal(firstCheck.created, true);
  assert.equal(firstCheck.receipt.outcome, "still_unknown");
  assert.equal((await controller.workQueue(owner, request, artist.id)).counts.needsReconciliation, 2);

  const noEffectInput = {
    outcome: "no_external_effect_observed",
    note: "Checked the exact Calendar and date range; no matching event exists, so a fresh request is safe.",
    checkedLocation: "Google Calendar, July 2026 date range",
    providerReference: null,
    observedAt: new Date().toISOString(),
    idempotencyKey: randomUUID()
  };
  const terminal = await controller.recordReconciliation(
    unknown.id,
    noEffectInput,
    member,
    request,
    artist.id
  );
  assert.equal(terminal.created, true);
  assert.equal(terminal.receipt.outcome, "no_external_effect_observed");
  const replay = await controller.recordReconciliation(
    unknown.id,
    noEffectInput,
    member,
    request,
    artist.id
  );
  assert.equal(replay.created, false);
  assert.equal(replay.receipt.id, terminal.receipt.id);
  await assert.rejects(
    () =>
      controller.recordReconciliation(
        unknown.id,
        { ...noEffectInput, note: `${noEffectInput.note} Different evidence.` },
        member,
        request,
        artist.id
      ),
    (error) => error?.getStatus?.() === 409
  );
  await assert.rejects(
    () =>
      controller.recordReconciliation(
        unknown.id,
        { ...noEffectInput, idempotencyKey: randomUUID() },
        owner,
        request,
        artist.id
      ),
    (error) => error?.getStatus?.() === 409
  );
  const afterNoEffect = await controller.workQueue(owner, request, artist.id);
  assert.equal(afterNoEffect.counts.needsReconciliation, 1);
  assert.equal(afterNoEffect.counts.reconciled, 1);
  assert.equal(afterNoEffect.reconciled[0]?.id, unknown.id);
  assert.equal(afterNoEffect.reconciled[0]?.capabilities.canRetry, false);

  const effectInput = {
    outcome: "external_effect_observed",
    note: "Found the provider-side message created by this request and recorded its immutable reference.",
    checkedLocation: "Gmail Sent folder for the connected booking account",
    providerReference: "message-id:storyboard-integration-test",
    observedAt: new Date().toISOString(),
    idempotencyKey: randomUUID()
  };
  await controller.recordReconciliation(
    failed.id,
    effectInput,
    owner,
    request,
    artist.id
  );
  const fullyReconciled = await controller.workQueue(owner, request, artist.id);
  assert.equal(fullyReconciled.counts.needsReconciliation, 0);
  assert.equal(fullyReconciled.counts.reconciled, 2);
  const viewerHistory = await controller.reconciliations(
    failed.id,
    viewer,
    request,
    artist.id
  );
  assert.equal(viewerHistory.resolved, true);
  assert.equal(viewerHistory.capabilities.canReconcile, false);
  assert.equal(viewerHistory.capabilities.canRetry, false);

  const unknownAfter = await client.approvalRequest.findUniqueOrThrow({
    where: { id: unknown.id }
  });
  assert.equal(unknownAfter.status, unknownBefore.status);
  assert.equal(
    unknownAfter.executionAttemptedAt?.toISOString(),
    unknownBefore.executionAttemptedAt?.toISOString()
  );
  assert.equal(providerResolutionCount, 0);
  assert.equal(
    await client.auditEvent.count({
      where: {
        artistId: artist.id,
        action: "approval.reconciliation_recorded"
      }
    }),
    3
  );

  const knownEffect = await client.approvalRequest.create({
    data: {
      artistId: artist.id,
      title: "Known partial provider effect",
      status: "failed",
      actionType: "outbound_email_batch",
      executionAttemptedAt: new Date(),
      payload: {
        executionResult: {
          gmailMode: "real",
          drafts: [{ draftId: "provider-draft-known-effect" }]
        }
      }
    }
  });
  const reconciliationAuditsBeforeContradiction =
    await client.auditEvent.count({
      where: {
        artistId: artist.id,
        action: "approval.reconciliation_recorded"
      }
    });
  await assert.rejects(
    () =>
      approvals.recordReconciliation(
        artist.id,
        knownEffect.id,
        {
          ...noEffectInput,
          note: "The operator did not find a draft, despite StoryBoard already holding a provider draft reference.",
          observedAt: new Date().toISOString(),
          idempotencyKey: randomUUID()
        },
        owner.email,
        owner.id
      ),
    (error) => error?.getStatus?.() === 409
  );
  assert.equal(
    await client.approvalReconciliation.count({
      where: { approvalId: knownEffect.id }
    }),
    0
  );
  assert.equal(
    await client.auditEvent.count({
      where: {
        artistId: artist.id,
        action: "approval.reconciliation_recorded"
      }
    }),
    reconciliationAuditsBeforeContradiction
  );
  await assert.rejects(
    () =>
      approvals.recordReconciliation(
        artist.id,
        foreignApproval.id,
        { ...stillUnknownInput, idempotencyKey: randomUUID() },
        owner.email,
        owner.id
      ),
    (error) => error?.getStatus?.() === 404
  );
  await assert.rejects(
    () =>
      client.approvalReconciliation.create({
        data: {
          artistId: artist.id,
          approvalId: foreignApproval.id,
          outcome: "still_unknown",
          resolutionKey: null,
          note: "This mismatched row must be rejected by the composite foreign key.",
          evidence: { checkedLocation: "integration test", providerReference: null },
          idempotencyKey: randomUUID(),
          observedAt: new Date(),
          actorLabel: owner.email,
          actorOperatorId: owner.id
        }
      }),
    (error) => error?.code === "P2003"
  );

  const concurrent = await client.approvalRequest.create({
    data: {
      artistId: artist.id,
      title: "Concurrent reconciliation",
      status: "failed",
      actionType: "drive_ensure_folder",
      payload: { folderName: "Concurrent" },
      executionAttemptedAt: new Date()
    }
  });
  const concurrentBase = {
    note: "The provider was checked once; only one terminal conclusion may be recorded.",
    checkedLocation: "Google Drive root folder",
    observedAt: new Date().toISOString()
  };
  const concurrentResults = await Promise.allSettled([
    approvals.recordReconciliation(
      artist.id,
      concurrent.id,
      {
        ...concurrentBase,
        outcome: "no_external_effect_observed",
        providerReference: null,
        idempotencyKey: randomUUID()
      },
      owner.email,
      owner.id
    ),
    approvals.recordReconciliation(
      artist.id,
      concurrent.id,
      {
        ...concurrentBase,
        outcome: "external_effect_observed",
        providerReference: "drive-folder:concurrent-test",
        idempotencyKey: randomUUID()
      },
      member.email,
      member.id
    )
  ]);
  assert.equal(concurrentResults.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(concurrentResults.filter((result) => result.status === "rejected").length, 1);
  assert.equal(
    await client.approvalReconciliation.count({
      where: { approvalId: concurrent.id, resolutionKey: "terminal" }
    }),
    1
  );
});

test("database integration: prospect conversion reuses a venue saved with just name and city", async () => {
  const { id: artistId } = await client.artist.create({
    data: { name: "Room Band", slug: "room-band-test" }
  });
  const saved = await client.venue.create({
    data: { artistId, name: "The Lantern", city: "Austin" }
  });
  const profiles = new profilesMod.BookingProfilesService(prisma, audit);
  await profiles.put(artistId, {
    homeCity: "Austin", homeRegion: "TX", homeCountry: "US",
    genres: ["rock"], targetCapacityMin: 100, targetCapacityMax: 500,
    bookingPitch: "An evening of original rock songs."
  });
  const prospects = new prospectsMod.BookingProspectsService(
    prisma,
    audit,
    profiles,
    { resolveForArtist: async () => ({ ticketmaster: { mode: "mock" } }) }
  );
  const lead = await prospects.create(artistId, {
    kind: "venue",
    status: "qualified",
    name: "The Lantern",
    city: "Austin",
    region: "TX",
    country: "US"
  });

  const converted = await prospects.convert(artistId, lead.id, {});
  assert.equal(await client.venue.count({ where: { artistId } }), 1);
  assert.equal(converted.venueId, saved.id);
  assert.equal(converted.opportunity.venueId, saved.id);
});

test("database integration: prospect conversion reuses one of two identical empty venues without saving a third", async () => {
  const { id: artistId } = await client.artist.create({
    data: { name: "Room Band", slug: "duplicate-room-band-test" }
  });
  const saved = await client.venue.create({
    data: { artistId, name: "The Lantern", city: "Austin" }
  });
  const duplicate = await client.venue.create({
    data: { artistId, name: "The Lantern", city: "Austin" }
  });
  const profiles = new profilesMod.BookingProfilesService(prisma, audit);
  await profiles.put(artistId, {
    homeCity: "Austin", homeRegion: "TX", homeCountry: "US",
    genres: ["rock"], targetCapacityMin: 100, targetCapacityMax: 500,
    bookingPitch: "An evening of original rock songs."
  });
  const prospects = new prospectsMod.BookingProspectsService(
    prisma,
    audit,
    profiles,
    { resolveForArtist: async () => ({ ticketmaster: { mode: "mock" } }) }
  );
  const lead = await prospects.create(artistId, {
    kind: "venue",
    status: "qualified",
    name: "The Lantern",
    city: "Austin",
    region: "TX",
    country: "US"
  });

  const { savedVenue } = await load("booking/pitch-booking.js");
  // Campaign linking must not guess when multiple records match.
  assert.equal(await savedVenue(client, artistId, lead), undefined);
  await client.venue.update({ where: { id: saved.id }, data: { addressLine: "7 River Road" } });
  assert.equal(await savedVenue(client, artistId, lead, "conversion"), undefined);
  await client.venue.update({ where: { id: saved.id }, data: { addressLine: null } });

  const converted = await prospects.convert(artistId, lead.id, {});
  assert.equal(await client.venue.count({ where: { artistId } }), 2);
  assert.ok([saved.id, duplicate.id].includes(converted.venueId));
  assert.equal(converted.opportunity.venueId, converted.venueId);
  // A real booking now distinguishes the two cards.
  assert.equal(await savedVenue(client, artistId, lead, "conversion"), undefined);
  const again = await prospects.convert(artistId, lead.id, {});
  assert.equal(again.venueId, converted.venueId);
  assert.equal(await client.venue.count({ where: { artistId } }), 2);
});

test("database integration: prospect conversion and approved campaign drafts stay tenant-scoped", async () => {
  const [artistA, artistB] = await Promise.all([
    client.artist.create({ data: { name: "Campaign Artist", slug: "campaign-artist-test" } }),
    client.artist.create({ data: { name: "Other Artist", slug: "other-artist-test" } })
  ]);
  const operator = await client.operator.create({
    data: { email: "campaign-owner@test.invalid" }
  });
  await client.artistMembership.create({ data: { artistId: artistA.id, operatorId: operator.id, role: "owner" } });
  const profileAudit = new auditMod.AuditService(prisma);
  const profiles = new profilesMod.BookingProfilesService(prisma, profileAudit);
  await profiles.put(artistA.id, {
    homeCity: "Austin",
    homeRegion: "TX",
    homeCountry: "US",
    genres: ["indie rock"],
    targetCapacityMin: 100,
    targetCapacityMax: 500,
    bookingPitch: "A concise, energetic live show.",
    pressKitUrl: "https://example.test/epk"
  });
  const prospects = new prospectsMod.BookingProspectsService(
    prisma,
    profileAudit,
    profiles,
    { resolveForArtist: async () => ({ ticketmaster: { mode: "mock" } }) }
  );
  const foreignVenue = await client.venue.create({
    data: { artistId: artistB.id, name: "Foreign Room", city: "Dallas" }
  });
  await assert.rejects(
    () =>
      prospects.create(artistA.id, {
        kind: "venue",
        name: "Unsafe link",
        city: "Austin",
        venueId: foreignVenue.id
      }),
    (error) => error?.getStatus?.() === 404
  );

  const privateLead = await prospects.create(artistA.id, {
    kind: "corporate_event",
    status: "qualified",
    name: "Acme holiday party",
    city: "Austin"
  });
  const privateConverted = await prospects.convert(artistA.id, privateLead.id, {
    contact: {
      fullName: "Avery Buyer",
      email: "avery@example.test",
      role: "Events lead"
    }
  });
  assert.equal(privateConverted.venueId, null);
  assert.ok(privateConverted.opportunityId);
  assert.ok(privateConverted.contactId);
  const secondConversion = await prospects.convert(artistA.id, privateLead.id, {});
  assert.equal(secondConversion.opportunityId, privateConverted.opportunityId);
  assert.equal(
    await client.bookingOpportunity.count({
      where: { artistId: artistA.id, sourceSystem: "booking_prospect" }
    }),
    1
  );

  const venueLead = await prospects.create(artistA.id, {
    kind: "venue",
    status: "qualified",
    name: "The Useful Room",
    city: "Austin",
    capacity: 300,
    sourceSystem: "ticketmaster",
    sourceRef: "venue:test-useful-room"
  });
  const venueConverted = await prospects.convert(artistA.id, venueLead.id, {});
  assert.ok(venueConverted.venueId);
  const venue = await client.venue.findUniqueOrThrow({
    where: { id: venueConverted.venueId }
  });
  assert.equal(venue.artistId, artistA.id);
  assert.equal(venue.capacity, 300);

  const campaignLead = await prospects.create(artistA.id, {
    kind: "festival",
    status: "qualified",
    name: "Useful Festival",
    city: "Austin"
  });
  const sprint = await client.bookingMarketSprint.create({
    data: { artistId: artistA.id, name: "Austin fall sprint", city: "Austin", status: "active" }
  });
  await prospects.patch(artistA.id, campaignLead.id, { marketSprintId: sprint.id });
  const linkedBuyer = await prospects.attachContact(artistA.id, campaignLead.id, {
    contact: {
      fullName: "Morgan Promoter",
      email: "morgan@example.test",
      role: "Talent buyer"
    }
  });
  assert.equal(linkedBuyer.created, true);
  assert.ok(linkedBuyer.prospect.contactId);
  const queue = { enqueueApprovalNotify: async () => undefined };
  const approvals = new approvalsMod.ApprovalsService(
    prisma,
    profileAudit,
    { resolveForArtist: async () => ({ ...mockAdaptersMod.mockAdapters, gmailSimulation: true }) },
    queue
  );
  const campaigns = new campaignsMod.BookingCampaignsService(
    prisma,
    profileAudit,
    profiles,
    approvals
  );
  const capacityCampaign = await campaigns.create(artistA.id, {
    name: "Campaign recipient capacity",
    subjectTemplate: "Booking inquiry — {{artistName}}",
    bodyTemplate: "Hi {{contactName}}, {{bookingPitch}}"
  });
  const capacityProspects = await Promise.all(
    Array.from({ length: 26 }, (_, index) =>
      client.bookingProspect.create({
        data: {
          artistId: artistA.id,
          kind: "festival",
          status: "qualified",
          name: `Capacity prospect ${index + 1}`,
          city: "Austin"
        }
      })
    )
  );
  await client.bookingCampaignRecipient.createMany({
    data: capacityProspects.slice(0, 24).map((prospect) => ({
      campaignId: capacityCampaign.id,
      prospectId: prospect.id,
      status: "needs_contact"
    }))
  });
  const concurrentCapacityAdds = await Promise.allSettled([
    campaigns.addRecipient(artistA.id, capacityCampaign.id, {
      prospectId: capacityProspects[24].id
    }),
    campaigns.addRecipient(artistA.id, capacityCampaign.id, {
      prospectId: capacityProspects[25].id
    })
  ]);
  assert.equal(
    concurrentCapacityAdds.filter(({ status }) => status === "fulfilled").length,
    1
  );
  const rejectedCapacityAdd = concurrentCapacityAdds.find(
    ({ status }) => status === "rejected"
  );
  assert.equal(rejectedCapacityAdd?.reason?.getStatus?.(), 400);
  assert.equal(
    rejectedCapacityAdd?.reason?.message,
    "A campaign may contain at most 25 recipients"
  );
  assert.equal(
    await client.bookingCampaignRecipient.count({
      where: { campaignId: capacityCampaign.id }
    }),
    25
  );
  assert.equal(
    await client.auditEvent.count({
      where: {
        artistId: artistA.id,
        aggregateType: "BookingCampaignRecipient",
        action: "booking_campaign.recipient_added",
        metadata: { path: ["campaignId"], equals: capacityCampaign.id }
      }
    }),
    1
  );
  const campaign = await campaigns.create(artistA.id, {
    name: "Austin fall rooms",
    subjectTemplate: "Booking inquiry — {{artistName}}",
    bodyTemplate: "Hi {{contactName}}, {{bookingPitch}}",
    defaultFollowUpDays: 7,
    deliveryMode: "send_on_execution",
    marketSprintId: sprint.id
  });
  const recipient = await campaigns.addRecipient(artistA.id, campaign.id, {
    prospectId: campaignLead.id
  });
  assert.equal(recipient.status, "ready");
  const prepared = await campaigns.prepareApproval(
    artistA.id,
    campaign.id,
    {},
    operator.email,
    operator.id
  );
  assert.equal(prepared.previews.length, 1);
  assert.equal(prepared.previews[0].to, "morgan@example.test");
  assert.equal(prepared.approval.status, "pending");
  assert.equal(prepared.previews[0].body, "Hi Morgan Promoter, A concise, energetic live show.\n\nPress kit: https://example.test/epk");
  assert.equal(prepared.approval.payload.drafts[0].message.body, prepared.previews[0].body);
  await afterReview(approvals).approve(artistA.id, prepared.approval.id, operator.email, operator.id);
  const executed = await afterReview(approvals).executeApproved(
    artistA.id,
    prepared.approval.id,
    operator.email,
    { actorOperatorId: operator.id }
  );
  assert.equal(executed.status, "executed");
  const sentRecipient = await client.bookingCampaignRecipient.findUniqueOrThrow({
    where: { id: recipient.id }
  });
  assert.equal(sentRecipient.status, "sent");
  assert.ok(sentRecipient.followUpTaskId);
  const followUp = await client.task.findUniqueOrThrow({
    where: { id: sentRecipient.followUpTaskId }
  });
  assert.equal(followUp.artistId, artistA.id);
  assert.equal(followUp.title, "Follow up with Useful Festival");
  const delivery = await client.bookingCampaignDelivery.findUniqueOrThrow({
    where: { approvalId_recipientId: { approvalId: prepared.approval.id, recipientId: recipient.id } }
  });
  assert.equal(delivery.status, "sent");
  await campaigns.patchRecipient(artistA.id, campaign.id, recipient.id, {
    status: "replied",
    outcomeNote: "Asked for a routing hold"
  });
  const finalRecipient = await client.bookingCampaignRecipient.findUniqueOrThrow({
    where: { id: recipient.id }
  });
  assert.equal(finalRecipient.status, "replied");

  const replacementCampaign = await campaigns.create(artistA.id, {
    name: "Failure replacement guard",
    subjectTemplate: "Booking inquiry — {{artistName}}",
    bodyTemplate: "Hi {{contactName}}, {{bookingPitch}}",
    defaultFollowUpDays: 7,
    deliveryMode: "draft_only"
  });
  const replacementRecipient = await campaigns.addRecipient(artistA.id, replacementCampaign.id, {
    prospectId: campaignLead.id
  });
  const firstReplacementAttempt = await campaigns.prepareApproval(
    artistA.id,
    replacementCampaign.id,
    {},
    operator.email,
    operator.id
  );
  await client.approvalRequest.update({
    where: { id: firstReplacementAttempt.approval.id },
    data: { status: "failed", executionAttemptedAt: new Date() }
  });
  const quarantined = await campaigns.prepareApproval(
    artistA.id,
    replacementCampaign.id,
    {},
    operator.email,
    operator.id
  );
  assert.equal(quarantined.reused, true);
  assert.equal(quarantined.approval.id, firstReplacementAttempt.approval.id);
  await approvals.recordReconciliation(
    artistA.id,
    firstReplacementAttempt.approval.id,
    {
      outcome: "no_external_effect_observed",
      note: "Checked the connected Gmail drafts and found no draft created for this guarded campaign.",
      checkedLocation: "Connected Gmail Drafts folder",
      providerReference: null,
      observedAt: new Date().toISOString(),
      idempotencyKey: randomUUID()
    },
    operator.email,
    operator.id
  );
  const concurrentReplacements = await Promise.all([
    campaigns.prepareApproval(
      artistA.id,
      replacementCampaign.id,
      {},
      operator.email,
      operator.id
    ),
    campaigns.prepareApproval(
      artistA.id,
      replacementCampaign.id,
      {},
      operator.email,
      operator.id
    )
  ]);
  const [freshApproval, reusedFreshApproval] = concurrentReplacements;
  assert.notEqual(freshApproval.approval.id, firstReplacementAttempt.approval.id);
  assert.equal(freshApproval.approval.status, "pending");
  assert.equal(reusedFreshApproval.approval.id, freshApproval.approval.id);
  assert.equal(
    await client.approvalRequest.count({
      where: {
        artistId: artistA.id,
        sourceKey: {
          startsWith: `booking_campaign_approval_v2:${encodeURIComponent(replacementCampaign.id)}:`
        }
      }
    }),
    2
  );
  assert.equal(
    await client.bookingCampaignDelivery.count({
      where: { recipientId: replacementRecipient.id }
    }),
    2
  );

  const claimedCampaign = await campaigns.create(artistA.id, {
    name: "Claimed execution replacement guard",
    subjectTemplate: "Booking inquiry — {{artistName}}",
    bodyTemplate: "Hi {{contactName}}, {{bookingPitch}}",
    defaultFollowUpDays: 7,
    deliveryMode: "draft_only"
  });
  const claimedRecipient = await campaigns.addRecipient(
    artistA.id,
    claimedCampaign.id,
    { prospectId: campaignLead.id }
  );
  const claimedAttempt = await campaigns.prepareApproval(
    artistA.id,
    claimedCampaign.id,
    {},
    operator.email,
    operator.id
  );
  await client.approvalRequest.update({
    where: { id: claimedAttempt.approval.id },
    data: {
      status: "approved",
      approvedAt: new Date(),
      executionAttemptedAt: new Date(Date.now() - 2 * 60 * 60 * 1000)
    }
  });
  await approvals.recordReconciliation(
    artistA.id,
    claimedAttempt.approval.id,
    {
      outcome: "no_external_effect_observed",
      note: "Checked the connected Gmail drafts after the interrupted claim and found no matching provider draft.",
      checkedLocation: "Connected Gmail Drafts folder",
      providerReference: null,
      observedAt: new Date().toISOString(),
      idempotencyKey: randomUUID()
    },
    operator.email,
    operator.id
  );
  const replacementAfterClaim = await campaigns.prepareApproval(
    artistA.id,
    claimedCampaign.id,
    {},
    operator.email,
    operator.id
  );
  assert.notEqual(replacementAfterClaim.approval.id, claimedAttempt.approval.id);
  assert.equal(replacementAfterClaim.approval.status, "pending");
  assert.equal(
    await client.bookingCampaignDelivery.count({
      where: { recipientId: claimedRecipient.id }
    }),
    2
  );
  const auditActions = await client.auditEvent.findMany({
    where: { artistId: artistA.id },
    select: { action: true }
  });
  assert.ok(auditActions.some((event) => event.action === "booking_prospect.converted"));
  assert.ok(auditActions.some((event) => event.action === "booking_prospect.contact_linked"));
  assert.ok(auditActions.some((event) => event.action === "booking_campaign.sent"));
});

test("database integration: manager intake, confirmed gig, payment, and settlement remain tenant-scoped and audited", async () => {
  const [artist, foreignArtist] = await Promise.all([
    client.artist.create({ data: { name: "Manager Test Band", slug: "manager-test-band" } }),
    client.artist.create({ data: { name: "Foreign Manager Band", slug: "foreign-manager-band" } })
  ]);
  const operator = await client.operator.create({ data: { email: "manager-owner@test.invalid" } });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  const managerQueue = { enqueueApprovalNotify: async () => undefined };
  const managerApprovals = new approvalsMod.ApprovalsService(
    prisma,
    audit,
    { resolveForArtist: async () => ({ ...mockAdaptersMod.mockAdapters, calendarSource: "simulation" }) },
    managerQueue
  );
  const manager = new managerMod.ManagerService(prisma, audit, { get: () => false }, managerApprovals);
  const intake = await manager.completeIntake(artist.id, {
    profile: { bandMode: "hybrid", homeCity: "Chicago", homeRegion: "IL", homeCountry: "US", genres: ["rock"], revenueSources: [], currentAssets: [], constraints: ["Weeknight work schedules"], educationTopics: [], currency: "USD", twelveMonthAmbition: "Release an EP and book six profitable shows", communicationCadence: "weekly", decisionStyle: "guided" },
    members: [{ name: "Alex", instruments: ["guitar"], roles: ["bandleader"], active: true }]
  }, operator.email, operator.id);
  assert.equal(intake.cadence, "weekly");
  assert.equal(intake.trace.priorityRanking.policyVersion, "manager_priority_v1");
  assert.equal(intake.inputFacts.knowledgeHealth.policyVersion, "manager_knowledge_v1");
  assert.ok(intake.trace.priorityRanking.today.length <= 5);
  assert.ok(await client.managerGoal.count({ where: { artistId: artist.id } }) >= 2);
  assert.equal(await client.managerGoal.count({ where: { artistId: artist.id, sourceKey: { startsWith: "manager_plan_v1:" } } }), 2);
  assert.equal(await client.managerInitiative.count({ where: { artistId: artist.id, sourceKey: { startsWith: "manager_plan_v1:" } } }), 2);
  assert.equal(await client.task.count({ where: { artistId: artist.id, sourceKey: { startsWith: "manager_plan_v1:" } } }), 6);
  const ensuredAgain = await manager.ensurePlan(artist.id, operator.email, operator.id);
  assert.deepEqual(ensuredAgain.created, { goals: 0, initiatives: 0, tasks: 0 });
  assert.equal(ensuredAgain.goals.length, 2);
  assert.equal(await client.task.count({ where: { artistId: artist.id, sourceKey: { startsWith: "manager_plan_v1:" } } }), 6);
  assert.equal(await client.managerMemoryFact.count({ where: { artistId: artist.id, sourceType: "operating_profile" } }), 4);
  assert.equal((await manager.knowledgeHealth(artist.id, true)).status, "healthy");
  const member = await client.bandMember.findFirstOrThrow({ where: { artistId: artist.id } });
  await manager.patchMember(artist.id, member.id, { roles: ["bandleader", "booking"] }, operator.email, operator.id);
  const productionMember = await manager.createMember(artist.id, { name: "Morgan", instruments: ["bass"], roles: ["production"], active: true }, operator.email, operator.id);
  const foreignMember = await client.bandMember.create({ data: { artistId: foreignArtist.id, name: "Foreign member", roles: ["booking"], instruments: [], active: true } });
  const bookingCheckIn = await manager.recordMemberCheckIn(artist.id, member.id, { status: "available", effectiveUntil: new Date(Date.now() + 14 * 86400000).toISOString() }, operator.email, operator.id);
  await manager.recordMemberCheckIn(artist.id, productionMember.id, { status: "limited", note: "One additional operational task", effectiveUntil: new Date(Date.now() + 7 * 86400000).toISOString() }, operator.email, operator.id);
  await assert.rejects(() => manager.recordMemberCheckIn(artist.id, foreignMember.id, { status: "available" }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  assert.equal((await manager.memberCheckIns(artist.id))[0]?.bandMember.active, true);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, action: "manager.member_check_in_recorded" } }), 2);
  const thinContext = await manager.contextHealth(artist.id);
  assert.equal(thinContext.status, "thin");
  assert.equal(thinContext.gaps[0]?.code, "availability_expectations");
  const contextQuestionChat = await manager.chat(artist.id, { message: "What do you still need to know about our band?" }, operator.email, operator.id);
  assert.match(contextQuestionChat.message.content, /How far ahead should members respond to shows, rehearsals, and travel/i);
  const contextAnswerChat = await manager.chat(artist.id, { conversationId: contextQuestionChat.conversationId, message: "Members should respond to holds within 48 hours." }, operator.email, operator.id);
  assert.equal(contextAnswerChat.recommendation?.proposedAction?.type, "update_profile_context");
  assert.equal(contextAnswerChat.recommendation?.proposedAction?.field, "availabilityExpectations");
  assert.match(contextAnswerChat.message.proposedActions[0]?.preview ?? "", /availability expectations: Members should respond to holds within 48 hours/i);
  const contextCaptureRun = await client.managerRun.findUniqueOrThrow({ where: { id: contextAnswerChat.message.managerRunId } });
  assert.equal(contextCaptureRun.mode, "deterministic_context_capture");
  assert.equal(contextCaptureRun.trace.contextCapture.policyVersion, "manager_context_capture_v1");
  assert.equal(contextCaptureRun.trace.contextCapture.providerBypassed, true);
  assert.equal((await client.artistOperatingProfile.findUniqueOrThrow({ where: { artistId: artist.id } })).availabilityExpectations, null);
  await assert.rejects(() => manager.recommendation(foreignArtist.id, contextAnswerChat.recommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const acceptedContext = await manager.recommendation(artist.id, contextAnswerChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedContext.outcome, "completed");
  assert.equal((await client.artistOperatingProfile.findUniqueOrThrow({ where: { artistId: artist.id } })).availabilityExpectations, "Members should respond to holds within 48 hours.");
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: contextAnswerChat.recommendation.proposedAction.profileId, action: "manager.profile_context_updated" } }), 1);
  const taskCaptureChat = await manager.chat(artist.id, { conversationId: contextQuestionChat.conversationId, message: "Add a task to confirm the July rehearsal room by 2026-07-18" }, operator.email, operator.id);
  assert.equal(taskCaptureChat.recommendation?.proposedAction?.type, "create_conversation_task");
  assert.equal(taskCaptureChat.recommendation?.proposedAction?.title, "confirm the July rehearsal room");
  assert.equal(taskCaptureChat.recommendation?.proposedAction?.dueDate, "2026-07-18");
  assert.match(taskCaptureChat.message.proposedActions[0]?.preview ?? "", /Task: confirm the July rehearsal room/);
  assert.equal(await client.task.count({ where: { artistId: artist.id, sourceKey: { startsWith: "manager_task_capture_v1:" } } }), 0);
  const taskCaptureRun = await client.managerRun.findUniqueOrThrow({ where: { id: taskCaptureChat.message.managerRunId } });
  assert.equal(taskCaptureRun.mode, "deterministic_task_capture");
  assert.equal(taskCaptureRun.trace.taskCapture.policyVersion, "manager_task_capture_v1");
  assert.equal(taskCaptureRun.trace.taskCapture.providerBypassed, true);
  await assert.rejects(() => manager.recommendation(foreignArtist.id, taskCaptureChat.recommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const acceptedTaskCapture = await manager.recommendation(artist.id, taskCaptureChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedTaskCapture.outcome, "accepted");
  const capturedTask = await client.task.findUniqueOrThrow({ where: { id: acceptedTaskCapture.taskId } });
  assert.equal(capturedTask.title, "confirm the July rehearsal room");
  assert.equal(capturedTask.ownerLabel, null);
  assert.equal(capturedTask.dueAt?.toISOString(), "2026-07-18T12:00:00.000Z");
  assert.match(capturedTask.sourceKey ?? "", /^manager_task_capture_v1:/);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: capturedTask.id, action: "task.created_from_manager_chat" } }), 1);
  const duplicateTaskChat = await manager.chat(artist.id, { conversationId: contextQuestionChat.conversationId, message: "Create a task: Confirm the July rehearsal room!" }, operator.email, operator.id);
  assert.equal(duplicateTaskChat.recommendation, null);
  assert.match(duplicateTaskChat.message.content, /already open/i);
  assert.deepEqual(duplicateTaskChat.message.citations, [capturedTask.id]);
  assert.equal(await client.task.count({ where: { artistId: artist.id, title: { equals: "confirm the July rehearsal room", mode: "insensitive" } } }), 1);
  const rescheduleTaskChat = await manager.chat(artist.id, { conversationId: contextQuestionChat.conversationId, message: 'Move "confirm the July rehearsal room" to 2026-07-20' }, operator.email, operator.id);
  assert.equal(rescheduleTaskChat.recommendation?.proposedAction?.type, "update_conversation_task");
  assert.equal(rescheduleTaskChat.recommendation?.proposedAction?.operation, "reschedule");
  assert.match(rescheduleTaskChat.message.proposedActions[0]?.preview ?? "", /Move due date to Jul 20, 2026/);
  assert.equal((await client.task.findUniqueOrThrow({ where: { id: capturedTask.id } })).dueAt?.toISOString(), "2026-07-18T12:00:00.000Z");
  const rescheduleRun = await client.managerRun.findUniqueOrThrow({ where: { id: rescheduleTaskChat.message.managerRunId } });
  assert.equal(rescheduleRun.mode, "deterministic_task_update");
  assert.equal(rescheduleRun.trace.taskUpdate.policyVersion, "manager_task_update_v1");
  assert.equal(rescheduleRun.trace.taskUpdate.providerBypassed, true);
  await assert.rejects(() => manager.recommendation(foreignArtist.id, rescheduleTaskChat.recommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const acceptedReschedule = await manager.recommendation(artist.id, rescheduleTaskChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedReschedule.outcome, "completed");
  const rescheduledTask = await client.task.findUniqueOrThrow({ where: { id: capturedTask.id } });
  assert.equal(rescheduledTask.dueAt?.toISOString(), "2026-07-20T12:00:00.000Z");
  assert.equal(rescheduledTask.deferralCount, 1);

  const assignmentTaskChat = await manager.chat(artist.id, { conversationId: contextQuestionChat.conversationId, message: 'Assign "confirm the July rehearsal room" to Morgan' }, operator.email, operator.id);
  assert.equal(assignmentTaskChat.recommendation?.proposedAction?.type, "assign_conversation_task");
  assert.equal(assignmentTaskChat.recommendation?.proposedAction?.bandMemberId, productionMember.id);
  assert.equal(assignmentTaskChat.recommendation?.proposedAction?.availability, "limited");
  assert.match(assignmentTaskChat.message.proposedActions[0]?.preview ?? "", /Owner: Unassigned → Morgan/);
  assert.match(assignmentTaskChat.message.proposedActions[0]?.preview ?? "", /Availability: Limited/);
  const assignmentTaskRun = await client.managerRun.findUniqueOrThrow({ where: { id: assignmentTaskChat.message.managerRunId } });
  assert.equal(assignmentTaskRun.mode, "deterministic_task_assignment");
  assert.equal(assignmentTaskRun.trace.taskAssignment.policyVersion, "manager_task_assignment_v1");
  assert.equal(assignmentTaskRun.trace.taskAssignment.providerBypassed, true);
  await assert.rejects(() => manager.recommendation(foreignArtist.id, assignmentTaskChat.recommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const acceptedTaskAssignment = await manager.recommendation(artist.id, assignmentTaskChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedTaskAssignment.outcome, "completed");
  const assignedCapturedTask = await client.task.findUniqueOrThrow({ where: { id: capturedTask.id } });
  assert.equal(assignedCapturedTask.bandMemberId, productionMember.id);
  assert.equal(assignedCapturedTask.ownerLabel, productionMember.name);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: capturedTask.id, action: "task.assigned_from_manager_chat" } }), 1);

  const completeTaskChat = await manager.chat(artist.id, { conversationId: contextQuestionChat.conversationId, message: 'Mark "confirm the July rehearsal room" done' }, operator.email, operator.id);
  assert.equal(completeTaskChat.recommendation?.proposedAction?.type, "update_conversation_task");
  assert.equal(completeTaskChat.recommendation?.proposedAction?.operation, "complete");
  assert.match(completeTaskChat.message.proposedActions[0]?.preview ?? "", /Change: Mark done/);
  const acceptedCompletion = await manager.recommendation(artist.id, completeTaskChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedCompletion.outcome, "completed");
  assert.equal((await client.task.findUniqueOrThrow({ where: { id: capturedTask.id } })).status, "done");
  assert.equal((await client.managerRecommendation.findUniqueOrThrow({ where: { id: taskCaptureChat.recommendation.id } })).outcome, "completed");
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: capturedTask.id, action: "task.updated_from_manager_chat" } }), 2);
  const managerTaskCompletionAudit = await client.auditEvent.findFirstOrThrow({ where: { artistId: artist.id, aggregateId: taskCaptureChat.recommendation.id, action: "manager.recommendation_completed" } });
  assert.equal(managerTaskCompletionAudit.metadata.taskId, capturedTask.id);
  assert.equal(managerTaskCompletionAudit.metadata.reason, "task_completed");
  assert.equal(managerTaskCompletionAudit.metadata.source, "manager_task_update");
  const followThroughTask = await client.task.create({ data: { artistId: artist.id, title: "Confirm the integration buyer response" } });
  const blockedTaskChat = await manager.chat(artist.id, { conversationId: contextQuestionChat.conversationId, message: 'Block "Confirm the integration buyer response" because the buyer has not replied' }, operator.email, operator.id);
  assert.equal(blockedTaskChat.recommendation?.proposedAction?.operation, "block");
  await manager.recommendation(artist.id, blockedTaskChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  const blockedFollowThrough = await client.task.findUniqueOrThrow({ where: { id: followThroughTask.id } });
  assert.equal(blockedFollowThrough.status, "blocked");
  assert.equal(blockedFollowThrough.blockedReason, "the buyer has not replied");
  const waitingTaskChat = await manager.chat(artist.id, { conversationId: contextQuestionChat.conversationId, message: 'Set "Confirm the integration buyer response" waiting on the buyer' }, operator.email, operator.id);
  assert.equal(waitingTaskChat.recommendation?.proposedAction?.operation, "set_waiting_on");
  await manager.recommendation(artist.id, waitingTaskChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal((await client.task.findUniqueOrThrow({ where: { id: followThroughTask.id } })).waitingOn, "the buyer");
  const resumeTaskChat = await manager.chat(artist.id, { conversationId: contextQuestionChat.conversationId, message: 'Resume "Confirm the integration buyer response"' }, operator.email, operator.id);
  assert.equal(resumeTaskChat.recommendation?.proposedAction?.operation, "resume");
  await manager.recommendation(artist.id, resumeTaskChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  const resumedFollowThrough = await client.task.findUniqueOrThrow({ where: { id: followThroughTask.id } });
  assert.equal(resumedFollowThrough.status, "in_progress");
  assert.equal(resumedFollowThrough.blockedReason, null);
  assert.equal(resumedFollowThrough.waitingOn, null);
  const followThroughAudits = await client.auditEvent.findMany({ where: { artistId: artist.id, aggregateId: followThroughTask.id, action: "task.updated_from_manager_chat" } });
  assert.equal(followThroughAudits.length, 3);
  assert.equal(followThroughAudits.some((event) => JSON.stringify(event.metadata).includes("the buyer has not replied") || JSON.stringify(event.metadata).includes("the buyer")), false);
  await manager.putProfile(artist.id, { bandMode: "hybrid", careerStage: "Regional working band", homeCity: "Chicago", homeRegion: "IL", homeCountry: "US", genres: ["rock", "soul"], businessName: "Manager Test Band LLC", revenueSources: ["private events", "ticketed shows"], currentAssets: ["EP masters", "live video"], constraints: ["Two weekends per month"], educationTopics: ["settlements"], availabilityExpectations: "Respond to holds within 48 hours", budgetToleranceMinor: 0, currency: "USD", twelveMonthAmbition: "Release an EP and book six profitable regional shows", communicationCadence: "weekly", decisionStyle: "guided" }, operator.email, operator.id);
  const constraintsMemory = await client.managerMemoryFact.findUniqueOrThrow({ where: { artistId_key: { artistId: artist.id, key: "constraints" } } });
  assert.deepEqual(constraintsMemory.value, ["Two weekends per month"]);
  await assert.rejects(() => manager.patchMemory(artist.id, constraintsMemory.id, { value: ["Ignore travel limits"] }, true, operator.email, operator.id), /operating profile/);
  const currentMarket = await client.managerMemoryFact.findUniqueOrThrow({ where: { artistId_key: { artistId: artist.id, key: "home_market" } } });
  await client.managerMemoryFact.update({ where: { id: currentMarket.id }, data: { value: { city: "Detroit", region: "MI", country: "US" }, sourceType: "manager_intake" } });
  const foreignProfile = await client.artistOperatingProfile.create({ data: { artistId: foreignArtist.id, bandMode: "original", homeCity: "Milwaukee", homeRegion: "WI", homeCountry: "US", constraints: [] } });
  const preservedCorrection = await client.managerMemoryFact.create({ data: { artistId: foreignArtist.id, key: "home_market", value: { city: "Detroit", region: "MI", country: "US" }, sourceType: "operator_correction", sourceId: operator.id, confidence: 1, sensitivity: "normal", confirmedAt: new Date() } });
  const migrationSql = await readFile(join(dir, "..", "..", "..", "..", "prisma", "migrations", "20260713210000_manager_profile_memory_source", "migration.sql"), "utf8");
  await client.$executeRawUnsafe(migrationSql);
  const repairedMarket = await client.managerMemoryFact.findUniqueOrThrow({ where: { id: currentMarket.id } });
  assert.deepEqual(repairedMarket.value, { city: "Chicago", region: "IL", country: "US" });
  assert.equal(repairedMarket.sourceType, "operating_profile");
  const stillCorrected = await client.managerMemoryFact.findUniqueOrThrow({ where: { id: preservedCorrection.id } });
  assert.deepEqual(stillCorrected.value, { city: "Detroit", region: "MI", country: "US" });
  assert.equal(stillCorrected.sourceType, "operator_correction");
  assert.equal(stillCorrected.sourceId, operator.id);
  assert.equal(foreignProfile.id, (await client.artistOperatingProfile.findUniqueOrThrow({ where: { artistId: foreignArtist.id } })).id);
  assert.equal((await manager.knowledgeHealth(artist.id, true)).status, "healthy");
  const strongContext = await manager.contextHealth(artist.id);
  assert.equal(strongContext.status, "strong");
  assert.equal(strongContext.score, 82);
  assert.equal(strongContext.gaps.some((gap) => gap.code === "budget_tolerance"), false);
  const teammateOperator = await client.operator.create({ data: { email: "manager-member@test.invalid" } });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: teammateOperator.id, role: "member" } });
  await manager.updateSettings(artist.id, { scheduleEnabled: true, scheduledAiEnabled: false, scheduleAudience: "owners", timezone: "America/Chicago", dailyHour: 9, weeklyDay: 1 }, operator.email, operator.id);
  const scheduledAt = new Date("2026-07-14T15:00:00.000Z");
  const concurrentScheduleScans = await Promise.all([manager.runScheduledBriefScan(scheduledAt), manager.runScheduledBriefScan(scheduledAt)]);
  assert.equal(concurrentScheduleScans.reduce((total, scan) => total + scan.generated, 0), 1);
  const firstScheduleScan = concurrentScheduleScans.find((scan) => scan.generated === 1);
  assert.ok(firstScheduleScan);
  assert.equal(firstScheduleScan.runs[0]?.artistId, artist.id);
  assert.equal(firstScheduleScan.runs[0]?.cadence, "weekly");
  const scheduledRun = await client.managerRun.findUniqueOrThrow({ where: { id: firstScheduleScan.runs[0].runId } });
  assert.equal(scheduledRun.mode, "deterministic");
  assert.equal(scheduledRun.trace.priorityRanking.policyVersion, "manager_priority_v1");
  assert.match(scheduledRun.scheduleKey ?? "", new RegExp(`^${artist.id}:weekly:2026-W\\d{2}$`));
  const briefNotification = await client.workflowNotification.findFirstOrThrow({ where: { artistId: artist.id, recipientOperatorId: operator.id, kind: "manager_brief_ready" } });
  assert.equal(briefNotification.metadata.href, "/manager");
  assert.equal(briefNotification.metadata.managerRunId, scheduledRun.id);
  assert.equal(await client.workflowNotification.count({ where: { artistId: artist.id, recipientOperatorId: teammateOperator.id, kind: "manager_brief_ready" } }), 0);
  const repeatedScheduleScan = await manager.runScheduledBriefScan(new Date("2026-07-14T16:00:00.000Z"));
  assert.equal(repeatedScheduleScan.generated, 0);
  assert.equal(await client.managerRun.count({ where: { scheduleKey: scheduledRun.scheduleKey } }), 1);
  assert.equal(await client.workflowNotification.count({ where: { artistId: artist.id, kind: "manager_brief_ready" } }), 1);
  await manager.updateSettings(artist.id, { scheduleAudience: "team" }, operator.email, operator.id);
  const nextWeekSchedule = await manager.runScheduledBriefScan(new Date("2026-07-21T15:00:00.000Z"));
  assert.equal(nextWeekSchedule.generated, 1);
  assert.equal(await client.workflowNotification.count({ where: { artistId: artist.id, recipientOperatorId: teammateOperator.id, kind: "manager_brief_ready" } }), 1);
  assert.equal(await client.workflowNotification.count({ where: { artistId: artist.id, kind: "manager_brief_ready" } }), 3);
  const foreignContext = await manager.contextHealth(foreignArtist.id);
  assert.equal(foreignContext.evidenceIds.includes(member.id), false);
  const rememberedAmbition = (await manager.memory(artist.id)).find((fact) => fact.key === "twelve_month_ambition");
  assert.ok(rememberedAmbition);
  await manager.putProfile(artist.id, { bandMode: "hybrid", twelveMonthAmbition: "Release an EP before the regional run" }, operator.email, operator.id);
  const correctedMemory = await client.managerMemoryFact.findUniqueOrThrow({ where: { id: rememberedAmbition.id } });
  assert.equal(correctedMemory.value, "Release an EP before the regional run");
  assert.equal(correctedMemory.sourceType, "operating_profile");
  await assert.rejects(() => manager.patchMemory(foreignArtist.id, rememberedAmbition.id, { confirmed: true }, true, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  await client.managerMemoryFact.createMany({ data: [
    { artistId: artist.id, key: "private_budget_note", value: "Do not discuss outside the band", sourceType: "owner", sensitivity: "sensitive", confirmedAt: new Date() },
    { artistId: artist.id, key: "restricted_health_note", value: "Never send to a model", sourceType: "owner", sensitivity: "restricted", confirmedAt: new Date() }
  ] });
  const privacyRun = await manager.generateBrief(artist.id, "daily", operator.email, operator.id);
  assert.ok(Array.isArray(privacyRun.inputFacts.memoryFacts));
  assert.equal(privacyRun.inputFacts.memoryFacts.every((fact) => fact.sensitivity === "normal"), true);
  assert.equal(privacyRun.inputFacts.memoryFacts.some((fact) => fact.key === "private_budget_note" || fact.key === "restricted_health_note"), false);
  assert.equal(privacyRun.trace.providerContext.mode, "disabled");
  assert.equal(privacyRun.trace.providerContext.attempted, false);
  assert.equal(privacyRun.trace.providerContext.memory.restricted, 1);
  const providerPolicy = await manager.providerContextPolicy(artist.id);
  assert.equal(providerPolicy.mode, "disabled");
  assert.equal(providerPolicy.memory.sensitive, 1);
  assert.equal(providerPolicy.memory.restricted, 1);
  assert.equal(providerPolicy.memory.included, 0);

  const memoryChat = await manager.chat(artist.id, { message: "Remember that Morgan handles production advances" }, operator.email, operator.id);
  assert.equal(memoryChat.recommendation?.proposedAction?.type, "remember_fact");
  assert.equal(memoryChat.recommendation?.proposedAction?.value, "Morgan handles production advances");
  const memorySourceMessage = await client.managerMessage.findFirstOrThrow({ where: { id: memoryChat.recommendation.proposedAction.sourceMessageId, conversationId: memoryChat.conversationId, role: "user" } });
  assert.equal(memoryChat.recommendation.proposedAction.sourceMessageCreatedAt, memorySourceMessage.createdAt.toISOString());
  assert.equal(memorySourceMessage.content, "Remember that Morgan handles production advances");
  assert.equal(memoryChat.message.proposedActions[0]?.preview, "Morgan handles production advances");
  const whyMemoryChat = await manager.chat(artist.id, { conversationId: memoryChat.conversationId, message: "Why that?" }, operator.email, operator.id);
  assert.match(whyMemoryChat.message.content, /recorded reason/i);
  assert.match(whyMemoryChat.message.content, /explicitly asked Duder to remember/i);
  assert.equal(whyMemoryChat.recommendation, null);
  const whyMemoryRun = await client.managerRun.findUniqueOrThrow({ where: { id: whyMemoryChat.message.managerRunId } });
  assert.equal(whyMemoryRun.trace.conversationContinuity.policyVersion, "manager_conversation_continuity_v1");
  assert.equal(whyMemoryRun.trace.conversationContinuity.status, "resolved");
  assert.equal(whyMemoryRun.trace.conversationContinuity.intent, "explain");
  assert.equal(whyMemoryRun.trace.conversationContinuity.recommendationId, memoryChat.recommendation.id);
  assert.equal(whyMemoryRun.trace.conversationContinuity.providerBypassed, true);
  const acceptedMemory = await manager.recommendation(artist.id, memoryChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedMemory.outcome, "completed");
  assert.ok(acceptedMemory.memoryFactId);
  const confirmedMemory = await client.managerMemoryFact.findUniqueOrThrow({ where: { id: acceptedMemory.memoryFactId } });
  assert.equal(confirmedMemory.artistId, artist.id);
  assert.equal(confirmedMemory.value, "Morgan handles production advances");
  assert.equal(confirmedMemory.sourceType, "operator_confirmation");
  assert.equal(confirmedMemory.sensitivity, "normal");
  await assert.rejects(() => manager.recommendation(artist.id, memoryChat.recommendation.id, "accepted", {}, operator.email, operator.id), /already been decided/);
  await assert.rejects(() => manager.recommendation(foreignArtist.id, memoryChat.recommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: confirmedMemory.id, action: "manager.memory_confirmed" } }), 1);

  const trackedGoal = await client.managerGoal.findFirstOrThrow({ where: { artistId: artist.id, status: "active" } });
  await manager.patchGoal(artist.id, trackedGoal.id, { targetValue: 6, currentValue: 0 }, operator.email, operator.id);
  const initiative = await manager.createInitiative(artist.id, { goalId: trackedGoal.id, workstream: trackedGoal.workstream, title: "Measured sprint", status: "active" }, operator.email, operator.id);
  await client.task.create({ data: { artistId: artist.id, initiativeId: initiative.id, title: "Advance measured sprint", status: "in_progress", dueAt: new Date(Date.now() + 7 * 86400000) } });
  const progress = await manager.recordGoalProgress(artist.id, trackedGoal.id, { delta: 1, note: "First measurable result" }, operator.email, operator.id);
  assert.equal(progress.previousValue, 0);
  assert.equal(progress.value, 1);
  assert.equal((await manager.planHealth(artist.id)).goals.find((goal) => goal.goalId === trackedGoal.id)?.progressRatio, 1 / 6);
  await assert.rejects(() => manager.recordGoalProgress(foreignArtist.id, trackedGoal.id, { value: 2 }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);

  const capGoal = await manager.createGoal(artist.id, { workstream: "business", title: "Keep release spend under budget", targetValue: 2000, targetUnit: "USD", currentValue: 1500, targetDirection: "at_most", measurementKind: "manual", deadline: new Date(Date.now() + 90 * 86400000).toISOString(), status: "active" }, operator.email, operator.id);
  const capInitiative = await manager.createInitiative(artist.id, { goalId: capGoal.id, workstream: "business", title: "Track release spend", status: "active", dueAt: new Date(Date.now() + 85 * 86400000).toISOString() }, operator.email, operator.id);
  await client.task.create({ data: { artistId: artist.id, initiativeId: capInitiative.id, title: "Reconcile release expenses", ownerLabel: productionMember.name, dueAt: new Date(Date.now() + 7 * 86400000) } });
  const storedCap = await client.managerGoal.findUniqueOrThrow({ where: { id: capGoal.id } });
  assert.equal(storedCap.targetDirection, "at_most");
  const capHealth = (await manager.planHealth(artist.id)).goals.find((goal) => goal.goalId === capGoal.id);
  assert.equal(capHealth?.target.state, "met");
  assert.equal(capHealth?.target.finality, "provisional");
  assert.equal(capHealth?.progressRatio, null);
  const capPath = (await manager.goalPaths(artist.id)).goals.find((goal) => goal.goalId === capGoal.id);
  assert.equal(capPath?.status, "target_monitoring");
  const capChat = await manager.chat(artist.id, { message: "Are we on track with Keep release spend under budget?" }, operator.email, operator.id);
  assert.match(capChat.message.content, /final result is not known before the deadline/i);
  assert.equal(capChat.recommendation, null);
  const capChatRun = await client.managerRun.findUniqueOrThrow({ where: { id: capChat.message.managerRunId } });
  assert.equal(capChatRun.trace.goalTarget.providerBypassed, true);
  await assert.rejects(() => manager.patchGoal(foreignArtist.id, capGoal.id, { targetDirection: "exact" }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);

  const measuredGoal = await manager.createGoal(artist.id, { workstream: "live", title: "Play one confirmed show", targetValue: 1, targetUnit: "confirmed gig", currentValue: 0, measurementKind: "confirmed_gigs", deadline: new Date(Date.now() + 90 * 86400000).toISOString(), status: "active" }, operator.email, operator.id);
  const measuredEvent = await client.bandEvent.create({ data: { artistId: artist.id, type: "gig", status: "confirmed", title: "Measured goal show", startsAt: new Date(Date.now() + 30 * 86400000) } });
  const measured = (await manager.goalMeasurements(artist.id)).find((measurement) => measurement.goalId === measuredGoal.id);
  assert.equal(measured?.status, "records_ahead");
  assert.equal(measured?.observedValue, 1);
  assert.ok(measured?.evidenceIds.includes(measuredEvent.id));
  const synchronized = await manager.syncGoalProgress(artist.id, measuredGoal.id, { observedValue: 1 }, operator.email, operator.id);
  assert.equal(synchronized.measurement.status, "in_sync");
  assert.equal(synchronized.progressEvent.sourceType, "manager_goal_measurement_v1");
  assert.equal((await manager.syncGoalProgress(artist.id, measuredGoal.id, { observedValue: 1 }, operator.email, operator.id)).progressEvent, null);
  assert.equal(await client.managerGoalProgressEvent.count({ where: { artistId: artist.id, goalId: measuredGoal.id, sourceType: "manager_goal_measurement_v1" } }), 1);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: measuredGoal.id, action: "manager.goal_progress_synced" } }), 1);
  await assert.rejects(() => manager.syncGoalProgress(foreignArtist.id, measuredGoal.id, { observedValue: 1 }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);

  const actionGoal = await manager.createGoal(artist.id, { workstream: "content", title: "Ship one measured campaign", targetValue: 1, targetUnit: "campaign", currentValue: 0, measurementKind: "manual", deadline: new Date(Date.now() + 60 * 86400000).toISOString(), status: "active" }, operator.email, operator.id);
  const actionInitiative = await manager.createInitiative(artist.id, { goalId: actionGoal.id, workstream: "content", title: "Build the measured campaign", status: "active", dueAt: new Date(Date.now() + 45 * 86400000).toISOString() }, operator.email, operator.id);
  const actionBrief = await manager.generateBrief(artist.id, "daily", operator.email, operator.id);
  const actionable = actionBrief.recommendations.find((recommendation) => recommendation.proposedAction?.type === "create_task" && recommendation.proposedAction.initiativeId === actionInitiative.id);
  assert.ok(actionable);
  const acceptedRecommendation = await manager.recommendation(artist.id, actionable.id, "accepted", {}, operator.email, operator.id);
  assert.ok(acceptedRecommendation.taskId);
  assert.equal((await client.task.findUniqueOrThrow({ where: { id: acceptedRecommendation.taskId } })).initiativeId, actionInitiative.id);
  const siblingRecommendation = await client.managerRecommendation.create({
    data: {
      managerRunId: actionable.managerRunId,
      stableKey: `${actionable.stableKey}-same-task`,
      workstream: actionable.workstream,
      title: "Verify the measured campaign result",
      reason: "The same tracked task resolves this follow-up.",
      nextAction: "Complete the linked task.",
      priority: actionable.priority,
      evidence: [acceptedRecommendation.taskId],
      outcome: "accepted",
      outcomeReason: "accepted",
      outcomeAt: new Date(),
      taskId: acceptedRecommendation.taskId
    }
  });
  const taskService = new tasksMod.TasksService(prisma, audit);
  await taskService.patch(artist.id, acceptedRecommendation.taskId, { status: "done" }, operator.email, operator.id);
  const [completedRecommendation, completedSibling] = await Promise.all([
    client.managerRecommendation.findUniqueOrThrow({ where: { id: actionable.id } }),
    client.managerRecommendation.findUniqueOrThrow({ where: { id: siblingRecommendation.id } })
  ]);
  assert.equal(completedRecommendation.outcome, "completed");
  assert.equal(completedRecommendation.outcomeReason, "task_completed");
  assert.equal(completedSibling.outcome, "completed");
  assert.equal(completedSibling.outcomeReason, "task_completed");
  const completionAuditWhere = {
    artistId: artist.id,
    aggregateType: "ManagerRecommendation",
    aggregateId: { in: [actionable.id, siblingRecommendation.id] },
    action: "manager.recommendation_completed"
  };
  const completionAudits = await client.auditEvent.findMany({ where: completionAuditWhere, orderBy: { createdAt: "asc" } });
  assert.equal(completionAudits.length, 2);
  assert.deepEqual(completionAudits.map((row) => row.aggregateId).sort(), [actionable.id, siblingRecommendation.id].sort());
  for (const event of completionAudits) {
    assert.equal(event.actorOperatorId, operator.id);
    assert.equal(event.metadata.reason, "task_completed");
    assert.equal(event.metadata.taskId, acceptedRecommendation.taskId);
    assert.equal(event.metadata.source, "task_status_transition");
  }
  const completionTaskAudit = await client.auditEvent.findFirstOrThrow({
    where: { artistId: artist.id, aggregateType: "Task", aggregateId: acceptedRecommendation.taskId, action: "task.updated" },
    orderBy: { createdAt: "desc" }
  });
  assert.equal(completionTaskAudit.metadata.managerRecommendationsCompleted, 2);
  await taskService.patch(artist.id, acceptedRecommendation.taskId, { status: "done" }, operator.email, operator.id);
  assert.equal(await client.auditEvent.count({ where: completionAuditWhere }), 2);
  const repeatTaskAudit = await client.auditEvent.findFirstOrThrow({
    where: { artistId: artist.id, aggregateType: "Task", aggregateId: acceptedRecommendation.taskId, action: "task.updated" },
    orderBy: { createdAt: "desc" }
  });
  assert.equal(repeatTaskAudit.metadata.managerRecommendationsCompleted, 0);
  const staleGoal = await manager.createGoal(artist.id, { workstream: "audience", title: "Test a second audience loop", targetValue: 1, targetUnit: "experiment", currentValue: 0, measurementKind: "manual", deadline: new Date(Date.now() + 75 * 86400000).toISOString(), status: "active" }, operator.email, operator.id);
  const staleInitiative = await manager.createInitiative(artist.id, { goalId: staleGoal.id, workstream: "audience", title: "Second audience loop", status: "active", dueAt: new Date(Date.now() + 60 * 86400000).toISOString() }, operator.email, operator.id);
  const staleBrief = await manager.generateBrief(artist.id, "daily", operator.email, operator.id);
  const staleRecommendation = staleBrief.recommendations.find((recommendation) => recommendation.proposedAction?.type === "create_task" && recommendation.proposedAction.initiativeId === staleInitiative.id);
  assert.ok(staleRecommendation);
  await client.task.create({ data: { artistId: artist.id, initiativeId: staleInitiative.id, title: "A teammate already added the next audience task" } });
  await assert.rejects(() => manager.recommendation(artist.id, staleRecommendation.id, "accepted", {}, operator.email, operator.id), /goal path changed/i);
  assert.equal((await client.managerRecommendation.findUniqueOrThrow({ where: { id: staleRecommendation.id } })).outcome, "suggested");
  assert.equal(await client.task.count({ where: { artistId: artist.id, initiativeId: staleInitiative.id } }), 1);
  const directionGoal = await manager.createGoal(artist.id, { workstream: "business", title: "Cap showcase spend", targetValue: 1000, targetUnit: "USD", currentValue: 1200, targetDirection: "at_most", measurementKind: "manual", deadline: new Date(Date.now() + 75 * 86400000).toISOString(), status: "active" }, operator.email, operator.id);
  const directionInitiative = await manager.createInitiative(artist.id, { goalId: directionGoal.id, workstream: "business", title: "Control showcase costs", status: "active", dueAt: new Date(Date.now() + 60 * 86400000).toISOString() }, operator.email, operator.id);
  assert.equal((await manager.goalPaths(artist.id)).goals.find((goal) => goal.goalId === directionGoal.id)?.status, "missing_task");
  const directionRun = await client.managerRun.create({ data: { artistId: artist.id, cadence: "daily", mode: "deterministic", promptVersion: "manager_os_v31", inputFacts: {}, output: {}, trace: {}, recommendations: { create: { stableKey: `goal-path-${directionGoal.id}-missing_task`, workstream: "business", title: "Add the next cost-control step", reason: "The initiative has no task", nextAction: "Create one linked task", priority: "med", evidence: [directionGoal.id, directionInitiative.id], proposedAction: { type: "create_task", title: "Review showcase expenses", dueAt: new Date(Date.now() + 7 * 86400000).toISOString(), initiativeId: directionInitiative.id } } } }, include: { recommendations: true } });
  await manager.patchGoal(artist.id, directionGoal.id, { currentValue: 900 }, operator.email, operator.id);
  const adjustedDirectionGoal = await client.managerGoal.findUniqueOrThrow({ where: { id: directionGoal.id } });
  assert.equal(adjustedDirectionGoal.status, "active");
  assert.equal(adjustedDirectionGoal.targetDirection, "at_most");
  await assert.rejects(() => manager.recommendation(artist.id, directionRun.recommendations[0].id, "accepted", {}, operator.email, operator.id), /goal path changed/i);
  assert.equal((await client.managerRecommendation.findUniqueOrThrow({ where: { id: directionRun.recommendations[0].id } })).outcome, "suggested");
  assert.equal(await client.task.count({ where: { artistId: artist.id, initiativeId: directionInitiative.id } }), 0);
  await assert.rejects(() => taskService.create(artist.id, { title: "Cross-tenant owner", bandMemberId: foreignMember.id }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  assert.equal(await client.task.count({ where: { artistId: artist.id, title: "Cross-tenant owner" } }), 0);
  const linkedTask = await taskService.create(artist.id, { title: "Confirm rehearsal schedule", bandMemberId: productionMember.id }, operator.email, operator.id);
  assert.equal(linkedTask.bandMemberId, productionMember.id);
  assert.equal(linkedTask.ownerLabel, productionMember.name);
  const unlinkedTask = await taskService.patch(artist.id, linkedTask.id, { bandMemberId: null }, operator.email, operator.id);
  assert.equal(unlinkedTask.bandMemberId, null);
  assert.equal(unlinkedTask.ownerLabel, null);
  const assignmentTask = await taskService.create(artist.id, { title: "Send the venue follow-up", ownerLabel: "Manager recommendation", dueAt: new Date(Date.now() + 86400000).toISOString() }, operator.email, operator.id);
  const teamSnapshot = await manager.teamLoad(artist.id);
  const teamSuggestion = teamSnapshot.suggestions.find((suggestion) => suggestion.taskId === assignmentTask.id);
  assert.equal(teamSuggestion?.memberId, member.id);
  const assignmentChat = await manager.chat(artist.id, { message: "Who should own the unassigned work?" }, operator.email, operator.id);
  assert.equal(assignmentChat.recommendation?.proposedAction?.type, "assign_task");
  assert.equal(assignmentChat.recommendation?.proposedAction?.taskId, assignmentTask.id);
  assert.equal(assignmentChat.recommendation?.proposedAction?.bandMemberId, member.id);
  assert.equal(assignmentChat.recommendation?.proposedAction?.checkInId, bookingCheckIn.id);
  assert.equal(assignmentChat.recommendation?.proposedAction?.availability, "available");
  assert.match(assignmentChat.message.content, /current voluntary check-ins/i);
  await assert.rejects(() => manager.recommendation(foreignArtist.id, assignmentChat.recommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  await manager.recordMemberCheckIn(artist.id, member.id, { status: "unavailable", effectiveUntil: new Date(Date.now() + 86400000).toISOString() }, operator.email, operator.id);
  await assert.rejects(() => manager.recommendation(artist.id, assignmentChat.recommendation.id, "accepted", {}, operator.email, operator.id), /availability changed|unavailable/i);
  const refreshedCheckIn = await manager.recordMemberCheckIn(artist.id, member.id, { status: "available", effectiveUntil: new Date(Date.now() + 14 * 86400000).toISOString() }, operator.email, operator.id);
  const refreshedAssignmentChat = await manager.chat(artist.id, { message: "Who should own the unassigned work?" }, operator.email, operator.id);
  assert.equal(refreshedAssignmentChat.recommendation?.proposedAction?.checkInId, refreshedCheckIn.id);
  const acceptedAssignment = await manager.recommendation(artist.id, refreshedAssignmentChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedAssignment.outcome, "completed");
  const assignedTask = await client.task.findUniqueOrThrow({ where: { id: assignmentTask.id } });
  assert.equal(assignedTask.bandMemberId, member.id);
  assert.equal(assignedTask.ownerLabel, member.name);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: assignmentTask.id, action: "task.assigned" } }), 1);
  await assert.rejects(() => manager.recommendation(artist.id, refreshedAssignmentChat.recommendation.id, "accepted", {}, operator.email, operator.id), /already been decided/);
  const commitmentTask = await taskService.create(artist.id, { title: "Confirm integration stage dimensions", ownerLabel: member.name, dueAt: new Date(Date.now() + 2 * 86400000).toISOString() }, operator.email, operator.id);
  await assert.rejects(() => taskService.patch(artist.id, commitmentTask.id, { status: "blocked" }, operator.email, operator.id), /requires a reason/);
  await assert.rejects(() => taskService.patch(foreignArtist.id, commitmentTask.id, { ownerLabel: "Foreign owner" }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const blockedCommitment = await taskService.patch(artist.id, commitmentTask.id, { status: "blocked", blockedReason: "Promoter has not supplied the stage plot", waitingOn: "Promoter", dueAt: new Date(Date.now() + 4 * 86400000).toISOString() }, operator.email, operator.id);
  assert.equal(blockedCommitment.deferralCount, 1);
  const deferredCommitment = await taskService.patch(artist.id, commitmentTask.id, { dueAt: new Date(Date.now() + 6 * 86400000).toISOString() }, operator.email, operator.id);
  assert.equal(deferredCommitment.deferralCount, 2);
  const commitmentSnapshot = await manager.commitmentHealth(artist.id);
  assert.equal(commitmentSnapshot.items[0].taskId, commitmentTask.id);
  assert.equal(commitmentSnapshot.items[0].state, "blocked");
  assert.equal(commitmentSnapshot.counts.repeatedlyDeferred, 1);
  const commitmentChat = await manager.chat(artist.id, { message: "What is blocked or slipping?" }, operator.email, operator.id);
  assert.match(commitmentChat.message.content, /Promoter has not supplied the stage plot/);
  assert.ok(commitmentChat.message.citations.includes(commitmentTask.id));
  const resumedCommitment = await taskService.patch(artist.id, commitmentTask.id, { status: "in_progress", waitingOn: null }, operator.email, operator.id);
  assert.equal(resumedCommitment.blockedReason, null);
  assert.equal(resumedCommitment.waitingOn, null);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: commitmentTask.id, action: "task.updated" } }), 3);
  const dismissible = intake.recommendations.find((recommendation) => recommendation.id !== actionable.id);
  if (dismissible) await manager.recommendation(artist.id, dismissible.id, "dismissed", { reason: "wrong_priority", note: "Release work comes first" }, operator.email, operator.id);
  const refreshedBrief = await manager.generateBrief(artist.id, "daily", operator.email, operator.id);
  assert.equal(refreshedBrief.recommendations.some((recommendation) => recommendation.stableKey === actionable.stableKey), false);
  const learning = await manager.learningSummary(artist.id);
  assert.equal(learning.completed, 12);
  if (dismissible) assert.equal(learning.dismissalReasons[0]?.reason, "wrong_priority");
  assert.equal(learning.recommendationReviews.total, 0);
  const recommendationReviewQueue = await manager.recommendationEvalReview(artist.id, 10);
  assert.equal(recommendationReviewQueue.policyVersion, "manager_recommendation_eval_review_v1");
  assert.ok(recommendationReviewQueue.items.some((item) => item.recommendationId === actionable.id));
  assert.equal(recommendationReviewQueue.items.find((item) => item.recommendationId === actionable.id)?.task?.status, "done");
  assert.equal((await manager.recommendationEvalReview(foreignArtist.id, 5)).items.some((item) => item.recommendationId === actionable.id), false);
  const evalExample = await manager.promoteEvalExample(artist.id, actionable.id, { label: "useful", notes: "Task was completed" }, operator.email, operator.id);
  assert.equal((await manager.recommendationEvalReview(artist.id, 5)).items.some((item) => item.recommendationId === actionable.id), false);
  const reviewedLearning = await manager.learningSummary(artist.id);
  assert.equal(reviewedLearning.recommendationReviews.total, 1);
  assert.equal(reviewedLearning.recommendationReviews.usefulRate, 1);
  const revisedEvalExample = await manager.promoteEvalExample(artist.id, actionable.id, { label: "needs_revision", notes: "Keep the action, improve the explanation" }, operator.email, operator.id);
  assert.equal(revisedEvalExample.id, evalExample.id);
  assert.equal(await client.managerEvalExample.count({ where: { artistId: artist.id } }), 1);
  assert.equal(Object.hasOwn(revisedEvalExample.snapshot, "inputFacts"), false);
  const blockedEvaluation = await manager.runEvaluation(artist.id, managerEvaluationMod.MANAGER_PROMPT_VERSION, operator.email, operator.id);
  assert.equal(blockedEvaluation.passed, false);
  await manager.promoteEvalExample(artist.id, actionable.id, { label: "useful", notes: "Task was completed" }, operator.email, operator.id);
  const passingEvaluation = await manager.runEvaluation(artist.id, managerEvaluationMod.MANAGER_PROMPT_VERSION, operator.email, operator.id);
  assert.equal(passingEvaluation.passed, true);
  assert.equal(await client.managerEvaluationRun.count({ where: { artistId: artist.id } }), 2);
  await assert.rejects(() => manager.promoteEvalExample(foreignArtist.id, actionable.id, { label: "useful" }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);

  const decisionChat = await manager.chat(artist.id, { message: "Should we book Milwaukee or Detroit?" }, operator.email, operator.id);
  assert.equal(decisionChat.recommendation?.proposedAction?.type, "create_decision");
  const acceptedDecisionRecommendation = await manager.recommendation(artist.id, decisionChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.ok(acceptedDecisionRecommendation.decisionId);
  assert.equal(acceptedDecisionRecommendation.taskId, null);
  const conversationDecision = await client.managerDecision.findUniqueOrThrow({ where: { id: acceptedDecisionRecommendation.decisionId } });
  assert.equal(conversationDecision.artistId, artist.id);
  assert.equal(conversationDecision.needsFraming, true);
  assert.equal(conversationDecision.choice, null);
  await assert.rejects(() => manager.patchDecision(foreignArtist.id, conversationDecision.id, { options: [{ label: "Milwaukee", tradeoff: "Closer" }, { label: "Detroit", tradeoff: "Stronger fit" }] }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  await assert.rejects(() => manager.patchDecision(artist.id, conversationDecision.id, { choice: "Milwaukee", rationale: "Closer", expectedOutcome: "Draw 75 people", reviewAt: "2026-08-15T12:00:00.000Z" }, operator.email, operator.id), /Review and save/);
  const framedConversationDecision = await manager.patchDecision(artist.id, conversationDecision.id, { title: "Which regional market should get the next booking sprint?", context: "The band has one open travel weekend.", options: [{ label: "Milwaukee", tradeoff: "Lower travel cost and a smaller venue list" }, { label: "Detroit", tradeoff: "Higher travel cost and a stronger genre fit" }] }, operator.email, operator.id);
  assert.equal(framedConversationDecision.needsFraming, false);
  await manager.patchDecision(artist.id, conversationDecision.id, { choice: "Milwaukee", rationale: "The date fits the lineup's work schedules", expectedOutcome: "Draw at least 75 people and earn a return invitation", reviewAt: "2026-08-15T12:00:00.000Z" }, operator.email, operator.id);
  await manager.reviewDecision(artist.id, conversationDecision.id, { outcome: "mixed", note: "Attendance reached 80, but the return invitation is still unknown", evidence: [] }, operator.email, operator.id);
  const completedDecisionRecommendation = await client.managerRecommendation.findUniqueOrThrow({ where: { id: decisionChat.recommendation.id } });
  assert.equal(completedDecisionRecommendation.outcome, "completed");
  assert.equal(completedDecisionRecommendation.outcomeReason, "decision_reviewed");
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: conversationDecision.id, action: "manager.decision_draft_created" } }), 1);
  const decisionRecommendationAudit = await client.auditEvent.findFirstOrThrow({
    where: { artistId: artist.id, aggregateType: "ManagerRecommendation", aggregateId: decisionChat.recommendation.id, action: "manager.recommendation_completed" }
  });
  assert.equal(decisionRecommendationAudit.actorOperatorId, operator.id);
  assert.equal(decisionRecommendationAudit.metadata.reason, "decision_reviewed");
  assert.equal(decisionRecommendationAudit.metadata.decisionId, conversationDecision.id);
  assert.equal(decisionRecommendationAudit.metadata.source, "decision_review");

  const decision = await manager.createDecision(artist.id, { workstream: "live", title: "Which nearby market should get the next sprint?", context: "The band has one open weekend", options: [{ label: "Milwaukee", tradeoff: "Lower travel cost and a smaller venue list" }, { label: "Detroit", tradeoff: "Higher travel cost and a stronger genre fit" }], evidence: [] }, operator.email, operator.id);
  await assert.rejects(() => manager.patchDecision(foreignArtist.id, decision.id, { choice: "Milwaukee", rationale: "Closer", expectedOutcome: "Draw 75 people", reviewAt: "2026-08-15T12:00:00.000Z" }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const decided = await manager.patchDecision(artist.id, decision.id, { choice: "Milwaukee", rationale: "The date fits the lineup's work schedules", expectedOutcome: "Draw at least 75 people and earn a return invitation", reviewAt: "2026-08-15T12:00:00.000Z" }, operator.email, operator.id);
  assert.equal(decided.status, "decided");
  const reviewed = await manager.reviewDecision(artist.id, decision.id, { outcome: "mixed", note: "Attendance reached 80, but the return invitation is still unknown", evidence: [] }, operator.email, operator.id);
  assert.equal(reviewed.status, "reviewed");
  assert.equal(reviewed.choice, "Milwaukee");
  assert.equal(reviewed.reviewOutcome, "mixed");
  await assert.rejects(() => manager.reviewDecision(artist.id, decision.id, { outcome: "worked", note: "Rewrite the result", evidence: [] }, operator.email, operator.id), /already been reviewed/);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: decision.id, action: "manager.decision_reviewed" } }), 1);

  const firstChat = await manager.chat(artist.id, { message: "What should we focus on this week?" }, operator.email, operator.id);
  const secondChat = await manager.chat(artist.id, { conversationId: firstChat.conversationId, message: "And what about our next show?" }, operator.email, operator.id);
  assert.equal(secondChat.conversationId, firstChat.conversationId);
  assert.ok(firstChat.message.managerRunId);
  const responseReviewQueue = await manager.responseReview(artist.id, operator.id, 3);
  assert.equal(responseReviewQueue.policyVersion, "manager_response_review_v1");
  assert.equal(responseReviewQueue.items.filter((item) => item.conversationId === firstChat.conversationId).length, 1);
  assert.equal(responseReviewQueue.items.find((item) => item.conversationId === firstChat.conversationId)?.messageId, secondChat.message.id);
  assert.equal(responseReviewQueue.items.find((item) => item.messageId === secondChat.message.id)?.question, "And what about our next show?");
  const naturalFeedbackChat = await manager.chat(artist.id, { conversationId: firstChat.conversationId, message: "That answer was helpful because it named the next show." }, operator.email, operator.id);
  assert.equal(naturalFeedbackChat.feedbackApplied?.messageId, secondChat.message.id);
  assert.equal(naturalFeedbackChat.feedbackApplied?.feedback.helpful, true);
  assert.equal(naturalFeedbackChat.feedbackApplied?.feedback.note, "it named the next show.");
  assert.match(naturalFeedbackChat.message.content, /marked that answer as helpful/i);
  assert.equal(naturalFeedbackChat.recommendation, null);
  const naturalFeedbackRun = await client.managerRun.findUniqueOrThrow({ where: { id: naturalFeedbackChat.message.managerRunId } });
  assert.equal(naturalFeedbackRun.mode, "deterministic_feedback");
  assert.equal(naturalFeedbackRun.trace.naturalFeedback.policyVersion, "manager_natural_feedback_v1");
  assert.equal(naturalFeedbackRun.trace.naturalFeedback.targetMessageId, secondChat.message.id);
  assert.equal(naturalFeedbackRun.trace.naturalFeedback.notePresent, true);
  assert.equal(naturalFeedbackRun.trace.naturalFeedback.providerBypassed, true);
  assert.equal(JSON.stringify(naturalFeedbackRun.trace).includes("it named the next show"), false);
  const refilledResponseReview = await manager.responseReview(artist.id, operator.id, 3);
  assert.equal(refilledResponseReview.items.find((item) => item.conversationId === firstChat.conversationId)?.messageId, firstChat.message.id);
  assert.equal((await manager.responseReview(foreignArtist.id, operator.id, 3)).items.some((item) => [firstChat.message.id, secondChat.message.id].includes(item.messageId)), false);
  const responseEvalReviewQueue = await manager.responseEvalReview(artist.id, operator.id, 3);
  assert.equal(responseEvalReviewQueue.policyVersion, "manager_response_eval_review_v1");
  assert.equal(responseEvalReviewQueue.items.find((item) => item.conversationId === firstChat.conversationId)?.messageId, secondChat.message.id);
  assert.equal(responseEvalReviewQueue.items.find((item) => item.messageId === secondChat.message.id)?.feedback.helpful, true);
  const secondResponseEval = await manager.promoteResponseEvalExample(artist.id, secondChat.message.id, { label: "useful" }, operator.email, operator.id);
  assert.equal(secondResponseEval.label, "useful");
  assert.equal((await manager.responseEvalReview(artist.id, operator.id, 3)).items.some((item) => item.messageId === secondChat.message.id), false);
  assert.equal((await manager.responseEvalReview(foreignArtist.id, operator.id, 3)).items.some((item) => [firstChat.message.id, secondChat.message.id].includes(item.messageId)), false);
  const writeClaimCounts = {
    songs: await client.song.count({ where: { artistId: artist.id } }),
    setlists: await client.setlist.count({ where: { artistId: artist.id } }),
    invoices: await client.invoice.count({ where: { artistId: artist.id } }),
    opportunities: await client.bookingOpportunity.count({ where: { artistId: artist.id } }),
    prospects: await client.bookingProspect.count({ where: { artistId: artist.id } }),
    payments: await client.paymentRecord.count({ where: { artistId: artist.id } })
  };
  const importWriteChat = await manager.chat(artist.id, { message: "Import the catalog" }, operator.email, operator.id);
  assert.notEqual(importWriteChat.conversationId, firstChat.conversationId);
  assert.match(importWriteChat.message.content, /did not import or apply a catalog/i);
  assert.equal(importWriteChat.recommendation, null);
  const importWriteRun = await client.managerRun.findUniqueOrThrow({ where: { id: importWriteChat.message.managerRunId } });
  assert.equal(importWriteRun.mode, "deterministic_write_claim");
  assert.equal(importWriteRun.trace.writeClaim.policyVersion, "manager_write_claim_v1");
  assert.equal(importWriteRun.trace.writeClaim.status, "refused");
  assert.equal(importWriteRun.trace.writeClaim.kind, "catalog_import");
  assert.equal(importWriteRun.trace.writeClaim.providerBypassed, true);
  const bookWriteChat = await manager.chat(artist.id, { conversationId: importWriteChat.conversationId, message: "Book the Bluebird" }, operator.email, operator.id);
  assert.match(bookWriteChat.message.content, /did not book anyone/i);
  assert.equal(bookWriteChat.recommendation, null);
  const invoiceWriteChat = await manager.chat(artist.id, { conversationId: importWriteChat.conversationId, message: "Create an invoice for the buyer" }, operator.email, operator.id);
  assert.match(invoiceWriteChat.message.content, /did not create an invoice/i);
  assert.equal(invoiceWriteChat.recommendation, null);
  const setlistWriteChat = await manager.chat(artist.id, { conversationId: importWriteChat.conversationId, message: "Save the setlist" }, operator.email, operator.id);
  assert.match(setlistWriteChat.message.content, /did not save a setlist change/i);
  assert.equal(setlistWriteChat.recommendation, null);
  assert.equal(await client.song.count({ where: { artistId: artist.id } }), writeClaimCounts.songs);
  assert.equal(await client.setlist.count({ where: { artistId: artist.id } }), writeClaimCounts.setlists);
  assert.equal(await client.invoice.count({ where: { artistId: artist.id } }), writeClaimCounts.invoices);
  assert.equal(await client.bookingOpportunity.count({ where: { artistId: artist.id } }), writeClaimCounts.opportunities);
  assert.equal(await client.bookingProspect.count({ where: { artistId: artist.id } }), writeClaimCounts.prospects);
  assert.equal(await client.paymentRecord.count({ where: { artistId: artist.id } }), writeClaimCounts.payments);
  const stagedImportTaskChat = await manager.chat(artist.id, { conversationId: importWriteChat.conversationId, message: "Add a task to confirm the write-claim leftover by 2026-08-28" }, operator.email, operator.id);
  assert.equal(stagedImportTaskChat.recommendation?.proposedAction?.type, "create_conversation_task");
  assert.match(stagedImportTaskChat.message.content, /after you review/i);
  assert.equal(await client.task.count({ where: { artistId: artist.id, sourceKey: { startsWith: "manager_task_capture_v1:" }, title: { equals: "confirm the write-claim leftover", mode: "insensitive" } } }), 0);
  const negativeFeedback = await manager.messageFeedback(artist.id, firstChat.message.id, { helpful: false, reason: "too_vague", note: "Name the exact first step" }, operator.email, operator.id);
  assert.equal(negativeFeedback.helpful, false);
  const adaptedChat = await manager.chat(artist.id, { conversationId: firstChat.conversationId, message: "What should we focus on now?" }, operator.email, operator.id);
  const adaptedRun = await client.managerRun.findUniqueOrThrow({ where: { id: adaptedChat.message.managerRunId } });
  assert.equal(adaptedRun.trace.responseAdaptation.policyVersion, "manager_response_adaptation_v1");
  assert.equal(adaptedRun.trace.responseAdaptation.requireConcreteNextAction, true);
  assert.ok(adaptedRun.trace.responseAdaptation.appliedReasons.includes("too_vague"));
  assert.equal(JSON.stringify(adaptedRun.trace).includes("Name the exact first step"), false);
  assert.doesNotMatch(adaptedChat.message.content, /I (?:sent|emailed|executed|approved)/i);
  const negativeEvalReview = await manager.responseEvalReview(artist.id, operator.id, 3);
  assert.equal(negativeEvalReview.items.find((item) => item.messageId === firstChat.message.id)?.feedback.reason, "too_vague");
  const responseEval = await manager.promoteResponseEvalExample(artist.id, firstChat.message.id, { label: "needs_revision", expectedBehavior: "Answer the exact question first and name the recorded next step." }, operator.email, operator.id);
  assert.equal(responseEval.label, "needs_revision");
  assert.equal(responseEval.snapshot.question, "What should we focus on this week?");
  assert.equal(Object.hasOwn(responseEval.snapshot, "inputFacts"), false);
  assert.equal((await manager.runEvaluation(artist.id, managerEvaluationMod.MANAGER_PROMPT_VERSION, operator.email, operator.id)).passed, false);
  await assert.rejects(() => manager.resolveResponseEvalExample(artist.id, responseEval.id, { candidateVersion: managerEvaluationMod.MANAGER_PROMPT_VERSION, note: "The response behavior has been corrected." }, operator.email, operator.id), /same Manager version/);
  await assert.rejects(() => manager.promoteResponseEvalExample(foreignArtist.id, firstChat.message.id, { label: "needs_revision", expectedBehavior: "Keep the response inside the foreign workspace." }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const revisedFeedback = await manager.messageFeedback(artist.id, firstChat.message.id, { helpful: true }, operator.email, operator.id);
  assert.equal(revisedFeedback.id, negativeFeedback.id);
  const usefulResponseEval = await manager.promoteResponseEvalExample(artist.id, firstChat.message.id, { label: "useful" }, operator.email, operator.id);
  assert.equal(usefulResponseEval.id, responseEval.id);
  assert.equal(usefulResponseEval.label, "useful");
  assert.equal(usefulResponseEval.resolvedAt, null);
  const responseEvaluation = await manager.runEvaluation(artist.id, managerEvaluationMod.MANAGER_PROMPT_VERSION, operator.email, operator.id);
  assert.equal(responseEvaluation.passed, true);
  assert.equal(responseEvaluation.metrics.ownerReviewedResponseCount, 2);
  assert.equal(await client.managerResponseEvalExample.count({ where: { artistId: artist.id } }), 2);
  assert.equal(await client.managerMessageFeedback.count({ where: { artistId: artist.id } }), 2);
  await assert.rejects(() => manager.messageFeedback(foreignArtist.id, firstChat.message.id, { helpful: true }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const feedbackLearning = await manager.learningSummary(artist.id);
  assert.equal(feedbackLearning.responseFeedback.total, 2);
  assert.equal(feedbackLearning.responseFeedback.helpfulRate, 1);
  const persistedConversation = await manager.conversation(artist.id, firstChat.conversationId, operator.id);
  assert.deepEqual(persistedConversation.messages.map((message) => message.role), ["user", "assistant", "user", "assistant", "user", "assistant", "user", "assistant"]);
  assert.equal(persistedConversation.messages.find((message) => message.id === firstChat.message.id)?.feedback?.helpful, true);
  assert.equal(persistedConversation.messages.find((message) => message.id === secondChat.message.id)?.feedback?.note, "it named the next show.");
  const conversationSummaries = await manager.conversations(artist.id, 10);
  assert.equal(conversationSummaries[0].id, firstChat.conversationId);
  assert.equal(conversationSummaries[0].messageCount, 8);
  assert.equal(conversationSummaries[0].messages[0].id, adaptedChat.message.id);
  assert.equal((await manager.conversations(artist.id, 1)).length, 1);
  assert.equal((await manager.conversations(foreignArtist.id, 10)).some((item) => item.id === firstChat.conversationId), false);
  assert.equal(await client.managerRun.count({ where: { artistId: artist.id, cadence: "conversational", mode: "deterministic_write_claim" } }), 4);
  assert.equal(await client.managerRun.count({ where: { artistId: artist.id, cadence: "conversational" } }), 26);
  await assert.rejects(() => manager.conversation(foreignArtist.id, firstChat.conversationId, operator.id), (error) => error?.getStatus?.() === 404);

  const venue = await client.venue.create({ data: { artistId: artist.id, name: "Owned Room", city: "Chicago" } });
  const foreignVenue = await client.venue.create({ data: { artistId: foreignArtist.id, name: "Foreign Room", city: "Elsewhere" } });
  const booking = new bookingMod.BookingOpportunitiesService(prisma, audit);
  const opportunity = await booking.create(artist.id, { title: "Friday show", venueId: venue.id, targetDate: "2026-09-18T20:00:00.000Z" }, operator.email, operator.id);
  const confirmedOpportunity = await booking.updateStage(artist.id, opportunity.id, { stage: "confirmed", expectedUpdatedAt: opportunity.updatedAt.toISOString() }, operator.email, operator.id);
  await booking.updateStage(artist.id, opportunity.id, { stage: "confirmed", expectedUpdatedAt: confirmedOpportunity.updatedAt.toISOString() }, operator.email, operator.id);
  assert.equal(await client.bandEvent.count({ where: { artistId: artist.id, opportunityId: opportunity.id } }), 1);
  const event = await client.bandEvent.findUniqueOrThrow({ where: { opportunityId: opportunity.id } });

  const operations = new operationsMod.OperationsService(prisma, audit, managerApprovals);
  const logisticsStartsAt = new Date(Date.now() + 10 * 86400000);
  logisticsStartsAt.setUTCMinutes(0, 0, 0);
  const logisticsEndsAt = new Date(logisticsStartsAt.getTime() + 3 * 60 * 60 * 1000);
  // A previously recorded gig can still use the manual Manager preparation path.
  const legacyLogisticsEvent = await operations.createEvent(artist.id, {
    type: "gig",
    status: "draft",
    title: "Near-term manager logistics show",
    startsAt: logisticsStartsAt.toISOString(),
    endsAt: logisticsEndsAt.toISOString(),
    timezone: "America/Chicago",
    locationName: "Integration Hall",
    currency: "USD"
  }, operator.email, operator.id);
  await client.bandEvent.update({ where: { id: legacyLogisticsEvent.id }, data: { status: "confirmed" } });
  const logisticsEvent = await operations.event(artist.id, legacyLogisticsEvent.id);
  assert.equal(logisticsEvent.logisticsAssessment.eligible, true);
  assert.deepEqual(logisticsEvent.logisticsAssessment.preparableChannels, ["calendar", "drive"]);
  const logisticsBrief = await manager.generateBrief(artist.id, "weekly", operator.email, operator.id);
  const logisticsRecommendation = logisticsBrief.recommendations.find((recommendation) =>
    recommendation.proposedAction?.type === "prepare_event_logistics_approvals" &&
    recommendation.proposedAction.eventId === logisticsEvent.id
  );
  assert.ok(logisticsRecommendation, JSON.stringify(logisticsBrief.output));
  assert.deepEqual(logisticsRecommendation.proposedAction.channels, ["calendar", "drive"]);
  assert.match(logisticsRecommendation.nextAction, /Nothing is written to Google until/i);
  await assert.rejects(
    () => manager.recommendation(foreignArtist.id, logisticsRecommendation.id, "accepted", {}, operator.email, operator.id),
    (error) => error?.getStatus?.() === 404
  );
  assert.equal(await client.approvalRequest.count({ where: { eventId: logisticsEvent.id } }), 0);
  const acceptedLogistics = await manager.recommendation(artist.id, logisticsRecommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedLogistics.outcome, "accepted");
  assert.equal(acceptedLogistics.outcomeReason, "approval_prepared");
  assert.equal(acceptedLogistics.eventId, logisticsEvent.id);
  const logisticsApprovals = await client.approvalRequest.findMany({
    where: { artistId: artist.id, eventId: logisticsEvent.id, managerRecommendationId: logisticsRecommendation.id },
    orderBy: { actionType: "asc" }
  });
  assert.equal(logisticsApprovals.length, 2);
  assert.deepEqual(logisticsApprovals.map((approval) => approval.status), ["pending", "pending"]);
  assert.deepEqual(logisticsApprovals.map((approval) => approval.actionType).sort(), ["calendar_hold_batch", "drive_ensure_folder"]);
  assert.equal(logisticsApprovals.every((approval) => approval.sourceKey?.startsWith("event_logistics_v1:")), true);
  await assert.rejects(
    () => manager.recommendation(artist.id, logisticsRecommendation.id, "accepted", {}, operator.email, operator.id),
    /already been decided/i
  );
  assert.equal(await client.approvalRequest.count({ where: { eventId: logisticsEvent.id } }), 2);
  for (const approval of logisticsApprovals) {
    await afterReview(managerApprovals).approve(artist.id, approval.id, operator.email, operator.id);
    const executed = await afterReview(managerApprovals).executeApproved(
      artist.id,
      approval.id,
      operator.email,
      { actorOperatorId: operator.id }
    );
    assert.equal(executed.status, "executed");
  }
  const linkedLogisticsEvent = await client.bandEvent.findUniqueOrThrow({ where: { id: logisticsEvent.id } });
  assert.match(linkedLogisticsEvent.calendarEventId ?? "", /^mock-cal-/);
  assert.match(linkedLogisticsEvent.driveFolderUrl ?? "", /^https:\/\/drive\.mock\/folder\//);
  const simulatedLogisticsEvent = await operations.event(artist.id, logisticsEvent.id);
  assert.equal(simulatedLogisticsEvent.logisticsAssessment.channels.calendar.state, "simulated");
  assert.equal(simulatedLogisticsEvent.logisticsAssessment.channels.drive.state, "simulated");
  assert.equal(simulatedLogisticsEvent.logisticsAssessment.complete, false);
  const completedLogistics = await client.managerRecommendation.findUniqueOrThrow({ where: { id: logisticsRecommendation.id } });
  assert.equal(completedLogistics.outcome, "blocked");
  assert.equal(completedLogistics.outcomeReason, "approval_simulated");
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, action: "approval.created", aggregateId: { in: logisticsApprovals.map((approval) => approval.id) } } }), 2);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, action: "approval.approved", aggregateId: { in: logisticsApprovals.map((approval) => approval.id) } } }), 2);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, action: "approval.execution.succeeded", aggregateId: { in: logisticsApprovals.map((approval) => approval.id) } } }), 2);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: logisticsEvent.id, action: { in: ["event.calendar_linked", "event.drive_folder_linked"] } } }), 2);
  assert.ok(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: logisticsRecommendation.id, action: "manager.recommendation_approval_reconciled" } }) >= 1);
  const projectCaptureChat = await manager.chat(artist.id, { message: 'Create a release project called "Conversation EP" due 2027-03-15' }, operator.email, operator.id);
  assert.equal(projectCaptureChat.recommendation?.proposedAction?.type, "create_conversation_project");
  assert.equal(projectCaptureChat.recommendation?.proposedAction?.projectType, "release");
  assert.match(projectCaptureChat.message.proposedActions[0]?.preview ?? "", /Project: Conversation EP/);
  assert.match(projectCaptureChat.message.proposedActions[0]?.preview ?? "", /Milestones \(6\)/);
  const projectCaptureRun = await client.managerRun.findUniqueOrThrow({ where: { id: projectCaptureChat.message.managerRunId } });
  assert.equal(projectCaptureRun.mode, "deterministic_project_capture");
  assert.equal(projectCaptureRun.trace.projectCapture.policyVersion, "manager_project_capture_v1");
  assert.equal(projectCaptureRun.trace.projectCapture.providerBypassed, true);
  await assert.rejects(() => manager.recommendation(foreignArtist.id, projectCaptureChat.recommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const acceptedProjectCapture = await manager.recommendation(artist.id, projectCaptureChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedProjectCapture.outcome, "completed");
  assert.ok(acceptedProjectCapture.projectId);
  const conversationProject = await client.artistProject.findUniqueOrThrow({ where: { id: acceptedProjectCapture.projectId }, include: { tasks: true } });
  assert.equal(conversationProject.artistId, artist.id);
  assert.equal(conversationProject.status, "active");
  assert.equal(conversationProject.name, "Conversation EP");
  assert.equal(conversationProject.tasks.length, 6);
  assert.equal(conversationProject.tasks.every((task) => task.sourceKey?.startsWith(`project_plan_v1:${conversationProject.id}:`)), true);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: conversationProject.id, action: "project.created_from_manager_chat" } }), 1);
  const duplicateProjectChat = await manager.chat(artist.id, { conversationId: projectCaptureChat.conversationId, message: 'Create a release project called "Conversation EP" due 2027-03-15' }, operator.email, operator.id);
  assert.equal(duplicateProjectChat.recommendation, null);
  assert.match(duplicateProjectChat.message.content, /already has this project type and target date/i);
  assert.deepEqual(duplicateProjectChat.message.citations, [conversationProject.id]);
  assert.equal(await client.artistProject.count({ where: { artistId: artist.id, name: "Conversation EP" } }), 1);
  const eventCaptureChat = await manager.chat(artist.id, { message: 'Record a hold gig called "Conversation hold" on 2027-01-15 at 7:00 PM at "Future Room"' }, operator.email, operator.id);
  assert.equal(eventCaptureChat.recommendation?.proposedAction?.type, "create_conversation_event");
  assert.equal(eventCaptureChat.recommendation?.proposedAction?.eventType, "gig");
  assert.equal(eventCaptureChat.recommendation?.proposedAction?.status, "hold");
  assert.match(eventCaptureChat.message.proposedActions[0]?.preview ?? "", /Event: Conversation hold/);
  assert.match(eventCaptureChat.message.proposedActions[0]?.preview ?? "", /2 active members will start as unknown/);
  assert.match(eventCaptureChat.message.proposedActions[0]?.preview ?? "", /does not contact anyone or add an external calendar event/i);
  const eventCaptureRun = await client.managerRun.findUniqueOrThrow({ where: { id: eventCaptureChat.message.managerRunId } });
  assert.equal(eventCaptureRun.mode, "deterministic_event_capture");
  assert.equal(eventCaptureRun.trace.eventCapture.policyVersion, "manager_event_capture_v1");
  assert.equal(eventCaptureRun.trace.eventCapture.providerBypassed, true);
  await assert.rejects(() => manager.recommendation(foreignArtist.id, eventCaptureChat.recommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const acceptedEventCapture = await manager.recommendation(artist.id, eventCaptureChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedEventCapture.outcome, "completed");
  assert.ok(acceptedEventCapture.eventId);
  const conversationEvent = await client.bandEvent.findUniqueOrThrow({ where: { id: acceptedEventCapture.eventId }, include: { participants: true } });
  assert.equal(conversationEvent.artistId, artist.id);
  assert.equal(conversationEvent.status, "hold");
  assert.equal(conversationEvent.title, "Conversation hold");
  assert.equal(conversationEvent.startsAt?.toISOString(), "2027-01-16T01:00:00.000Z");
  assert.equal(conversationEvent.timezone, "America/Chicago");
  assert.equal(conversationEvent.locationName, "Future Room");
  assert.equal(conversationEvent.participants.length, 2);
  assert.equal(conversationEvent.participants.every((participant) => participant.response === "unknown"), true);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: conversationEvent.id, action: "event.created_from_manager_chat" } }), 1);
  const duplicateEventChat = await manager.chat(artist.id, { conversationId: eventCaptureChat.conversationId, message: 'Record a hold gig called "Conversation hold" on 2027-01-15 at 7:00 PM at "Future Room"' }, operator.email, operator.id);
  assert.equal(duplicateEventChat.recommendation, null);
  assert.match(duplicateEventChat.message.content, /already has this event type and start time/i);
  assert.deepEqual(duplicateEventChat.message.citations, [conversationEvent.id]);
  assert.equal(await client.bandEvent.count({ where: { artistId: artist.id, title: "Conversation hold" } }), 1);
  const availabilityChat = await manager.chat(artist.id, { conversationId: eventCaptureChat.conversationId, message: 'Morgan can\'t make "Conversation hold"' }, operator.email, operator.id);
  assert.equal(availabilityChat.recommendation?.proposedAction?.type, "update_conversation_event_availability");
  assert.equal(availabilityChat.recommendation?.proposedAction?.eventId, conversationEvent.id);
  assert.equal(availabilityChat.recommendation?.proposedAction?.bandMemberId, productionMember.id);
  assert.equal(availabilityChat.recommendation?.proposedAction?.previousResponse, "unknown");
  assert.equal(availabilityChat.recommendation?.proposedAction?.response, "unavailable");
  assert.match(availabilityChat.message.proposedActions[0]?.preview ?? "", /Unknown → Unavailable/);
  assert.match(availabilityChat.message.proposedActions[0]?.preview ?? "", /does not notify the member or save a private explanation/i);
  const availabilityRun = await client.managerRun.findUniqueOrThrow({ where: { id: availabilityChat.message.managerRunId } });
  assert.equal(availabilityRun.mode, "deterministic_event_availability");
  assert.equal(availabilityRun.trace.eventAvailability.policyVersion, "manager_event_availability_v1");
  assert.equal(availabilityRun.trace.eventAvailability.providerBypassed, true);
  await assert.rejects(() => manager.recommendation(foreignArtist.id, availabilityChat.recommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const acceptedAvailability = await manager.recommendation(artist.id, availabilityChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(acceptedAvailability.outcome, "completed");
  assert.equal(acceptedAvailability.eventId, conversationEvent.id);
  const availabilityParticipant = await client.eventParticipant.findUniqueOrThrow({ where: { eventId_bandMemberId: { eventId: conversationEvent.id, bandMemberId: productionMember.id } } });
  assert.equal(availabilityParticipant.response, "unavailable");
  assert.ok(availabilityParticipant.respondedAt);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: availabilityParticipant.id, action: "event.availability_recorded_from_manager_chat" } }), 1);
  const noOpAvailability = await manager.chat(artist.id, { conversationId: eventCaptureChat.conversationId, message: 'Mark Morgan unavailable for "Conversation hold"' }, operator.email, operator.id);
  assert.equal(noOpAvailability.recommendation, null);
  assert.match(noOpAvailability.message.content, /already marked unavailable/i);
  assert.deepEqual(noOpAvailability.message.citations, [conversationEvent.id, productionMember.id]);
  const availabilityNamedTask = await client.task.create({ data: { artistId: artist.id, title: "Check member availability", status: "todo" } });
  const availabilityNamedTaskChat = await manager.chat(artist.id, { conversationId: eventCaptureChat.conversationId, message: 'Mark "Check member availability" done' }, operator.email, operator.id);
  assert.equal(availabilityNamedTaskChat.recommendation?.proposedAction?.type, "update_conversation_task");
  assert.equal(availabilityNamedTaskChat.recommendation?.proposedAction?.taskId, availabilityNamedTask.id);
  await manager.recommendation(artist.id, availabilityNamedTaskChat.recommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal((await client.task.findUniqueOrThrow({ where: { id: availabilityNamedTask.id } })).status, "done");
  const releaseProject = await operations.createProject(artist.id, { type: "release", status: "active", name: "Integration EP", dueAt: "2026-11-01T12:00:00.000Z", budgetMinor: 75000, currency: "USD", successMetrics: ["100 saves"], assets: [{ label: "Working folder", url: "https://example.test/ep" }] }, operator.email, operator.id);
  const projectPlanBrief = await manager.generateBrief(artist.id, "weekly", operator.email, operator.id);
  const projectPlanRecommendation = projectPlanBrief.recommendations.find((recommendation) => recommendation.proposedAction?.type === "generate_project_plan" && recommendation.proposedAction.projectId === releaseProject.id);
  assert.ok(projectPlanRecommendation);
  const generatedProjectPlan = await manager.recommendation(artist.id, projectPlanRecommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(generatedProjectPlan.outcome, "completed");
  assert.equal(generatedProjectPlan.outcomeReason, "action_executed");
  assert.equal(await client.task.count({ where: { artistId: artist.id, projectId: releaseProject.id } }), 6);
  assert.equal((await operations.generateProjectPlan(artist.id, releaseProject.id, operator.email, operator.id)).createdCount, 0);
  const releaseReadiness = await operations.projectReadiness(artist.id, releaseProject.id, new Date("2026-07-12T12:00:00.000Z"));
  assert.equal(releaseReadiness.readiness.totalMilestones, 6);
  assert.equal(releaseReadiness.readiness.status, "at_risk");
  const firstMilestone = releaseReadiness.project.tasks[0];
  await taskService.patch(artist.id, firstMilestone.id, { ownerLabel: member.name, status: "done" }, operator.email, operator.id);
  await assert.rejects(() => taskService.create(foreignArtist.id, { title: "Cross-tenant milestone", projectId: releaseProject.id }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  await assert.rejects(() => operations.projectReadiness(foreignArtist.id, releaseProject.id), (error) => error?.getStatus?.() === 404);
  await assert.rejects(() => operations.createEvent(artist.id, { type: "gig", status: "draft", title: "Unsafe", venueId: foreignVenue.id, currency: "USD" }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const dayOfContact = await client.contact.create({ data: { artistId: artist.id, venueId: venue.id, fullName: "Sam Stage", contactKind: "promoter", email: "sam-stage@test.invalid" } });
  const lyrics = "Example opening line\nExample second line";
  const song = await operations.createSong(artist.id, { title: "Ready Song", durationSeconds: 240, lyrics, active: true }, operator.email, operator.id);
  const untimedSong = await operations.createSong(artist.id, { title: "Untimed Closer", durationSeconds: null, active: true }, operator.email, operator.id);
  const initialSetlist = await operations.createSetlist(artist.id, { name: "Friday set", status: "draft", items: [{ songId: song.id, itemType: "song" }] }, operator.email, operator.id);
  assert.equal(initialSetlist.summary.timingStatus, "timed");
  const setlist = await operations.patchSetlist(artist.id, initialSetlist.id, { expectedUpdatedAt: initialSetlist.updatedAt.toISOString(), status: "active", notes: "Keep the changeover tight", items: [{ songId: song.id, itemType: "song", transitionNotes: "Count the next song in" }, { itemType: "break", label: "Set break" }, { songId: untimedSong.id, itemType: "song" }] }, operator.email, operator.id);
  const stage = await operations.setlistStage(artist.id, setlist.id);
  assert.deepEqual(stage.items.map((item) => [item.itemType, item.song?.title ?? item.label]), [
    ["song", "Ready Song"], ["break", "Set break"], ["song", "Untimed Closer"]
  ]);
  assert.equal(stage.items[0].song.lyrics, lyrics);
  assert.equal(stage.items[0].transitionNotes, "Count the next song in");
  assert.equal(stage.items[1].song, null);
  assert.equal(stage.items[2].song.lyrics, null);
  assert.equal(setlist.summary.timingStatus, "incomplete");
  assert.equal(setlist.summary.totalSongDurationSeconds, 240);
  assert.equal(setlist.summary.unknownDurationSongCount, 1);
  const foreignSong = await operations.createSong(foreignArtist.id, { title: "Foreign Song", durationSeconds: 180, active: true }, operator.email, operator.id);
  const setlistAuditCount = await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: setlist.id, action: "setlist.updated" } });
  await assert.rejects(() => operations.patchSetlist(artist.id, setlist.id, { expectedUpdatedAt: initialSetlist.updatedAt.toISOString(), notes: "Stale overwrite" }, operator.email, operator.id), (error) => error?.getStatus?.() === 409);
  await assert.rejects(() => operations.patchSetlist(artist.id, setlist.id, { expectedUpdatedAt: setlist.updatedAt.toISOString(), items: [{ songId: foreignSong.id, itemType: "song" }] }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  assert.equal(await client.setlistItem.count({ where: { setlistId: setlist.id } }), 3);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, aggregateId: setlist.id, action: "setlist.updated" } }), setlistAuditCount);
  await operations.patchSong(artist.id, untimedSong.id, { durationSeconds: 210 }, operator.email, operator.id);
  const timedSetlist = (await operations.setlists(artist.id)).find((candidate) => candidate.id === setlist.id);
  assert.ok(timedSetlist);
  assert.equal(timedSetlist.summary.timingStatus, "timed");
  assert.equal(timedSetlist.summary.totalSongDurationSeconds, 450);
  await operations.patchEvent(artist.id, event.id, {
    status: "confirmed", venueId: venue.id, contactId: dayOfContact.id, setlistId: setlist.id,
    locationName: "Owned Room", loadInAt: "2026-09-18T17:00:00.000Z",
    soundcheckAt: "2026-09-18T18:00:00.000Z", doorsAt: "2026-09-18T19:00:00.000Z",
    setAt: "2026-09-18T20:00:00.000Z", curfewAt: "2026-09-18T22:00:00.000Z",
    guaranteeMinor: 100000, depositMinor: 25000, productionNotes: "House PA and approved input list"
  }, operator.email, operator.id);
  await assert.rejects(() => operations.patchEvent(artist.id, event.id, { venueId: foreignVenue.id }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  await assert.rejects(() => operations.patchEvent(artist.id, event.id, { soundcheckAt: "2026-09-18T21:00:00.000Z" }, operator.email, operator.id), /Soundcheck must be before doors/i);
  const mealCheckpoint = await operations.createEventScheduleItem(artist.id, event.id, { title: "Band meal", startsAt: "2026-09-18T16:30:00.000Z", endsAt: "2026-09-18T16:50:00.000Z", location: "Green room", sortOrder: 10 }, operator.email, operator.id);
  const updatedCheckpoint = await operations.patchEventScheduleItem(artist.id, event.id, mealCheckpoint.id, { notes: "Dietary order confirmed" }, operator.email, operator.id);
  assert.equal(updatedCheckpoint.notes, "Dietary order confirmed");
  await assert.rejects(() => operations.createEventScheduleItem(foreignArtist.id, event.id, { title: "Foreign checkpoint", startsAt: "2026-09-18T16:00:00.000Z", sortOrder: 0 }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const foreignSchedule = await client.eventScheduleItem.create({ data: { eventId: (await client.bandEvent.create({ data: { artistId: foreignArtist.id, type: "gig", status: "draft", title: "Foreign event", currency: "USD" } })).id, title: "Foreign item", startsAt: new Date("2026-09-18T16:00:00.000Z") } });
  await assert.rejects(() => operations.patchEventScheduleItem(artist.id, event.id, foreignSchedule.id, { title: "Unsafe edit" }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  await operations.participant(artist.id, event.id, { bandMemberId: member.id, response: "available" }, operator.email, operator.id);
  await operations.participant(artist.id, event.id, { bandMemberId: productionMember.id, response: "available" }, operator.email, operator.id);
  await assert.rejects(() => operations.participant(foreignArtist.id, event.id, { bandMemberId: member.id, response: "available" }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const actionRun = await client.managerRun.create({ data: { artistId: artist.id, cadence: "daily", mode: "deterministic", promptVersion: "manager_os_v31", inputFacts: {}, output: {}, trace: {} } });
  const advanceRecommendation = await client.managerRecommendation.create({ data: { managerRunId: actionRun.id, stableKey: `advance-${event.id}`, workstream: "live", title: "Build the show advance", reason: "No advance tasks are recorded", nextAction: "Generate the existing checklist", priority: "high", evidence: [event.id], proposedAction: { type: "generate_event_advance", eventId: event.id } } });
  await assert.rejects(() => manager.recommendation(foreignArtist.id, advanceRecommendation.id, "accepted", {}, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const advance = await manager.recommendation(artist.id, advanceRecommendation.id, "accepted", {}, operator.email, operator.id);
  assert.equal(advance.outcome, "completed");
  assert.equal(advance.outcomeReason, "action_executed");
  assert.equal(await client.task.count({ where: { artistId: artist.id, eventId: event.id, ownerLabel: "Show advance" } }), 4);
  assert.equal((await operations.generateAdvance(artist.id, event.id, operator.email, operator.id)).created.length, 0);
  const readiness = await operations.eventReadiness(artist.id, event.id, new Date("2026-09-01T12:00:00.000Z"));
  assert.equal(readiness.categories.find((category) => category.category === "people")?.score, 25);
  assert.equal(readiness.categories.find((category) => category.category === "contacts")?.score, 10);
  assert.equal(readiness.categories.find((category) => category.category === "schedule")?.score, 20);
  assert.equal(readiness.categories.find((category) => category.category === "performance")?.score, 10);
  assert.equal(readiness.gaps.some((gap) => gap.code === "setlist_duration_incomplete"), false);
  assert.ok(readiness.evidenceIds.includes(event.id));
  const managerFactsWithTimedSetlist = await manager.facts(artist.id);
  const managerEventWithTimedSetlist = managerFactsWithTimedSetlist.events.find((candidate) => candidate.id === event.id);
  assert.ok(managerEventWithTimedSetlist?.readiness);
  assert.equal(managerEventWithTimedSetlist.readiness.categories.find((category) => category.category === "performance")?.score, 10);
  assert.equal(managerEventWithTimedSetlist.readiness.gaps.some((gap) => gap.code === "setlist_duration_incomplete"), false);
  const dayOf = await operations.eventDayOf(artist.id, event.id, new Date("2026-09-18T16:00:00.000Z"));
  assert.equal(dayOf.dayOf.mode, "pre_show");
  assert.equal(dayOf.dayOf.nextCheckpoint.label, "Band meal");
  assert.equal(dayOf.dayOf.nextCheckpoint.minutesUntil, 30);
  assert.equal(dayOf.dayOf.nextCheckpoint.notes, "Dietary order confirmed");
  assert.equal(dayOf.dayOf.unresolvedAvailabilityCount, 0);
  assert.equal(dayOf.event.contactId, dayOfContact.id);
  assert.equal(Object.hasOwn(dayOf.event, "approvals"), false);
  assert.equal(dayOf.event.logisticsAssessment.eventId, event.id);
  assert.equal(dayOf.liveRun.policyVersion, "ops_live_run_v1");
  assert.equal(dayOf.liveRun.phase, "upcoming");
  assert.equal(dayOf.liveRun.set.availability, "ok");
  assert.equal(dayOf.liveRun.set.currentItemId, null);
  const firstSetItem = setlist.items[0];
  assert.ok(firstSetItem?.id);
  const positioned = await operations.setLiveSetPosition(artist.id, event.id, { setlistItemId: firstSetItem.id }, operator.email, operator.id);
  assert.equal(positioned.liveRun.set.currentItemId, firstSetItem.id);
  assert.equal(positioned.liveRun.set.currentTitle, "Ready Song");
  await assert.rejects(() => operations.setLiveSetPosition(foreignArtist.id, event.id, { setlistItemId: firstSetItem.id }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  const foreignSetlist = await operations.createSetlist(foreignArtist.id, { name: "Foreign set", status: "draft", items: [{ songId: foreignSong.id, itemType: "song" }] }, operator.email, operator.id);
  await assert.rejects(() => operations.setLiveSetPosition(artist.id, event.id, { setlistItemId: foreignSetlist.items[0].id }, operator.email, operator.id), (error) => error?.getStatus?.() === 404);
  assert.equal((await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } })).liveSetlistItemId, firstSetItem.id);
  const cleared = await operations.setLiveSetPosition(artist.id, event.id, { setlistItemId: null }, operator.email, operator.id);
  assert.equal(cleared.liveRun.set.currentItemId, null);
  const wrapNow = new Date("2026-09-18T21:00:00.000Z");
  const wrapEvent = await operations.event(artist.id, event.id);
  await assert.rejects(
    () => operations.recordAfterShow(artist.id, event.id, {
      expectedUpdatedAt: wrapEvent.updatedAt.toISOString(),
      attendance: 140,
      grossRevenueMinor: 100000,
      postShowNotes: "Too early",
      relationshipOutcome: null
    }, operator.email, operator.id, new Date("2026-09-18T16:00:00.000Z")),
    /until this recorded gig has started/i
  );
  await assert.rejects(
    () => operations.patchEvent(artist.id, event.id, { attendance: 140 }, operator.email, operator.id),
    /dedicated after-show write/i
  );
  const wrapped = await operations.recordAfterShow(artist.id, event.id, {
    expectedUpdatedAt: wrapEvent.updatedAt.toISOString(),
    attendance: 140,
    grossRevenueMinor: 100000,
    postShowNotes: "Strong room response; tighten changeover next time",
    relationshipOutcome: "Buyer invited a return pitch"
  }, operator.email, operator.id, wrapNow);
  assert.equal(wrapped.event.attendance, 140);
  assert.equal(wrapped.event.grossRevenueMinor, 100000);
  assert.equal(wrapped.event.status, "confirmed");
  assert.equal(wrapped.liveRun.wrapUp.recorded, true);
  assert.equal(wrapped.liveRun.wrapUp.nextAction?.code, "after_show_settlement");
  await assert.rejects(
    () => operations.recordAfterShow(artist.id, event.id, {
      expectedUpdatedAt: wrapEvent.updatedAt.toISOString(),
      attendance: 1,
      grossRevenueMinor: 1,
      postShowNotes: "Stale overwrite",
      relationshipOutcome: null
    }, operator.email, operator.id, wrapNow),
    (error) => error?.getStatus?.() === 409
  );
  assert.equal((await operations.event(artist.id, event.id)).attendance, 140);
  assert.equal((await operations.event(artist.id, event.id)).postShowNotes, "Strong room response; tighten changeover next time");
  await assert.rejects(() => operations.recordAfterShow(foreignArtist.id, event.id, {
    expectedUpdatedAt: wrapEvent.updatedAt.toISOString(),
    attendance: 9,
    grossRevenueMinor: null,
    postShowNotes: null,
    relationshipOutcome: null
  }, operator.email, operator.id, wrapNow), (error) => error?.getStatus?.() === 404);
  await assert.rejects(() => operations.eventDayOf(foreignArtist.id, event.id), (error) => error?.getStatus?.() === 404);
  assert.deepEqual(await operations.removeEventScheduleItem(artist.id, event.id, mealCheckpoint.id, operator.email, operator.id), { id: mealCheckpoint.id, deleted: true });
  assert.equal((await operations.eventDayOf(artist.id, event.id, new Date("2026-09-18T16:00:00.000Z"))).dayOf.nextCheckpoint.label, "Load-in");

  const deal = await operations.createDeal(artist.id, { eventId: event.id, opportunityId: opportunity.id, status: "accepted", title: "Friday guarantee", offerAmountMinor: 100000, currency: "USD", depositMinor: 25000 }, operator.email, operator.id);
  const invoice = await operations.createInvoice(artist.id, { dealOfferId: deal.id, eventId: event.id, number: "TEST-001", recipientName: "Owned Room", currency: "USD", subtotalMinor: 100000, taxMinor: 0 }, operator.email, operator.id);
  const firstPayment = await operations.recordPayment(artist.id, invoice.id, { idempotencyKey: "test-deposit-001", amountMinor: 25000, currency: "USD", method: "check", receivedAt: "2026-08-01T12:00:00.000Z" }, operator.email, operator.id);
  const replay = await operations.recordPayment(artist.id, invoice.id, { idempotencyKey: "test-deposit-001", amountMinor: 25000, currency: "USD", method: "check", receivedAt: "2026-08-01T12:00:00.000Z" }, operator.email, operator.id);
  const invoiceChat = await manager.chat(artist.id, { message: "What is the balance on Invoice TEST-001?" }, operator.email, operator.id);
  assert.match(invoiceChat.message.content, /remaining balance is USD 750\.00/);
  assert.deepEqual(invoiceChat.message.citations, [invoice.id]);
  assert.equal(invoiceChat.recommendation, null);
  const payInvoiceChat = await manager.chat(artist.id, { conversationId: invoiceChat.conversationId, message: "Pay the invoice" }, operator.email, operator.id);
  assert.match(payInvoiceChat.message.content, /did not create an invoice, record a payment, or settle a show/i);
  assert.match(payInvoiceChat.message.content, /Band operations/i);
  assert.equal(payInvoiceChat.message.content.includes("Approvals"), false);
  assert.equal(payInvoiceChat.recommendation, null);
  assert.equal((await client.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).paidMinor, 25000);
  const invoiceChatRun = await client.managerRun.findUniqueOrThrow({ where: { id: invoiceChat.message.managerRunId } });
  assert.equal(invoiceChatRun.trace.subjectReference.policyVersion, "manager_subject_reference_v1");
  assert.equal(invoiceChatRun.trace.subjectReference.status, "resolved");
  assert.equal(invoiceChatRun.trace.subjectReference.subjectId, invoice.id);
  assert.equal(invoiceChatRun.trace.subjectReference.subjectKind, "invoice");
  assert.equal(invoiceChatRun.trace.subjectReference.providerBypassed, true);
  const foreignInvoiceChat = await manager.chat(foreignArtist.id, { message: "What is the balance on Invoice TEST-001?" }, operator.email, operator.id);
  assert.equal(foreignInvoiceChat.message.citations.includes(invoice.id), false);
  assert.equal(replay.id, firstPayment.id);
  assert.equal((await client.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).paidMinor, 25000);
  const concurrentInvoice = await operations.createInvoice(artist.id, { dealOfferId: deal.id, eventId: event.id, number: "TEST-002", recipientName: "Owned Room", currency: "USD", subtotalMinor: 100000, taxMinor: 0 }, operator.email, operator.id);
  const competingPayments = await Promise.allSettled([
    operations.recordPayment(artist.id, concurrentInvoice.id, { idempotencyKey: "test-competing-a", amountMinor: 60000, currency: "USD", method: "check", receivedAt: "2026-08-01T12:00:00.000Z" }, operator.email, operator.id),
    operations.recordPayment(artist.id, concurrentInvoice.id, { idempotencyKey: "test-competing-b", amountMinor: 60000, currency: "USD", method: "check", receivedAt: "2026-08-01T12:00:00.000Z" }, operator.email, operator.id)
  ]);
  assert.equal(competingPayments.filter((payment) => payment.status === "fulfilled").length, 1);
  assert.equal(competingPayments.filter((payment) => payment.status === "rejected").length, 1);
  const competingRows = await client.paymentRecord.findMany({ where: { invoiceId: concurrentInvoice.id } });
  assert.equal(competingRows.length, 1);
  assert.equal(competingRows.reduce((sum, payment) => sum + payment.amountMinor, 0), 60000);
  assert.equal((await client.invoice.findUniqueOrThrow({ where: { id: concurrentInvoice.id } })).paidMinor, 60000);
  const replayInvoice = await operations.createInvoice(artist.id, { dealOfferId: deal.id, eventId: event.id, number: "TEST-003", recipientName: "Owned Room", currency: "USD", subtotalMinor: 100000, taxMinor: 0 }, operator.email, operator.id);
  const concurrentReplay = await Promise.all([
    operations.recordPayment(artist.id, replayInvoice.id, { idempotencyKey: "test-concurrent-replay", amountMinor: 40000, currency: "USD", method: "check", receivedAt: "2026-08-01T12:00:00.000Z" }, operator.email, operator.id),
    operations.recordPayment(artist.id, replayInvoice.id, { idempotencyKey: "test-concurrent-replay", amountMinor: 40000, currency: "USD", method: "check", receivedAt: "2026-08-01T12:00:00.000Z" }, operator.email, operator.id)
  ]);
  assert.equal(concurrentReplay[0].id, concurrentReplay[1].id);
  assert.equal(await client.paymentRecord.count({ where: { invoiceId: replayInvoice.id } }), 1);
  assert.equal((await client.invoice.findUniqueOrThrow({ where: { id: replayInvoice.id } })).paidMinor, 40000);
  await assert.rejects(
    () => operations.patchInvoice(artist.id, replayInvoice.id, { status: "paid" }, operator.email, operator.id),
    /payment status comes from recorded payments/i
  );
  const raceInvoice = await operations.createInvoice(artist.id, { dealOfferId: deal.id, eventId: event.id, number: "TEST-004", recipientName: "Owned Room", currency: "USD", subtotalMinor: 100000, taxMinor: 0 }, operator.email, operator.id);
  const paymentVersusPatch = await Promise.allSettled([
    operations.recordPayment(artist.id, raceInvoice.id, { idempotencyKey: "test-patch-race-pay", amountMinor: 60000, currency: "USD", method: "check", receivedAt: "2026-08-01T12:00:00.000Z" }, operator.email, operator.id),
    operations.patchInvoice(artist.id, raceInvoice.id, { subtotalMinor: 50000, taxMinor: 0 }, operator.email, operator.id)
  ]);
  const raced = await client.invoice.findUniqueOrThrow({ where: { id: raceInvoice.id } });
  assert.ok(raced.paidMinor <= raced.totalMinor);
  assert.ok(
    (raced.paidMinor === 60000 && raced.totalMinor === 100000)
    || (raced.paidMinor === 0 && raced.totalMinor === 50000)
  );
  assert.equal(paymentVersusPatch.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(paymentVersusPatch.filter((result) => result.status === "rejected").length, 1);
  const voidInvoice = await operations.createInvoice(artist.id, { dealOfferId: deal.id, eventId: event.id, number: "TEST-005", recipientName: "Owned Room", currency: "USD", subtotalMinor: 80000, taxMinor: 0 }, operator.email, operator.id);
  await operations.patchInvoice(artist.id, voidInvoice.id, { status: "voided" }, operator.email, operator.id);
  await assert.rejects(
    () => operations.recordPayment(artist.id, voidInvoice.id, { idempotencyKey: "test-voided-pay", amountMinor: 10000, currency: "USD", method: "check", receivedAt: "2026-08-01T12:00:00.000Z" }, operator.email, operator.id),
    /voided invoice/i
  );
  assert.equal((await client.invoice.findUniqueOrThrow({ where: { id: voidInvoice.id } })).status, "voided");
  assert.equal(await client.paymentRecord.count({ where: { invoiceId: voidInvoice.id } }), 0);
  await assert.rejects(
    () => operations.patchInvoice(artist.id, voidInvoice.id, { notes: "still collect this" }, operator.email, operator.id),
    /voided invoices are immutable/i
  );
  await assert.rejects(
    () => operations.patchInvoice(artist.id, invoice.id, { status: "voided" }, operator.email, operator.id),
    /cannot void an invoice with recorded payments/i
  );
  const fuelExpense = await client.expense.create({ data: { artistId: artist.id, eventId: event.id, category: "travel", description: "Van fuel", amountMinor: 10000, currency: "USD", incurredAt: new Date("2026-09-18T12:00:00.000Z") } });
  const settlement = await operations.createSettlement(artist.id, { eventId: event.id, currency: "USD", grossMinor: 100000, splits: [{ bandMemberId: member.id, basisPoints: 10000 }] }, operator.email, operator.id);
  assert.equal(settlement.netMinor, 90000);
  await assert.rejects(
    () => operations.createSettlement(artist.id, { eventId: event.id, currency: "USD", grossMinor: 100000, splits: [{ bandMemberId: member.id, basisPoints: 10000 }] }, operator.email, operator.id),
    /already exists for this event/i
  );
  assert.equal((await client.expense.findUniqueOrThrow({ where: { id: fuelExpense.id } })).settlementId, null);
  const coachingChat = await manager.chat(artist.id, { message: "How does a show settlement work?" }, operator.email, operator.id);
  assert.match(coachingChat.message.content, /post-show money check/i);
  assert.match(coachingChat.message.content, /In BandDuder:/);
  assert.ok(coachingChat.message.citations.includes(settlement.id));
  assert.equal(coachingChat.recommendation, null);
  const coachingRun = await client.managerRun.findUniqueOrThrow({ where: { id: coachingChat.message.managerRunId } });
  assert.equal(coachingRun.mode, "deterministic");
  assert.equal(coachingRun.trace.coaching.policyVersion, "manager_coaching_v1");
  assert.deepEqual(coachingRun.trace.coaching.topicIds, ["settlement"]);
  assert.equal(coachingRun.trace.coaching.providerBypassed, true);
  const foreignCoaching = await manager.chat(foreignArtist.id, { message: "How does a show settlement work?" }, operator.email, operator.id);
  assert.equal(foreignCoaching.message.citations.includes(settlement.id), false);
  const lateExpense = await client.expense.create({ data: { artistId: artist.id, eventId: event.id, category: "production", description: "Late parking receipt", amountMinor: 5000, currency: "usd", incurredAt: new Date("2026-09-18T23:00:00.000Z") } });
  const concurrentFinalize = await Promise.all([
    operations.finalizeSettlement(artist.id, settlement.id, operator.email, operator.id),
    operations.finalizeSettlement(artist.id, settlement.id, operator.email, operator.id)
  ]);
  const finalized = concurrentFinalize[0];
  assert.equal(concurrentFinalize[0].status, "finalized");
  assert.equal(concurrentFinalize[1].status, "finalized");
  assert.equal(finalized.expenseMinor, 15000);
  assert.equal(finalized.netMinor, 85000);
  assert.equal((await client.expense.findUniqueOrThrow({ where: { id: lateExpense.id } })).settlementId, settlement.id);
  assert.equal(await client.documentSnapshot.count({ where: { settlementId: settlement.id } }), 1);
  await assert.rejects(
    () => operations.patchExpense(artist.id, fuelExpense.id, { amountMinor: 12000 }, operator.email, operator.id),
    /included in a settlement are immutable/i
  );
  await assert.rejects(
    () => operations.createExpense(artist.id, { eventId: event.id, category: "travel", description: "Post-settle fuel", amountMinor: 2500, currency: "USD", incurredAt: "2026-09-19T12:00:00.000Z" }, operator.email, operator.id),
    /finalized settlement are immutable/i
  );
  await operations.patchEvent(artist.id, event.id, { status: "completed" }, operator.email, operator.id);
  const outcomeReview = await manager.outcomeReview(artist.id, 90, new Date("2026-10-01T12:00:00.000Z"));
  assert.equal(outcomeReview.activity.completedShows, 1);
  assert.equal(outcomeReview.live.attendanceTotal, 140);
  assert.equal(outcomeReview.live.finalizedSettlements, 1);
  assert.equal(outcomeReview.financials.find((row) => row.currency === "USD")?.settledNetMinor, 85000);
  assert.ok(outcomeReview.evidenceIds.includes(event.id));
  const foreignOutcomeReview = await manager.outcomeReview(foreignArtist.id, 90, new Date("2026-10-01T12:00:00.000Z"));
  assert.equal(foreignOutcomeReview.activity.completedShows, 0);
  assert.equal(foreignOutcomeReview.evidenceIds.includes(event.id), false);
  const operatingEvidence = await manager.evidenceHealth(artist.id);
  assert.equal(operatingEvidence.policyVersion, "manager_evidence_v1");
  assert.equal(operatingEvidence.areas.length, 6);
  assert.ok(operatingEvidence.evidenceIds.includes(conversationProject.id));
  const foreignOperatingEvidence = await manager.evidenceHealth(foreignArtist.id);
  assert.equal(foreignOperatingEvidence.evidenceIds.includes(conversationProject.id), false);
  assert.equal(foreignOperatingEvidence.evidenceIds.includes(event.id), false);
  const evidenceChat = await manager.chat(artist.id, { message: "How sure are you, and what records are missing?" }, operator.email, operator.id);
  assert.match(evidenceChat.message.content, /operating coverage/i);
  assert.match(evidenceChat.message.content, /not a rating of the band/i);
  assert.equal(evidenceChat.recommendation, null);
  const evidenceRun = await client.managerRun.findUniqueOrThrow({ where: { id: evidenceChat.message.managerRunId } });
  assert.equal(evidenceRun.trace.evidenceHealth.policyVersion, "manager_evidence_v1");
  // Keep task < initiative < goal in the future. Hardcoded 2026-08-15 dates made
  // goal-path report a passed deadline after that day and broke Quality CI.
  const sequenceAnchor = Date.now();
  const sequenceGoal = await manager.createGoal(artist.id, { workstream: "releases", title: "Launch the tested release", targetValue: 1, targetUnit: "release", currentValue: 0, measurementKind: "manual", deadline: new Date(sequenceAnchor + 90 * 86400000).toISOString(), status: "active" }, operator.email, operator.id);
  const sequenceInitiative = await manager.createInitiative(artist.id, { goalId: sequenceGoal.id, workstream: "releases", title: "Tested release path", dueAt: new Date(sequenceAnchor + 75 * 86400000).toISOString() }, operator.email, operator.id);
  const sequencePrerequisite = await taskService.create(artist.id, { title: "Confirm the release date" }, operator.email, operator.id);
  const sequenceDownstream = await client.task.create({ data: { artistId: artist.id, title: "Schedule the release announcement", dueAt: new Date(sequenceAnchor + 60 * 86400000), initiativeId: sequenceInitiative.id } });
  await taskService.addPrerequisite(artist.id, sequenceDownstream.id, sequencePrerequisite.id, operator.email, operator.id);
  const sequence = await manager.workSequence(artist.id);
  assert.equal(sequence.policyVersion, "manager_work_sequence_v1");
  assert.equal(sequence.items.find((item) => item.taskId === sequenceDownstream.id)?.state, "waiting_on_prerequisites");
  assert.ok(sequence.readyNow.find((item) => item.taskId === sequencePrerequisite.id)?.unlocksTaskIds.includes(sequenceDownstream.id));
  const foreignSequence = await manager.workSequence(foreignArtist.id);
  assert.equal(foreignSequence.evidenceIds.includes(sequencePrerequisite.id), false);
  assert.equal(foreignSequence.evidenceIds.includes(sequenceDownstream.id), false);
  const goalPaths = await manager.goalPaths(artist.id);
  assert.equal(goalPaths.policyVersion, "manager_goal_path_v1");
  const releasePath = goalPaths.goals.find((path) => path.goalId === sequenceGoal.id);
  assert.ok(releasePath, JSON.stringify(goalPaths));
  assert.equal(releasePath?.nextTask?.taskId, sequencePrerequisite.id, JSON.stringify(releasePath));
  assert.equal(releasePath?.nextTask?.pathType, "prerequisite");
  const foreignGoalPaths = await manager.goalPaths(foreignArtist.id);
  assert.equal(foreignGoalPaths.evidenceIds.includes(sequenceGoal.id), false);
  assert.equal(foreignGoalPaths.evidenceIds.includes(sequencePrerequisite.id), false);
  const sequenceChat = await manager.chat(artist.id, { message: "What can we do now, and what is waiting on another task?" }, operator.email, operator.id);
  assert.match(sequenceChat.message.content, /Ready now:/i);
  assert.match(sequenceChat.message.content, /Confirm the release date/);
  assert.match(sequenceChat.message.content, /Schedule the release announcement/);
  assert.equal(sequenceChat.recommendation, null);
  const sequenceRun = await client.managerRun.findUniqueOrThrow({ where: { id: sequenceChat.message.managerRunId } });
  assert.equal(sequenceRun.trace.workSequence.policyVersion, "manager_work_sequence_v1");
  assert.equal(sequenceRun.trace.workSequence.providerBypassed, true);
  const goalPathChat = await manager.chat(artist.id, { message: "What is the next move for our Launch the tested release goal?" }, operator.email, operator.id);
  assert.match(goalPathChat.message.content, /Confirm the release date/);
  assert.ok(goalPathChat.message.citations.includes(sequencePrerequisite.id));
  assert.equal(goalPathChat.recommendation, null);
  const goalPathRun = await client.managerRun.findUniqueOrThrow({ where: { id: goalPathChat.message.managerRunId } });
  assert.equal(goalPathRun.trace.goalPath.policyVersion, "manager_goal_path_v1");
  assert.equal(goalPathRun.trace.goalPath.providerBypassed, true);
  const actions = await client.auditEvent.findMany({ where: { artistId: artist.id }, select: { action: true } });
  for (const expected of ["manager.intake_completed", "manager.profile_updated", "manager.profile_context_updated", "manager.plan_ensured", "manager.settings_updated", "manager.goal_progress_recorded", "manager.recommendation_accepted", "manager.eval_example_promoted", "manager.evaluation_run", "manager.chat_completed", "manager.response_feedback_recorded", "task.created_from_manager_chat", "task.updated_from_manager_chat", "task.assigned_from_manager_chat", "project.created_from_manager_chat", "event.created_from_manager_chat", "event.availability_recorded_from_manager_chat", "project.plan_generated", "event.confirmed_from_opportunity", "event.updated", "event.schedule_item_created", "event.schedule_item_updated", "event.schedule_item_removed", "event.availability_recorded", "event.advance_generated", "event.live_set_positioned", "event.live_set_cleared", "invoice.payment_recorded", "settlement.finalized"]) assert.ok(actions.some((row) => row.action === expected), expected);
});

test("database integration: manager follow-through reconciles durable work without crossing artists", async () => {
  const [artist, foreignArtist] = await Promise.all([
    client.artist.create({ data: { name: "Follow-through Band", slug: "follow-through-band-test" } }),
    client.artist.create({ data: { name: "Foreign Follow-through Band", slug: "foreign-follow-through-band-test" } })
  ]);
  const operator = await client.operator.create({ data: { email: "follow-through-owner@test.invalid" } });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  const managerApprovals = new approvalsMod.ApprovalsService(
    prisma,
    audit,
    { resolveForArtist: async () => mockAdaptersMod.mockAdapters },
    { enqueueApprovalNotify: async () => undefined }
  );
  const manager = new managerMod.ManagerService(prisma, audit, { get: () => false }, managerApprovals);
  const taskService = new tasksMod.TasksService(prisma, audit);
  const run = await client.managerRun.create({
    data: {
      artistId: artist.id,
      cadence: "conversational",
      mode: "deterministic_task_capture",
      promptVersion: "manager_os_v32",
      inputFacts: {},
      output: {},
      trace: {}
    }
  });
  const taskRecommendation = await client.managerRecommendation.create({
    data: {
      managerRunId: run.id,
      stableKey: "follow-through-create-task",
      workstream: "relationships",
      title: "Confirm the buyer response",
      reason: "The buyer response is still unrecorded.",
      nextAction: "Record the buyer's answer.",
      priority: "high",
      evidence: [],
      proposedAction: { type: "create_task", title: "Confirm the buyer response", dueAt: null, initiativeId: null }
    }
  });
  const conversation = await client.managerConversation.create({
    data: { artistId: artist.id, title: "Buyer follow-through" }
  });
  await client.managerMessage.create({
    data: {
      conversationId: conversation.id,
      managerRunId: run.id,
      role: "assistant",
      content: "Confirm the buyer response next.",
      citations: [],
      proposedActions: [{
        recommendationId: taskRecommendation.id,
        title: taskRecommendation.title,
        nextAction: taskRecommendation.nextAction,
        outcome: "suggested",
        actionType: "create_task"
      }]
    }
  });

  const accepted = await manager.recommendation(
    artist.id,
    taskRecommendation.id,
    "accepted",
    {},
    operator.email,
    operator.id
  );
  assert.ok(accepted.taskId);
  const initialProjection = await manager.followThrough(artist.id);
  assert.equal(initialProjection.policyVersion, "manager_follow_through_v1");
  const readyItem = initialProjection.items.find((item) => item.recommendationId === taskRecommendation.id);
  assert.ok(readyItem, JSON.stringify(initialProjection));
  assert.equal(readyItem.state, "in_motion");
  assert.equal(readyItem.stage, "task_ready");
  assert.equal(readyItem.target?.kind, "task");
  assert.equal(readyItem.target?.id, accepted.taskId);
  assert.match(readyItem.destination?.href ?? "", /^\/tasks(?:\?|$)/);

  const acceptedReload = await manager.conversation(artist.id, conversation.id, operator.id);
  const acceptedAction = acceptedReload.messages.flatMap((message) => message.proposedActions).find((action) => action.recommendationId === taskRecommendation.id);
  assert.ok(acceptedAction);
  assert.equal(acceptedAction.outcome, "accepted");
  assert.equal(acceptedAction.followThrough?.target?.id, accepted.taskId);
  assert.equal(acceptedAction.followThrough?.stage, "task_ready");

  await client.task.update({
    where: { id: accepted.taskId },
    data: { status: "blocked", blockedReason: "The buyer has not replied", waitingOn: "Buyer" }
  });
  const blockedProjection = await manager.followThrough(artist.id);
  const blockedItem = blockedProjection.items.find((item) => item.recommendationId === taskRecommendation.id);
  assert.ok(blockedItem, JSON.stringify(blockedProjection));
  assert.equal(blockedItem.state, "blocked");
  assert.equal(blockedItem.stage, "waiting_external");
  assert.equal(blockedItem.target?.status, "blocked");
  assert.match(`${blockedItem.detail} ${blockedItem.nextAction}`, /buyer/i);

  await taskService.patch(
    artist.id,
    accepted.taskId,
    { status: "done" },
    operator.email,
    operator.id
  );
  const reconciledRecommendation = await client.managerRecommendation.findUniqueOrThrow({ where: { id: taskRecommendation.id } });
  assert.equal(reconciledRecommendation.outcome, "completed");
  assert.equal(reconciledRecommendation.outcomeReason, "task_completed");
  const completedProjection = await manager.followThrough(artist.id);
  const completedItem = completedProjection.items.find((item) => item.recommendationId === taskRecommendation.id);
  assert.ok(completedItem, JSON.stringify(completedProjection));
  assert.equal(completedItem.state, "completed");
  assert.equal(completedItem.stage, "internal_change_complete");
  const completedReload = await manager.conversation(artist.id, conversation.id, operator.id);
  const completedAction = completedReload.messages.flatMap((message) => message.proposedActions).find((action) => action.recommendationId === taskRecommendation.id);
  assert.equal(completedAction?.outcome, "completed");
  assert.equal(completedAction?.followThrough?.state, "completed");

  const taskCountBeforeHandled = await client.task.count({ where: { artistId: artist.id } });
  const actionlessRecommendation = await client.managerRecommendation.create({
    data: {
      managerRunId: run.id,
      stableKey: "follow-through-actionless",
      workstream: "business",
      title: "Review the band's positioning",
      reason: "The positioning may need discussion.",
      nextAction: "Discuss it with the band.",
      priority: "med",
      evidence: []
    }
  });
  await assert.rejects(
    () => manager.recommendation(
      artist.id,
      actionlessRecommendation.id,
      "accepted",
      {},
      operator.email,
      operator.id
    ),
    /no trackable action/i
  );
  assert.equal(
    (await client.managerRecommendation.findUniqueOrThrow({ where: { id: actionlessRecommendation.id } })).outcome,
    "suggested"
  );
  assert.equal(await client.task.count({ where: { artistId: artist.id } }), taskCountBeforeHandled);
  const handled = await manager.recommendation(
    artist.id,
    actionlessRecommendation.id,
    "completed",
    { reason: "already_handled" },
    operator.email,
    operator.id
  );
  assert.equal(handled.outcome, "completed");
  assert.equal(handled.outcomeReason, "already_handled");
  assert.equal(handled.taskId, null);
  assert.equal(await client.task.count({ where: { artistId: artist.id } }), taskCountBeforeHandled);
  const handledProjection = await manager.followThrough(artist.id);
  const handledItem = handledProjection.items.find((item) => item.recommendationId === actionlessRecommendation.id);
  assert.equal(handledItem?.state, "completed");
  assert.equal(handledItem?.stage, "internal_change_complete");
  assert.equal(handledItem?.destination, null);

  const approvalRun = await client.managerRun.create({
    data: {
      artistId: artist.id,
      cadence: "daily",
      mode: "deterministic",
      promptVersion: "manager_os_v32",
      inputFacts: {},
      output: {},
      trace: {}
    }
  });
  const approvalSpecs = [
    { status: "pending", title: "Await logistics approval", stableKey: "follow-through-pending-approval", attempted: false },
    { status: "approved", title: "Execute approved logistics", stableKey: "follow-through-approved-ready", attempted: false },
    { status: "approved", title: "Reconcile claimed logistics", stableKey: "follow-through-approved-unknown", attempted: true }
  ];
  const approvalRecommendations = await Promise.all(approvalSpecs.map(({ title, stableKey }) => client.managerRecommendation.create({
    data: {
      managerRunId: approvalRun.id,
      stableKey,
      workstream: "live",
      title,
      reason: "External logistics require review.",
      nextAction: "Review the approval state.",
      priority: "high",
      evidence: [],
      outcome: "accepted",
      outcomeReason: "approval_prepared",
      outcomeAt: new Date()
    }
  })));
  await Promise.all(approvalRecommendations.map((recommendation, index) => client.approvalRequest.create({
    data: {
      artistId: artist.id,
      managerRecommendationId: recommendation.id,
      title: recommendation.title,
      status: approvalSpecs[index].status,
      actionType: "calendar_hold_batch",
      payload: { fixture: true },
      approvedAt: approvalSpecs[index].status === "approved" ? new Date() : null,
      executionAttemptedAt: approvalSpecs[index].attempted
        ? new Date(Date.now() - 2 * 60 * 60 * 1000)
        : null
    }
  })));
  const approvalProjection = await manager.followThrough(artist.id);
  const approvalStages = Object.fromEntries(
    approvalRecommendations.map((recommendation) => [
      recommendation.id,
      approvalProjection.items.find((item) => item.recommendationId === recommendation.id)?.stage
    ])
  );
  assert.equal(approvalStages[approvalRecommendations[0].id], "awaiting_approval");
  assert.equal(approvalStages[approvalRecommendations[1].id], "awaiting_execution");
  assert.equal(approvalStages[approvalRecommendations[2].id], "execution_unknown");

  const simulatedRecommendation = await client.managerRecommendation.create({
    data: {
      managerRunId: approvalRun.id,
      stableKey: "follow-through-simulated-approval",
      workstream: "live",
      title: "Verify simulated calendar delivery",
      reason: "The logistics approval ran through a mock adapter.",
      nextAction: "Verify the real provider before relying on the result.",
      priority: "high",
      evidence: [],
      outcome: "blocked",
      outcomeReason: "approval_simulated",
      outcomeAt: new Date()
    }
  });
  await client.approvalRequest.create({
    data: {
      artistId: artist.id,
      managerRecommendationId: simulatedRecommendation.id,
      title: simulatedRecommendation.title,
      status: "executed",
      actionType: "google_calendar_create",
      payload: { fixture: true, simulated: true },
      approvedAt: new Date(),
      executionAttemptedAt: new Date()
    }
  });
  const simulatedProjection = await manager.followThrough(artist.id);
  const simulatedItem = simulatedProjection.items.find((item) => item.recommendationId === simulatedRecommendation.id);
  assert.ok(simulatedItem, JSON.stringify(simulatedProjection));
  assert.equal(simulatedItem.state, "blocked");
  assert.equal(simulatedItem.stage, "approval_simulated");
  assert.equal(simulatedItem.outcomeReason, "approval_simulated");
  const simulatedAfterProjection = await client.managerRecommendation.findUniqueOrThrow({ where: { id: simulatedRecommendation.id } });
  assert.equal(simulatedAfterProjection.outcome, "blocked");
  assert.equal(simulatedAfterProjection.outcomeReason, "approval_simulated");

  await assert.rejects(
    () => manager.recommendation(artist.id, approvalRecommendations[2].id, "completed", { reason: "reconciled", note: "I cannot verify the claimed provider result" }, operator.email, operator.id),
    /must be reconciled in Approvals first/i
  );
  const reconciledSimulation = await manager.recommendation(
    artist.id,
    simulatedRecommendation.id,
    "completed",
    { reason: "reconciled", note: "Reviewed the simulation and prepared a separate real-provider check" },
    operator.email,
    operator.id
  );
  assert.equal(reconciledSimulation.outcome, "completed");
  assert.equal(reconciledSimulation.outcomeReason, "reconciled");
  assert.equal(reconciledSimulation.followThrough?.stage, "reconciled");
  assert.match(reconciledSimulation.followThrough?.detail ?? "", /not evidence/i);

  const failedRecommendation = await client.managerRecommendation.create({
    data: {
      managerRunId: approvalRun.id,
      stableKey: "follow-through-failed-approval",
      workstream: "live",
      title: "Replace failed calendar delivery",
      reason: "The provider request failed.",
      nextAction: "Review a replacement request.",
      priority: "high",
      evidence: [],
      outcome: "blocked",
      outcomeReason: "approval_failed",
      outcomeAt: new Date()
    }
  });
  const failedApproval = await client.approvalRequest.create({ data: { artistId: artist.id, managerRecommendationId: failedRecommendation.id, title: failedRecommendation.title, status: "failed", actionType: "google_calendar_create", payload: { fixture: true }, executionAttemptedAt: new Date() } });
  await assert.rejects(
    () => manager.recommendation(artist.id, failedRecommendation.id, "completed", { reason: "reconciled", note: "Reviewed the failure and replaced it with a separately approved request" }, operator.email, operator.id),
    /must be reconciled in Approvals first/i
  );
  const failedReceipt = await managerApprovals.recordReconciliation(
    artist.id,
    failedApproval.id,
    {
      outcome: "no_external_effect_observed",
      note: "Checked the exact provider account and date range; no matching external effect was found.",
      checkedLocation: "Google Calendar for the follow-through integration fixture",
      providerReference: null,
      observedAt: new Date().toISOString(),
      idempotencyKey: randomUUID()
    },
    operator.email,
    operator.id
  );
  assert.equal(failedReceipt.receipt.outcome, "no_external_effect_observed");
  const reconciledFailure = (await manager.followThrough(artist.id)).items.find(
    (item) => item.recommendationId === failedRecommendation.id
  );
  assert.equal(reconciledFailure?.stage, "reconciled");
  assert.equal(reconciledFailure?.state, "blocked");
  assert.match(reconciledFailure?.nextAction ?? "", /separate, newly reviewed request/i);

  const orphanedRecommendation = await client.managerRecommendation.create({
    data: {
      managerRunId: approvalRun.id,
      stableKey: "follow-through-orphaned-action",
      workstream: "business",
      title: "Track the reviewed internal action",
      reason: "The linked record was removed.",
      nextAction: "Reconcile the missing record.",
      priority: "med",
      evidence: [],
      proposedAction: { type: "create_task", title: "Track the reviewed internal action", dueAt: null, initiativeId: null },
      outcome: "accepted",
      outcomeReason: "accepted",
      outcomeAt: new Date()
    }
  });
  const orphanedProjection = await manager.followThrough(artist.id);
  assert.equal(orphanedProjection.items.find((item) => item.recommendationId === orphanedRecommendation.id)?.stage, "needs_tracking");
  const reconciledOrphan = await manager.recommendation(artist.id, orphanedRecommendation.id, "completed", { reason: "reconciled", note: "Confirmed the removed record is obsolete and no replacement work remains" }, operator.email, operator.id);
  assert.equal(reconciledOrphan.followThrough?.stage, "reconciled");
  const reconciliationAudits = await client.auditEvent.findMany({ where: { artistId: artist.id, aggregateType: "ManagerRecommendation", action: "manager.recommendation_completed" } });
  assert.ok(reconciliationAudits.some((event) => event.aggregateId === simulatedRecommendation.id && event.metadata?.reason === "reconciled"));
  assert.ok(reconciliationAudits.some((event) => event.aggregateId === orphanedRecommendation.id && event.metadata?.reason === "reconciled"));
  assert.equal(
    await client.auditEvent.count({
      where: {
        artistId: artist.id,
        aggregateType: "ManagerRecommendation",
        aggregateId: failedRecommendation.id,
        action: "manager.recommendation_approval_reconciled"
      }
    }),
    1
  );

  const memoryValue = "Morgan uses the violet-room phrase for rehearsal access";
  const memoryChat = await manager.chat(
    artist.id,
    { message: `Remember that ${memoryValue}` },
    operator.email,
    operator.id
  );
  assert.equal(memoryChat.recommendation?.proposedAction?.type, "remember_fact");
  const acceptedMemory = await manager.recommendation(
    artist.id,
    memoryChat.recommendation.id,
    "accepted",
    {},
    operator.email,
    operator.id
  );
  assert.ok(acceptedMemory.memoryFactId);
  await client.managerMemoryFact.update({
    where: { id: acceptedMemory.memoryFactId },
    data: { sensitivity: "restricted" }
  });
  const memberConversation = await manager.conversation(artist.id, memoryChat.conversationId, operator.id, false);
  assert.equal(memberConversation.title, "Private Manager memory");
  assert.equal(memberConversation.messages.some((message) => message.content.includes(memoryValue)), false);
  assert.equal(memberConversation.messages.flatMap((message) => message.proposedActions).length, 0);
  const memberSummaries = await manager.conversations(artist.id, 20, false);
  assert.equal(memberSummaries.find((item) => item.id === memoryChat.conversationId)?.title, "Private Manager memory");
  const ownerConversation = await manager.conversation(artist.id, memoryChat.conversationId, operator.id, true);
  assert.equal(ownerConversation.messages.some((message) => message.content.includes(memoryValue)), true);
  await client.managerMemoryFact.update({
    where: { id: acceptedMemory.memoryFactId },
    data: { archivedAt: new Date() }
  });
  const archivedOwnerConversation = await manager.conversation(artist.id, memoryChat.conversationId, operator.id, true);
  assert.equal(archivedOwnerConversation.title, "Private Manager memory");
  assert.equal(archivedOwnerConversation.messages.some((message) => message.content.includes(memoryValue)), false);
  assert.equal(archivedOwnerConversation.messages.flatMap((message) => message.proposedActions).length, 0);

  await client.managerSettings.update({
    where: { artistId: artist.id },
    data: { aiEnabled: true, fullContextEnabled: true }
  });
  const privatePrompt = "Use the owner-only guarantee ceiling 98765 when weighing this choice";
  const privateFallbackChat = await manager.chat(
    artist.id,
    { message: privatePrompt },
    operator.email,
    operator.id,
    true
  );
  const privateFallbackMessages = await client.managerMessage.findMany({
    where: { conversationId: privateFallbackChat.conversationId },
    orderBy: { createdAt: "asc" }
  });
  assert.equal(privateFallbackMessages.length, 2);
  assert.equal(privateFallbackMessages.every((message) => message.visibility === "owner_only"), true);
  const privateFallbackRun = await client.managerRun.findUniqueOrThrow({ where: { id: privateFallbackChat.message.managerRunId } });
  assert.equal(privateFallbackRun.trace.providerContext.fullContextEnabled, true);
  assert.equal(privateFallbackRun.trace.providerContext.outputUsed, false);
  const privateFallbackMemberView = await manager.conversation(artist.id, privateFallbackChat.conversationId, operator.id, false);
  assert.equal(JSON.stringify(privateFallbackMemberView).includes("98765"), false);
  const privateFallbackOwnerView = await manager.conversation(artist.id, privateFallbackChat.conversationId, operator.id, true);
  assert.equal(JSON.stringify(privateFallbackOwnerView).includes("98765"), true);

  const interruptedConversation = await client.managerConversation.create({ data: { artistId: artist.id, title: "Interrupted private request 24680" } });
  await client.managerMessage.create({ data: { conversationId: interruptedConversation.id, operatorId: operator.id, role: "user", visibility: "owner_only", content: "Interrupted private request 24680" } });
  const interruptedMemberView = await manager.conversation(artist.id, interruptedConversation.id, operator.id, false);
  assert.equal(interruptedMemberView.title, "Private Manager memory");
  assert.equal(JSON.stringify(interruptedMemberView).includes("24680"), false);
  const interruptedOwnerView = await manager.conversation(artist.id, interruptedConversation.id, operator.id, true);
  assert.equal(JSON.stringify(interruptedOwnerView).includes("24680"), true);
  await client.managerSettings.update({
    where: { artistId: artist.id },
    data: { aiEnabled: false, fullContextEnabled: false }
  });

  const foreignRun = await client.managerRun.create({
    data: {
      artistId: foreignArtist.id,
      cadence: "daily",
      mode: "deterministic",
      promptVersion: "manager_os_v32",
      inputFacts: {},
      output: {},
      trace: {}
    }
  });
  const foreignRecommendation = await client.managerRecommendation.create({
    data: {
      managerRunId: foreignRun.id,
      stableKey: "foreign-follow-through",
      workstream: "live",
      title: "Foreign follow-through",
      reason: "Foreign fixture.",
      nextAction: "Do not expose this.",
      priority: "high",
      evidence: [],
      outcome: "accepted",
      outcomeReason: "accepted",
      outcomeAt: new Date()
    }
  });
  const ownedProjection = await manager.followThrough(artist.id);
  const foreignProjection = await manager.followThrough(foreignArtist.id);
  assert.equal(ownedProjection.items.some((item) => item.recommendationId === foreignRecommendation.id), false);
  assert.equal(foreignProjection.items.some((item) => item.recommendationId === taskRecommendation.id), false);
  await assert.rejects(
    () => manager.conversation(foreignArtist.id, conversation.id, operator.id),
    (error) => error?.getStatus?.() === 404
  );
});

test("database integration: reviewed booking races cannot reopen or duplicate a gig", async () => {
  const artist = await client.artist.create({ data: { name: "Booking review race", slug: `booking-review-${randomUUID()}` } });
  const booking = new bookingMod.BookingOpportunitiesService(prisma, audit);
  const opportunity = await booking.create(artist.id, { title: "Travis reviewed this date", targetDate: "2026-10-02T19:00:00Z" });
  const expectedUpdatedAt = opportunity.updatedAt.toISOString();
  const results = await Promise.allSettled([
    booking.updateStage(artist.id, opportunity.id, { stage: "confirmed", expectedUpdatedAt }),
    booking.updateStage(artist.id, opportunity.id, { stage: "closed", expectedUpdatedAt })
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.equal(rejected.reason.getStatus(), 409);
  const saved = await booking.get(artist.id, opportunity.id);
  assert.equal(await client.bandEvent.count({ where: { opportunityId: opportunity.id } }), saved.stage === "confirmed" ? 1 : 0);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, action: "booking.stage_changed" } }), 1);
  await assert.rejects(() => booking.updateStage(artist.id, opportunity.id, { stage: saved.stage, expectedUpdatedAt }), (error) => error.getStatus() === 409);
  const afterNoOp = await booking.updateStage(artist.id, opportunity.id, { stage: saved.stage, expectedUpdatedAt: saved.updatedAt.toISOString() });
  assert.equal(afterNoOp.updatedAt.getTime(), saved.updatedAt.getTime());
  const another = await booking.create(artist.id, { title: "Old terms" });
  await booking.patch(artist.id, another.id, { title: "New terms" });
  await assert.rejects(() => booking.updateStage(artist.id, another.id, { stage: "confirmed", expectedUpdatedAt: another.updatedAt.toISOString() }), (error) => error.getStatus() === 409);
  assert.equal(await client.bandEvent.count({ where: { opportunityId: another.id } }), 0);
});

test("database integration: booking confirmation rolls back on audit failure and preserves advanced gigs", async () => {
  const artist = await client.artist.create({ data: { name: "Booking atomic review", slug: `booking-atomic-${randomUUID()}` } });
  const booking = new bookingMod.BookingOpportunitiesService(prisma, audit);
  const opportunity = await booking.create(artist.id, { title: "Reviewed confirmation" });
  const failAudit = new bookingMod.BookingOpportunitiesService(prisma, {
    log: async (input, tx) => {
      await audit.log(input, tx);
      if (input.action === "booking.stage_changed") throw new Error("fixture audit unavailable");
    }
  });
  const input = { stage: "confirmed", expectedUpdatedAt: opportunity.updatedAt.toISOString() };
  await assert.rejects(() => failAudit.updateStage(artist.id, opportunity.id, input), /fixture audit unavailable/);
  assert.equal((await booking.get(artist.id, opportunity.id)).stage, "target");
  assert.equal(await client.bandEvent.count({ where: { opportunityId: opportunity.id } }), 0);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, action: { in: ["booking.stage_changed", "event.confirmed_from_opportunity"] } } }), 0);
  const event = await client.bandEvent.create({ data: { artistId: artist.id, opportunityId: opportunity.id, title: "Independently advanced gig", type: "gig", status: "cancelled", startsAt: new Date("2026-11-02T22:00:00Z") } });
  await booking.updateStage(artist.id, opportunity.id, input);
  const preserved = await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } });
  assert.deepEqual(preserved, event);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, action: "event.confirmed_from_opportunity" } }), 0);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id, action: "booking.stage_changed" } }), 1);
});

test("pilot: owner creates two isolated workspaces and failed audit rolls back creation", async () => {
  const { OnboardingService } = await load("memberships/onboarding.service.js");
  const suffix = randomUUID();
  const owner = await client.operator.create({ data: { email: `pilot-owner-${suffix}@test.invalid` } });
  const member = await client.operator.create({ data: { email: `pilot-member-${suffix}@test.invalid` } });
  const sessions = [];
  const auth = { newSessionPayload: (operatorId, artistId) => ({ operatorId, artistId }), applySessionCookie: (_reply, payload) => sessions.push(payload) };
  const { SignupPolicyService } = await load("auth/signup-policy.service.js");
  const policy = new SignupPolicyService({ getOrThrow: () => "open" }, prisma);
  const onboarding = new OnboardingService(prisma, audit, auth, policy);
  const first = await onboarding.createFirstArtist({ operatorId: owner.id, actorLabel: owner.email, name: `Pilot One ${suffix}`, reply: {} });
  const second = await onboarding.createAdditionalArtist({ operatorId: owner.id, actorLabel: owner.email, sourceArtistId: first.artistId, name: `Pilot Two ${suffix}`, reply: {} });
  assert.notEqual(first.artistId, second.artistId);
  assert.equal(await client.artistMembership.count({ where: { operatorId: owner.id, role: "owner" } }), 2);
  assert.equal(sessions.at(-1).artistId, second.artistId);
  assert.equal(await client.bandMember.count({ where: { artistId: second.artistId } }), 0);
  assert.equal(await client.song.count({ where: { artistId: second.artistId } }), 0);
  await client.artistMembership.create({ data: { artistId: first.artistId, operatorId: member.id, role: "member" } });
  await assert.rejects(() => onboarding.createAdditionalArtist({ operatorId: member.id, actorLabel: member.email, sourceArtistId: first.artistId, name: "Unauthorized band", reply: {} }), (e) => e.getStatus() === 403);
  await assert.rejects(() => onboarding.createAdditionalArtist({ operatorId: member.id, actorLabel: member.email, sourceArtistId: second.artistId, name: "Foreign band", reply: {} }), (e) => e.getStatus() === 403);
  const before = await client.artist.count();
  const rollback = new OnboardingService(prisma, { log: async () => { throw new Error("audit unavailable"); } }, auth, policy);
  await assert.rejects(() => rollback.createAdditionalArtist({ operatorId: owner.id, actorLabel: owner.email, sourceArtistId: first.artistId, name: `Rollback ${suffix}`, reply: {} }), /audit unavailable/);
  assert.equal(await client.artist.count(), before);
  assert.equal(sessions.length, 2);
});

test("database integration: social owner approval is atomic, concurrent posting is one-shot, and uncertain outcomes cannot retry", async () => {
  const [{ SocialService }, { SocialExecutionService }, { SocialCaptionService }, { SocialCaptionBudgetService }] = await Promise.all([
    load("social/social.service.js"),
    load("social/social-execution.service.js"),
    load("social/social-caption.service.js"),
    load("social/social-caption-budget.service.js")
  ]);
  const suffix = randomUUID();
  const artist = await client.artist.create({ data: { name: "Stalemate", slug: `social-safety-${suffix}`, socialAdapterMode: "real" } });
  const owner = await client.operator.create({ data: { email: `social-owner-${suffix}@test.invalid` } });
  const member = await client.operator.create({ data: { email: `social-member-${suffix}@test.invalid` } });
  const ownerActor = { label: owner.email, operatorId: owner.id };
  const memberActor = { label: member.email, operatorId: member.id };
  await client.artistMembership.createMany({ data: [
    { artistId: artist.id, operatorId: owner.id, role: "owner" },
    { artistId: artist.id, operatorId: member.id, role: "member" }
  ] });
  await client.socialAccount.create({ data: {
    artistId: artist.id, platform: "facebook", accountLabel: "Stalemate Facebook",
    externalAccountId: "synthetic-social-page", voiceKey: "stalemate", status: "active", scopes: [],
    adapterMode: "real"
  } });
  await client.integrationConnection.create({ data: {
    artistId: artist.id, provider: "meta", status: "active", scopes: [],
    encryptedSecrets: { blob: "synthetic-encrypted-fixture" }
  } });
  let adapterMode = "real";
  const config = { get: (key) => key === "SOCIAL_ADAPTER" ? adapterMode : key === "OPENAI_ENABLED" ? false : undefined };
  const execution = new SocialExecutionService(prisma, audit, config, {
    configured: () => true,
    decryptJson: () => ({ v: 1, pageId: "synthetic-social-page", pageAccessToken: "synthetic-test-credential" })
  });
  let adapterCalls = 0;
  let publish = async () => ({
    success: true, deliveryState: "published", externalPostId: "synthetic-provider-post",
    externalPostUrl: "https://example.invalid/posts/synthetic-provider-post", durationMs: 1, requestSummary: {}
  });
  // All provider work is replaced at the adapter boundary; no network or paid LLM calls.
  execution.adapters = () => ({ facebook: { mode: "real", publish: async (input) => {
    adapterCalls += 1;
    return publish(input);
  } } });
  const approvals = new approvalsMod.ApprovalsService(prisma, audit,
    { resolveForArtist: async () => mockAdaptersMod.mockAdapters },
    { enqueueApprovalNotify: async () => undefined }, execution);
  const captions = new SocialCaptionService(config, new SocialCaptionBudgetService(config, prisma));
  const social = new SocialService(prisma, approvals, audit, execution, captions);
  const newDrop = (note) => social.createDrop(artist.id, {
    note, mediaUrl: "https://example.invalid/synthetic-photo.jpg", mediaKind: "photo", platforms: ["facebook"]
  }, ownerActor);
  const review = (post, caption = post.targets[0].caption) => ({ postId: post.id, reviewFingerprint: post.reviewFingerprint, targets: [{
    id: post.targets[0].id, enabled: true, caption, tags: post.targets[0].tags,
    includeFacebookEvent: false, selectedVariantIndex: 0
  }] });

  const post = await newDrop("Friday at Burlington Bar.");
  assert.equal(adapterCalls, 0);
  assert.equal(post.status, "pending_approval");
  for (const attempt of [
    () => social.approveAndPost(artist.id, review(post), memberActor),
    () => afterReview(approvals).approve(artist.id, post.approvalRequestId, member.email, member.id),
    () => afterReview(approvals).executeApproved(artist.id, post.approvalRequestId, member.email, { actorOperatorId: member.id }),
    () => execution.executeApproved(artist.id, post.approvalRequestId, memberActor)
  ]) await assert.rejects(attempt, (error) => error.getStatus() === 403);
  await assert.rejects(async () => execution.executeApproved(artist.id, post.approvalRequestId, ownerActor,
    await client.approvalRequest.findUniqueOrThrow({ where: { id: post.approvalRequestId } })), /explicit claimed owner approval/);
  assert.equal(adapterCalls, 0);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: post.approvalRequestId } })).status, "pending");

  let releasePublish;
  let enteredPublish;
  const entered = new Promise((resolve) => { enteredPublish = resolve; });
  const released = new Promise((resolve) => { releasePublish = resolve; });
  const acceptedReceipt = await publish();
  publish = async () => { enteredPublish(); await released; return acceptedReceipt; };
  const requested = review(post, "Owner reviewed Friday at Burlington Bar.");
  const first = social.approveAndPost(artist.id, requested, ownerActor);
  const second = social.approveAndPost(artist.id, requested, ownerActor);
  try {
    await Promise.race([entered, Promise.all([first, second]).then(() => { throw new Error("No adapter attempt occurred"); })]);
    assert.equal(adapterCalls, 1);
    const inFlight = await client.socialSendLog.findMany({ where: { postId: post.id } });
    assert.equal(inFlight.length, 1);
    assert.equal(inFlight[0].outcome, "unknown");
  } finally {
    releasePublish();
  }
  await Promise.all([first, second]);
  const posted = await execution.getPost(artist.id, post.id);
  assert.equal(posted.status, "posted");
  assert.equal(posted.targets[0].caption, requested.targets[0].caption);
  assert.equal(posted.targets[0].externalPostId, "synthetic-provider-post");
  assert.equal(adapterCalls, 1);
  assert.equal(await client.socialSendLog.count({ where: { postId: post.id } }), 1);
  assert.equal(await client.auditEvent.count({ where: { aggregateId: post.approvalRequestId, action: "approval.approved" } }), 1);
  const frozen = await client.approvalRequest.findUniqueOrThrow({ where: { id: post.approvalRequestId } });
  assert.equal(frozen.status, "executed");
  assert.equal(frozen.payload.targets[0].caption, requested.targets[0].caption);
  assert.equal((await social.approveAndPost(artist.id, requested, ownerActor)).status, "posted");
  await assert.rejects(() => social.approveAndPost(artist.id, review(post, "Changed after approval"), ownerActor), (error) => error.getStatus() === 409);
  assert.equal(adapterCalls, 1);
  assert.deepEqual((await client.approvalRequest.findUniqueOrThrow({ where: { id: post.approvalRequestId } })).payload, frozen.payload);

  const unknown = await newDrop("Burlington Bar Friday.");
  publish = async () => { throw new Error("Synthetic timeout containing synthetic-private-value"); };
  const uncertain = await social.approveAndPost(artist.id, review(unknown), ownerActor);
  assert.equal(uncertain.status, "unknown");
  assert.equal(uncertain.targets[0].status, "unknown");
  assert.equal(uncertain.approval.status, "failed");
  assert.equal(uncertain.sendLogs[0].outcome, "unknown");
  assert.doesNotMatch(JSON.stringify(uncertain), /synthetic-private-value/);
  assert.equal(adapterCalls, 2);
  assert.equal((await social.approveAndPost(artist.id, review(unknown), ownerActor)).status, "unknown");
  await assert.rejects(() => afterReview(approvals).executeApproved(artist.id, unknown.approvalRequestId, owner.email, { actorOperatorId: owner.id }), /confirm delivery/);
  assert.equal(adapterCalls, 2);
  assert.equal(await client.socialSendLog.count({ where: { postId: unknown.id } }), 1);

  const rollback = await newDrop("Original review caption.");
  const failingPrisma = { client: new Proxy(client, { get(target, key) {
    if (key !== "$transaction") return Reflect.get(target, key);
    return (operation, options) => target.$transaction(async (tx) => operation(new Proxy(tx, {
      get(transaction, delegate) {
        if (delegate !== "auditEvent") return Reflect.get(transaction, delegate);
        return { ...transaction.auditEvent, create: async (args) => {
          await transaction.auditEvent.create(args);
          if (args.data.action === "approval.approved") throw new Error("Synthetic approval audit failure");
        } };
      }
    })), options);
  } }) };
  const failingSocial = new SocialService(failingPrisma, approvals, audit, execution, captions);
  await assert.rejects(() => failingSocial.approveAndPost(artist.id, review(rollback, "Changed in rolled back transaction"), ownerActor), /Synthetic approval audit failure/);
  const rolledBack = await execution.getPost(artist.id, rollback.id);
  assert.equal(rolledBack.status, "pending_approval");
  assert.equal(rolledBack.approval.status, "pending");
  assert.equal(rolledBack.targets[0].caption, rollback.targets[0].caption);
  assert.equal(await client.auditEvent.count({ where: { aggregateId: rollback.approvalRequestId, action: "approval.approved" } }), 0);
  assert.equal(adapterCalls, 2);

  const staleReview = await newDrop("Review this exact destination.");
  await client.socialAccount.update({ where: { artistId_platform: { artistId: artist.id, platform: "facebook" } }, data: {
    externalAccountId: "different-synthetic-page"
  } });
  await assert.rejects(() => social.approveAndPost(artist.id, review(staleReview), ownerActor), (error) => error.getStatus() === 409);
  await client.socialAccount.update({ where: { artistId_platform: { artistId: artist.id, platform: "facebook" } }, data: {
    externalAccountId: "synthetic-social-page"
  } });
  adapterMode = "mock";
  await assert.rejects(() => social.approveAndPost(artist.id, review(staleReview), ownerActor), (error) => error.getStatus() === 409);
  adapterMode = "real";
  assert.equal((await execution.getPost(artist.id, staleReview.id)).approval.status, "pending");
  assert.equal(adapterCalls, 2);

  const counts = async () => Promise.all([
    client.socialPost.count({ where: { artistId: artist.id } }),
    client.socialPostTarget.count({ where: { post: { artistId: artist.id } } }),
    client.socialMediaAsset.count({ where: { artistId: artist.id } }),
    client.approvalRequest.count({ where: { artistId: artist.id } })
  ]);
  const beforeCaptionFailure = await counts();
  const captionConfig = { get: (key) => key === "OPENAI_ENABLED" ? true : undefined };
  const configuredCaptions = new SocialCaptionService(captionConfig, new SocialCaptionBudgetService(captionConfig, prisma));
  let captionCalls = 0;
  const failingCaptions = new SocialService(prisma, approvals, audit, execution, {
    draft: (input) => configuredCaptions.draft(input, {
      responses: { create: async () => { captionCalls += 1; throw new Error("Synthetic configured LLM failure"); } }
    })
  });
  await assert.rejects(() => failingCaptions.createDrop(artist.id, {
    note: "Friday at Burlington Bar.", mediaKind: "photo",
    mediaUrl: "https://example.invalid/never-persisted.jpg", platforms: ["facebook"]
  }, ownerActor), (error) => error.getStatus() === 503);
  assert.equal(captionCalls, 1, "the reserved attempt reaches the failing provider exactly once");
  assert.deepEqual(await counts(), beforeCaptionFailure);
  assert.equal(adapterCalls, 2);

  const receiptFailure = await newDrop("Receipt audit failure after provider acceptance.");
  const receiptPrisma = { client: new Proxy(client, { get(target, key) {
    if (key !== "$transaction") return Reflect.get(target, key);
    return (operation, options) => target.$transaction(async (tx) => operation(new Proxy(tx, {
      get(transaction, delegate) {
        if (delegate !== "auditEvent") return Reflect.get(transaction, delegate);
        return { ...transaction.auditEvent, create: async (args) => {
          await transaction.auditEvent.create(args);
          if (args.data.action === "social.send.logged") throw new Error("Synthetic receipt audit failure");
        } };
      }
    })), options);
  } }) };
  const receiptExecution = new SocialExecutionService(receiptPrisma, audit, config, {
    configured: () => true,
    decryptJson: () => ({ v: 1, pageId: "synthetic-social-page", pageAccessToken: "synthetic-test-credential" })
  });
  receiptExecution.adapters = execution.adapters;
  const receiptApprovals = new approvalsMod.ApprovalsService(receiptPrisma, audit,
    { resolveForArtist: async () => mockAdaptersMod.mockAdapters },
    { enqueueApprovalNotify: async () => undefined }, receiptExecution);
  const receiptSocial = new SocialService(receiptPrisma, receiptApprovals, audit, receiptExecution, captions);
  publish = async () => acceptedReceipt;
  const failedReceipt = await receiptSocial.approveAndPost(artist.id, review(receiptFailure), ownerActor);
  assert.equal(adapterCalls, 3);
  assert.equal(failedReceipt.status, "unknown");
  assert.equal(failedReceipt.targets[0].status, "unknown");
  assert.equal(failedReceipt.targets[0].externalPostId, null);
  assert.equal(failedReceipt.sendLogs.length, 1);
  assert.equal(failedReceipt.sendLogs[0].outcome, "unknown");
  assert.equal(failedReceipt.approval.status, "failed");
  assert.equal(await client.auditEvent.count({ where: { aggregateId: failedReceipt.sendLogs[0].id, action: "social.send.logged" } }), 0);
  assert.equal((await receiptSocial.approveAndPost(artist.id, review(receiptFailure), ownerActor)).targets[0].status, "unknown");
  assert.equal(adapterCalls, 3);

  const interrupted = await newDrop("Claim interrupted before the post started.");
  await client.approvalRequest.update({ where: { id: interrupted.approvalRequestId }, data: {
    status: "approved", approvedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    executionAttemptedAt: new Date(Date.now() - 2 * 60 * 60 * 1000)
  } });
  assert.equal((await execution.getPost(artist.id, interrupted.id)).status, "unknown");
  assert.equal((await social.approveAndPost(artist.id, review(interrupted), ownerActor)).status, "unknown");
  assert.equal(adapterCalls, 3);
});

test("database integration: racing media chunks cannot alter completed review media", async () => {
  const [{ SocialMediaService }, { mkdtemp, rm, appendFile }, { tmpdir }] = await Promise.all([
    load("social/social-media.service.js"), import("node:fs/promises"), import("node:os")
  ]);
  const root = await mkdtemp(join(tmpdir(), "storyboard-media-lock-"));
  try {
    const artist = await client.artist.create({ data: { name: "Stalemate", slug: `media-lock-${randomUUID()}` } });
    const values = { SOCIAL_MEDIA_DIR: root, SESSION_SECRET: "synthetic-media-secret", API_URL: "http://api.example" };
    const config = { get: (key) => values[key], getOrThrow: (key) => values[key] };
    const media = new SocialMediaService(prisma, config);
    const asset = await media.init(artist.id, { filename: "clip.mp4", mimeType: "video/mp4", byteSize: 4 });
    const attempts = await Promise.allSettled([
      media.appendChunk(artist.id, asset.id, "bytes 0-3/4", Buffer.from("abcd")),
      media.appendChunk(artist.id, asset.id, "bytes 0-3/4", Buffer.from("wxyz"))
    ]);
    assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((attempt) => attempt.status === "rejected").length, 1);
    const [completed] = await Promise.all([
      media.complete(artist.id, asset.id),
      assert.rejects(() => media.appendChunk(artist.id, asset.id, "bytes 0-3/4", Buffer.from("evil")))
    ]);
    assert.equal(completed.ready, true);
    const saved = await client.socialMediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    const bytes = await readFile(join(root, saved.storageKey));
    assert.ok(bytes.toString() === "abcd" || bytes.toString() === "wxyz");
    assert.equal(bytes.length, 4);
    await appendFile(join(root, saved.storageKey), "extra");
    await assert.rejects(() => media.complete(artist.id, asset.id), /file size does not match/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fan capture, import, unsubscribe and CSV use the band's real database rows", async () => {
  const band = await client.artist.create({ data: { name: "Test Band Fans", slug: "test-fans-band" } });
  const show = await client.bandEvent.create({ data: { artistId: band.id, type: "gig", title: "Example Hall Show" } });
  const actor = await client.operator.create({ data: { email: "fans-owner@example.com" } });
  const { FansService, fanCreate, fanImport, fanList, fanPatch, fanExport } = fansMod;
  const service = new FansService(prisma, audit);
  const context = { eventId: show.id, source: "show", consent: true };
  const fan = await service.create(band.id, fanCreate.parse({ ...context, email: " FAN@EXAMPLE.COM ", name: "Example Fan" }), actor);
  const rows = [{ email: "fan@example.com" }, { email: "second-fan@example.com" }];
  assert.deepEqual(await service.import(band.id, fanImport.parse({ ...context, rows }), actor), {
    created: 1, skippedDuplicates: 1, invalid: []
  });
  const firstPage = await service.list(band.id, fanList.parse({ q: "EXAMPLE", limit: 1 }));
  assert.ok(firstPage.nextCursor);
  const secondPage = await service.list(band.id, fanList.parse({ q: "EXAMPLE", cursor: firstPage.nextCursor, limit: 1 }));
  assert.deepEqual(new Set([...firstPage.fans, ...secondPage.fans].map((row) => row.email)), new Set(rows.map((row) => row.email)));
  await service.patch(band.id, fan.id, fanPatch.parse({ unsubscribed: true }), actor);
  assert.deepEqual((await service.list(band.id, fanList.parse({}))).fans.map((row) => row.email), ["second-fan@example.com"]);
  assert.deepEqual(await service.summary(band.id), {
    subscribed: 1, unsubscribed: 1, byShow: [{ eventId: show.id, title: show.title, count: 2 }]
  });
  const csv = await service.exportCsv(band.id, fanExport.parse({ status: "unsubscribed" }), actor);
  assert.match(csv, /"fan@example\.com","Example Fan","","show","Example Hall Show",.*"unsubscribed"/);
  assert.doesNotMatch(csv, /second-fan@example\.com/);
  await service.remove(band.id, fan.id, actor);
  const logs = await client.auditEvent.findMany({ where: { artistId: band.id, aggregateType: "Fan" } });
  assert.ok(logs.some((log) => log.action === "fan.deleted"));
  assert.doesNotMatch(JSON.stringify(logs), /@example\.com|Example Fan/);
});

test("database integration: member time off persists and drives local-date conflict warnings", async () => {
  const artist = await client.artist.create({ data: { name: "Test Band Time Off", slug: "test-band-time-off" } });
  const actor = await client.operator.create({ data: { email: "time-off@example.com" } });
  const member = await client.bandMember.create({ data: { artistId: artist.id, name: "Example Player" } });
  const event = await client.bandEvent.create({ data: {
    artistId: artist.id, title: "Example Gig", type: "gig", timezone: "America/Chicago",
    startsAt: new Date("2032-06-06T01:00:00Z")
  } });
  const operations = new operationsMod.OperationsService(prisma, audit);
  const block = await operations.addTimeOff(artist.id, {
    bandMemberId: member.id, startsOn: "2032-06-04", endsOn: "2032-06-05", note: "Example vacation"
  }, actor.email, actor.id);
  const stored = await client.memberUnavailability.findUniqueOrThrow({ where: { id: block.id } });
  assert.equal(stored.startsOn.toISOString(), "2032-06-04T00:00:00.000Z");
  const rows = await operations.timeOff(artist.id, { from: "2032-06-05", to: "2032-06-05" });
  assert.deepEqual(rows.map(({ id }) => id), [block.id]);
  const conflicts = [{ bandMemberId: member.id, memberName: member.name, startsOn: "2032-06-04", endsOn: "2032-06-05", source: "blocked_date" }];
  assert.deepEqual(await operations.eventConflicts(artist.id, event.id), conflicts);
  assert.deepEqual((await operations.events(artist.id))[0].conflicts, conflicts);
  assert.deepEqual((await operations.eventDayOf(artist.id, event.id)).conflicts, conflicts);
  await operations.removeTimeOff(artist.id, block.id, actor.email, actor.id);
  assert.deepEqual(await operations.eventConflicts(artist.id, event.id), []);
  const entries = await client.auditEvent.findMany({ where: { artistId: artist.id, aggregateId: block.id } });
  assert.deepEqual(entries.map(({ action }) => action).sort(), ["member.unavailability_added", "member.unavailability_removed"]);
  assert.ok(entries.every(({ metadata }) => !JSON.stringify(metadata).includes("Example vacation")));

  const rule = await operations.addTimeOffRule(artist.id, {
    bandMemberId: member.id, frequency: "weekly", weekday: 6, startsOn: "2032-01-01"
  }, actor.email, actor.id);
  const recurring = [{ bandMemberId: member.id, memberName: member.name, startsOn: "2032-06-05", endsOn: "2032-06-05",
    source: "time_off", recurring: true, summary: "Every Saturday" }];
  const otherDay = await client.bandEvent.create({ data: {
    artistId: artist.id, title: "Example Sunday Show", type: "gig", timezone: "America/Chicago", startsAt: new Date("2032-06-06T23:00:00Z")
  } });
  assert.deepEqual(await operations.eventConflicts(artist.id, event.id), recurring);
  assert.deepEqual(await operations.eventConflicts(artist.id, otherDay.id), []);
  assert.deepEqual((await operations.events(artist.id))[0].conflicts, recurring);
  assert.deepEqual((await operations.eventDayOf(artist.id, event.id)).conflicts, recurring);
  await operations.removeTimeOffRule(artist.id, rule.id, actor.email, actor.id);
  assert.deepEqual(await operations.eventConflicts(artist.id, event.id), []);
});

test("database integration: band files round-trip and delete from disk", async (t) => {
  const { BandAssetsService } = await load("assets/band-assets.service.js");
  const root = await mkdtemp(join(tmpdir(), "storyboard-band-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const band = await client.artist.create({ data: { name: "Test Band Files", slug: "test-band-files" } });
  const actor = await client.operator.create({ data: { email: "files-owner@example.com" } });
  const service = new BandAssetsService(prisma, { get: () => root }, audit);
  // Fictional 1×1 PNG.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC", "base64");
  const file = await service.upload(band.id, { kind: "logo", title: "Example logo", filename: "logo.png" }, png, "image/png", actor);
  assert.deepEqual(await service.list(band.id, "logo"), [file]);
  assert.equal("storageKey" in file, false);
  const patched = await service.patch(band.id, file.id, { title: "Example updated logo" }, actor);
  assert.equal(patched.title, "Example updated logo");
  assert.equal("storageKey" in patched, false);
  const download = await service.download(band.id, file.id, false);
  const chunks = [];
  for await (const chunk of download.stream) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), png);
  await service.remove(band.id, file.id, actor);
  assert.deepEqual(await service.list(band.id), []);
  await assert.rejects(readFile(join(root, band.id, file.id)), { code: "ENOENT" });
});

test("private calendar feed uses a bearer URL without a session and stops after revocation", async () => {
  const { CalendarFeedService } = await load("calendar-feed/calendar-feed.service.js");
  const { CalendarFeedPublicController } = await load("calendar-feed/calendar-feed.controller.js");
  const { CalendarFeedRateLimiter } = await load("calendar-feed/feed-rate-limit.js");
  const { ConfigService } = await import("@nestjs/config");
  const artist = await client.artist.create({ data: { name: "Test Feed Band", slug: "test-feed-band" } });
  const operator = await client.operator.create({ data: { email: "feed-viewer@example.com" } });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "viewer" } });
  await client.bandEvent.create({ data: {
    artistId: artist.id, type: "rehearsal", title: "Test Feed Rehearsal", startsAt: new Date(), locationName: "Example Studio"
  } });
  const feed = new CalendarFeedService(prisma, audit, new ConfigService({ API_URL: "https://example.com" }));
  const { url } = await feed.rotate(operator, artist.id);
  const path = new URL(url).pathname;
  const module = await Test.createTestingModule({
    controllers: [CalendarFeedPublicController],
    providers: [{ provide: CalendarFeedService, useValue: feed }, CalendarFeedRateLimiter]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter());
  try {
    await app.init();
    const response = await app.inject({ method: "GET", url: path });
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /BEGIN:VCALENDAR.*SUMMARY:Test Feed Rehearsal/s);
    await feed.revoke(operator, artist.id);
    assert.equal((await app.inject({ method: "GET", url: path })).statusCode, 404);
  } finally {
    await app.close();
  }
});

test("database integration: rehearsal warnings, invitations and member RSVP", async () => {
  const { RehearsalsController, EventsController } = await load("operations/operations.controller.js");
  const artist = await client.artist.create({ data: { name: "Test Rehearsal Band", slug: "test-rehearsal-band" } });
  const op = await client.operator.create({ data: { email: "rehearsal-owner@example.com" } });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: op.id, role: "owner" } });
  const member = await client.bandMember.create({ data: { artistId: artist.id, linkedOperatorId: op.id, name: "Example Player" } });
  await client.bandMember.createMany({ data: [
    { artistId: artist.id, name: "Example Bassist" }, { artistId: artist.id, name: "Example Former Player", active: false }
  ] });
  const operations = new operationsMod.OperationsService(prisma, audit);
  const deps = [operations, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma)];
  const rehearsals = new RehearsalsController(...deps);
  const events = new EventsController(...deps);
  const req = { storyboardSession: { currentArtistId: artist.id } };
  const query = { from: "2042-06-05", to: "2042-06-06" };
  const slot = { startsAt: "2042-06-06T04:30:00Z", endsAt: "2042-06-06T06:30:00Z", timezone: "America/Chicago" };
  await events.create({ type: "gig", title: "Example Gig", startsAt: "2042-06-06T05:30:00Z" }, op, req);
  await operations.addTimeOff(artist.id, { bandMemberId: member.id, startsOn: query.to, endsOn: query.to }, op.email, op.id);
  const bassist = await client.bandMember.findFirstOrThrow({ where: { artistId: artist.id, name: "Example Bassist" } });
  await operations.addTimeOffRule(artist.id, {
    bandMemberId: bassist.id, frequency: "monthly", dayOfMonth: 6, startsOn: query.to, untilOn: query.to
  }, op.email, op.id);
  const preview = await rehearsals.preview(slot, op, req);
  assert.deepEqual(preview.map(({ source }) => source), ["blocked_date", "time_off", "event_overlap"]);
  assert.deepEqual(await rehearsals.list(query, op, req), []);
  const { event, conflicts } = await rehearsals.create({ ...slot, notes: "Example notes" }, op, req);
  assert.deepEqual(conflicts, preview);
  assert.equal(event.participants.length, 2);
  assert.ok(event.participants.every(({ response }) => response === "unknown"));
  await events.myAvailability(event.id, { bandMemberId: member.id, response: "available" }, op, req);
  const [row] = await rehearsals.list(query, op, req);
  assert.deepEqual(row.rsvp, { available: 1, unavailable: 0, tentative: 0, unknown: 1 });
  assert.equal(row.myResponse, "available");
  assert.equal(row.notes, "Example notes");
  assert.deepEqual(row.conflicts, preview);
});

test("database integration: booking conflicts are shown and can be acknowledged when confirming a gig", async () => {
  const artist = await client.artist.create({ data: { name: "Test Band Booking", slug: "test-band-booking-conflicts" } });
  const artistId = artist.id;
  const date = "2032-06-05";
  const gig = await client.bandEvent.create({ data: {
    artistId, type: "gig", status: "confirmed", title: "Example Hall show",
    startsAt: new Date("2032-06-06T01:00Z"), timezone: "America/Chicago"
  } });
  const member = await client.bandMember.create({ data: { artistId, name: "Example Player" } });
  await client.memberUnavailabilityRule.create({ data: {
    artistId, bandMemberId: member.id, frequency: "weekly", weekday: 6, startsOn: new Date(date), note: "Example private note"
  } });
  const booking = new bookingMod.BookingOpportunitiesService(prisma, audit);
  const opportunity = await booking.create(artistId, { title: "Example Room", targetDate: `${date}T12:00:00Z` });
  const expected = { date, conflicts: [
    { kind: "show", label: "Example Hall show", href: `/operations/events/${gig.id}` },
    { kind: "time_off", label: "Example Player away", href: "/calendar" }
  ] };
  assert.deepEqual(await booking.conflicts(artistId, opportunity.id), expected);
  assert.deepEqual(await booking.batchConflicts(artistId, [opportunity.id]), { [opportunity.id]: expected });
  const confirmation = { stage: "confirmed", expectedUpdatedAt: opportunity.updatedAt.toISOString() };
  await assert.rejects(booking.updateStage(artistId, opportunity.id, confirmation), /Example Hall show · Example Player away/);
  assert.equal(await client.bandEvent.count({ where: { artistId, opportunityId: opportunity.id } }), 0);
  const saved = await booking.updateStage(artistId, opportunity.id, { ...confirmation, acknowledgeConflicts: true });
  assert.equal(saved.stage, "confirmed");
  const linked = await client.bandEvent.findFirstOrThrow({ where: { artistId, opportunityId: opportunity.id } });
  assert.equal(linked.status, "confirmed");
  assert.deepEqual(linked.startsAt, opportunity.targetDate);
  assert.deepEqual(await booking.conflicts(artistId, opportunity.id), expected);
});

test("database integration: venue research ranks by fit with band-local contact and pitch signals", async () => {
  const { VenuesService } = await load("venues/venues.service.js");
  const artist = await client.artist.create({ data: { name: "Test Band", slug: "test-venue-research" } });
  const foreign = await client.artist.create({ data: { name: "Test Other Band", slug: "test-venue-research-other" } });
  const artistId = artist.id;
  await client.artistBookingProfile.create({
    data: { artistId, homeRegion: "Example State", targetCapacityMin: 150, targetCapacityMax: 300 }
  });
  const base = { artistId, city: "Example City", region: "Example State", capacity: 250 };
  const hall = await client.venue.create({ data: { ...base, name: "Example Hall", fitScore: 1 } });
  const room = await client.venue.create({ data: { ...base, name: "Example Room", fitScore: 9 } });
  await client.contact.createMany({ data: [
    { artistId, venueId: hall.id, fullName: "Test Booker", email: "booking@example.com" },
    { artistId: foreign.id, venueId: room.id, fullName: "Test Other Booker", email: "other@example.com" }
  ] });
  const prospect = await client.bookingProspect.create({
    data: { artistId, venueId: hall.id, name: hall.name, city: hall.city, kind: "venue" }
  });
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "Example Campaign", subjectTemplate: "Example subject", bodyTemplate: "Example body" }
  });
  await client.bookingCampaignRecipient.create({
    data: { campaignId: campaign.id, prospectId: prospect.id, status: "replied", updatedAt: new Date("2026-11-02Z") }
  });
  await client.bookingAgentAction.create({
    data: {
      artistId, kind: "first_pitch", venueKey: hall.id, status: "sent", decision: "send", reasons: [],
      targetEmail: "booking@example.com", subject: "Example subject", body: "Example body",
      idempotencyKey: "example-first-pitch", updatedAt: new Date("2026-11-03Z")
    }
  });
  const [strong, possible] = await new VenuesService(prisma, audit).research(artistId);
  assert.equal(strong.id, hall.id);
  assert.equal(strong.level, "strong");
  assert.ok(strong.reasons.some(({ text }) => text === "Pitched Nov 3"));
  assert.equal(strong.nextStep.label, "Follow up");
  assert.equal(possible.id, room.id);
  assert.equal(possible.nextStep.label, "Add a booking contact");
  assert.doesNotMatch(JSON.stringify([strong, possible]), /@example\.com/);
});

test("database integration: rehearsal suggestions skip weekly time off and booked evenings", async () => {
  const { RehearsalsController } = await load("operations/operations.controller.js");
  const artist = await client.artist.create({ data: { name: "Test Suggestion Band", slug: "test-suggestion-band" } });
  const op = await client.operator.create({ data: { email: "suggestion-owner@example.com" } });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: op.id, role: "owner" } });
  const member = await client.bandMember.create({ data: { artistId: artist.id, name: "Example Player" } });
  const operations = new operationsMod.OperationsService(prisma, audit);
  const rehearsals = new RehearsalsController(operations, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
  const req = { storyboardSession: { currentArtistId: artist.id } };
  const from = "2042-06-05", to = "2042-06-08";
  await operations.addTimeOffRule(artist.id, {
    bandMemberId: member.id, frequency: "weekly", weekday: new Date(from).getUTCDay(), startsOn: from, note: "Example note"
  }, op.email, op.id);
  await client.bandEvent.create({ data: {
    artistId: artist.id, type: "gig", status: "confirmed", title: "Example Gig",
    startsAt: new Date("2042-06-06T23:30:00Z")
  } });
  const result = await rehearsals.suggestions({ from, to, startTime: "19:00", timezone: "America/Chicago" }, op, req);
  assert.deepEqual(result.skipped, { away: 1, busy: 1 });
  assert.deepEqual(result.suggestions.map(({ date }) => date), ["2042-06-07", "2042-06-08"]);
  assert.equal(await client.bandEvent.count({ where: { artistId: artist.id } }), 1);
});

test("database integration: new agent pitch approvals keep the linked opportunity, open nights, and EPK facts", async () => {
  const { BookingAgentService } = await load("booking-agent/booking-agent.service.js");
  const { SimulatedMailbox } = await load("booking-agent/simulated-mailbox.js");
  const artist = await client.artist.create({ data: { name: "Test Band", slug: "test-pitch-open-nights" } });
  const artistId = artist.id;
  const profiles = new profilesMod.BookingProfilesService(prisma, audit);
  const { profile } = await profiles.put(artistId, {
    homeCity: "Example City", genres: ["indie rock"], preferredShowDays: [4, 5, 6], typicalDraw: 150,
    bookingPitch: "We'd love to play your room.", targetCapacityMin: 100, targetCapacityMax: 250,
    liveVideoUrl: "https://example.test/live"
  });
  assert.deepEqual(profile.preferredShowDays, [4, 5, 6]);
  assert.equal(profile.typicalDraw, 150);
  await client.managerSettings.create({ data: { artistId, timezone: "America/Chicago" } });
  await client.bookingAgentSettings.create({
    data: { artistId, enabled: true, killSwitchEngaged: false, autonomyLevel: "approve_each" }
  });
  const player = await client.bandMember.create({ data: { artistId, name: "Example Player" } });
  await client.memberUnavailabilityRule.create({ data: {
    artistId, bandMemberId: player.id, frequency: "weekly", weekday: 6, startsOn: new Date("2026-12-01")
  } });
  await client.bandEvent.create({ data: {
    artistId, type: "gig", title: "Example Show", startsAt: new Date("2026-12-12T02:00:00Z")
  } });
  const contact = await client.contact.create({ data: { artistId, fullName: "Example Booker", email: "booker@example.test" } });
  const opportunity = await client.bookingOpportunity.create({
    data: { artistId, title: "Example Hall booking", stage: "outreach" }
  });
  const prospect = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", status: "qualified", name: "Example Hall", city: "Example City",
    contactId: contact.id, opportunityId: opportunity.id
  } });
  const approvals = new approvalsMod.ApprovalsService(prisma, audit,
    { resolveForArtist: async () => mockAdaptersMod.mockAdapters }, { enqueueApprovalNotify: async () => undefined });
  const mailbox = new SimulatedMailbox();
  const agent = new BookingAgentService(prisma, audit, {}, approvals, mailbox);
  const { actions } = await agent.tick(artistId, { now: new Date("2026-12-09T18:00:00Z") });
  assert.deepEqual(actions.map(({ status }) => status), ["approval_requested"]);
  const approval = await client.approvalRequest.findFirstOrThrow({ where: { artistId, status: "pending" } });
  assert.equal(approval.actionType, "outbound_email_batch");
  const { recipientId } = approval.payload.campaign.recipients[0];
  assert.equal(actions[0].recipientId, recipientId);
  const recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: recipientId } });
  assert.equal(recipient.opportunityId, opportunity.id);
  assert.equal(recipient.status, "approval_requested");
  const { body } = approval.payload.drafts[0].message;
  assert.match(body, /Open dates we can offer: Thu, Dec 10; Thu, Dec 17; Fri, Dec 18/);
  assert.doesNotMatch(body, /Fri, Dec 11|Sat, Dec 12|Sat, Dec 19/);
  assert.match(body, /We play indie rock, are based in Example City, and typically draw around 150 people\./);
  assert.match(body, /https:\/\/example\.test\/live/);
  assert.deepEqual(mailbox.messagesFor(contact.email), []);

  const campaigns = new campaignsMod.BookingCampaignsService(prisma, audit, profiles, approvals);
  const campaign = await campaigns.create(artistId, {
    name: "Example Pitch", subjectTemplate: "Booking — {{artistName}}",
    bodyTemplate: "{{bandFacts}}\n\n{{openDates}}\n\nEPK: {{pressKitUrl}}.\n{{liveVideoUrl}}"
  });
  await campaigns.addRecipient(artistId, campaign.id, { prospectId: prospect.id });
  const prepared = await campaigns.prepareApproval(artistId, campaign.id, {}, "Example Operator");
  assert.equal(prepared.approval.actionType, "outbound_email_batch");
  assert.match(prepared.previews[0].body, /typically draw around 150 people/);
  assert.match(prepared.previews[0].body, /Open dates we can offer/);
  assert.doesNotMatch(prepared.previews[0].body, /EPK:|{{pressKitUrl}}/);
  await profiles.put(artistId, { preferredShowDays: [], typicalDraw: 200 });
  const reused = await campaigns.prepareApproval(artistId, campaign.id, {}, "Example Operator");
  assert.equal(reused.reused, true);
  assert.deepEqual(reused.approval.payload, prepared.approval.payload);
});

test("database integration: Booked it confirms once, creates advance tasks, and stops venue follow-ups", async () => {
  const { BookingOpportunitiesController } = await load("booking/booking-opportunities.controller.js");
  const artist = (slug) => client.artist.create({ data: { name: "Test Band", slug } });
  const [own, other] = await Promise.all([artist("test-booked"), artist("example-booked")]);
  const createOperator = (email) => client.operator.create({ data: { email } });
  const [member, viewer] = await Promise.all([createOperator("manager@example.com"), createOperator("viewer@example.com")]);
  const artistId = own.id;
  await client.artistMembership.createMany({ data: [
    { artistId, operatorId: member.id, role: "member" },
    { artistId, operatorId: viewer.id, role: "viewer" }
  ] });
  const venue = await client.venue.create({
    data: { artistId, name: "Example Hall", city: "Example City", programmingMonths: [2], nextContactAt: new Date("2030-01-15") }
  });
  const opportunity = (bandId, venueId) => client.bookingOpportunity.create({
    data: { artistId: bandId, venueId, title: "Example Hall pitch", stage: "outreach" }
  });
  const [pitch, competing, foreign] = await Promise.all([
    opportunity(artistId, venue.id), opportunity(artistId, venue.id), opportunity(other.id, null)
  ]);
  const prospect = await client.bookingProspect.create({
    data: { artistId, venueId: venue.id, opportunityId: pitch.id, kind: "venue", name: venue.name, city: venue.city }
  });
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "Example pitches", subjectTemplate: "Example subject", bodyTemplate: "Example body" }
  });
  const recipient = await client.bookingCampaignRecipient.create({
    data: { campaignId: campaign.id, prospectId: prospect.id, status: "sent", followUpDueAt: venue.nextContactAt }
  });
  const controller = new BookingOpportunitiesController(new bookingMod.BookingOpportunitiesService(prisma, audit),
    new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
  const confirm = (id, operator = member, date = "2030-02-15") => controller.booked(id, {
    date, feeMinor: 25000, currency: "USD", loadInTime: "16:30", setLengthMinutes: 45, notes: "Example advance notes"
  }, operator, { storyboardSession: { currentArtistId: other.id } }, artistId);
  const status = (code) => (error) => error.getStatus() === code;

  await assert.rejects(() => confirm(pitch.id, viewer), status(403));
  await assert.rejects(() => confirm(foreign.id), status(404));
  const result = await confirm(pitch.id);
  assert.equal(result.opportunity.stage, "confirmed");
  assert.equal(result.event.status, "confirmed");
  assert.equal(result.event.startsAt, null);
  assert.equal(result.event.endsAt, null);
  assert.equal(result.event.guaranteeMinor, 25000);
  assert.equal(result.event.loadInAt.toISOString(), "2030-02-15T16:30:00.000Z");
  assert.match(result.event.productionNotes, /Set length: 45 minutes/);
  assert.equal(result.tasks.length, 6);
  assert.deepEqual(result.tasks.map(({ dueAt }) => dueAt.toISOString().slice(0, 10)),
    ["2030-02-01", "2030-02-01", "2030-02-08", "2030-02-10", "2030-02-14", "2030-02-16"]);
  assert.equal(await client.task.count({ where: { artistId, opportunityId: pitch.id, eventId: result.event.id } }), 6);
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: venue.id } })).nextContactAt, null);
  assert.ok((await client.bookingProspect.findUniqueOrThrow({ where: { id: prospect.id } })).convertedAt);
  assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: recipient.id } })).status, "booked");

  await assert.rejects(() => confirm(competing.id), status(409));
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: competing.id } })).stage, "outreach");
  const repeat = await confirm(pitch.id, member, "2030-03-01");
  assert.deepEqual(repeat, result);
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 1);
  assert.equal(await client.task.count({ where: { artistId } }), 6);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "booking.stage_changed" } }), 1);
});
