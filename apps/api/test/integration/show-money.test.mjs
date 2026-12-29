import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import cookie from "@fastify/cookie";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const root = join(dir, "..", "..", "..", "..");
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [
  { createPrismaClient }, { AuditService }, { AuthService }, { SESSION_COOKIE_NAME, signSessionPayload }, { SignupPolicyService },
  { PrismaService }, { MembershipService }, { RolePolicyService }, { OperationsService }, { ExpensesController },
  { ShowMoneyController }, { ShowMoneyService }, { SettlementSheetService }, { moneyOverdueRows },
  { ApprovalsService }, { BookingCampaignsService }, { BookingProfilesService }, { BookingFollowUpsService },
  { OperationalIntelligenceService }, { BookingNextActionsService }, { OfferCoachService }, { ManagerTodayService }, { ReplyTriageService }, mockMod, { AskStoryBoardService }
] = await Promise.all([
  load("lib/prisma.js"), load("audit/audit.service.js"), load("auth/auth.service.js"), load("auth/session-cookie.js"), load("auth/signup-policy.service.js"),
  load("prisma/prisma.service.js"), load("auth/membership.service.js"), load("auth/role-policy.service.js"), load("operations/operations.service.js"), load("operations/operations.controller.js"),
  load("operations/show-money.controller.js"), load("operations/show-money.service.js"), load("operations/settlement-sheet.service.js"), load("operations/show-money-data.js"),
  load("approvals/approvals.service.js"), load("booking/booking-campaigns.service.js"), load("booking/booking-profiles.service.js"), load("booking/booking-follow-ups.service.js"),
  load("operational-intelligence/operational-intelligence.service.js"), load("booking/booking-next-actions.service.js"), load("booking/offer-coach.service.js"), load("manager-today/manager-today.service.js"), load("booking/reply-triage.service.js"), load("integrations/adapters/mock/mock-adapters.js"), load("manager/ask-storyboard.service.js")
]);

const client = createPrismaClient();
const prisma = { client };
const audit = new AuditService(prisma);
const sheets = new SettlementSheetService(prisma, audit);
const money = new ShowMoneyService(prisma, audit);
const created = { artists: [], operators: [] };
after(async () => {
  await client.settlement.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const DAY = 86_400_000;
const now = new Date();
const daysFromNow = (days) => new Date(Date.parse(`${now.toISOString().slice(0, 10)}T12:00:00.000Z`) + days * DAY);

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.test` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return row;
}

async function band(label, { startsAt = daysFromNow(20) } = {}) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-money-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  const owner = await operator(artist.id, "owner");
  const members = [];
  for (const name of ["Avery Example", "Blake Example"]) {
    members.push(await client.bandMember.create({ data: { artistId: artist.id, name } }));
  }
  const event = await client.bandEvent.create({ data: { artistId: artist.id, type: "gig", status: "confirmed", title: `Example ${label} show`, startsAt } });
  return { artist, owner, members, event };
}

/** Send, approval and billing tables that money work must leave alone. */
async function outbound(artistId) {
  return Promise.all([
    client.approvalRequest.count({ where: { artistId } }),
    client.workflowNotification.count({ where: { artistId } }),
    client.bookingCampaignDelivery.count({ where: { artistId } }),
    client.socialSendLog.count({ where: { artistId } }),
    client.telegramUrgentDedupe.count({ where: { artistId } }),
    client.invoice.count({ where: { artistId } }),
    client.paymentRecord.count({ where: { invoice: { artistId } } })
  ]);
}

async function http(t) {
  const sessionSecret = randomUUID();
  const config = { get: () => undefined, getOrThrow: () => sessionSecret };
  const signupPolicy = new SignupPolicyService(config, prisma);
  const auth = new AuthService(config, prisma, signupPolicy);
  // No mail, chat, payment or approval provider is registered: the money
  // controller could not even be constructed if it asked for one.
  const module = await Test.createTestingModule({
    controllers: [ShowMoneyController, ExpensesController],
    providers: [
      { provide: AuthService, useValue: auth },
      { provide: SignupPolicyService, useValue: signupPolicy },
      { provide: PrismaService, useValue: prisma },
      { provide: MembershipService, useValue: new MembershipService(prisma) },
      { provide: RolePolicyService, useValue: new RolePolicyService(prisma) },
      { provide: ShowMoneyService, useValue: money },
      { provide: OperationsService, useValue: new OperationsService(prisma, audit, {}) }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  t.after(() => app.close());
  await app.register(cookie);
  await app.init();
  return (operatorId, artistId, header) => async (method, url, payload) => {
    const session = auth.newSessionPayload(operatorId, artistId);
    const response = await app.inject({
      method, url, ...(payload ? { payload } : {}),
      headers: { cookie: `${SESSION_COOKIE_NAME}=${signSessionPayload(session, sessionSecret)}`, ...(header ? { "x-artist-id": header } : {}) }
    });
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
}

function todayService() {
  const registry = { resolveForArtist: async () => mockMod.mockAdapters, artistHasGoogleConnection: async () => false };
  const approvals = new ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const campaigns = new BookingCampaignsService(prisma, audit, new BookingProfilesService(prisma, audit), approvals);
  return new ManagerTodayService(
    prisma,
    new OperationalIntelligenceService(prisma, {}, { get: () => undefined }),
    new BookingFollowUpsService(prisma, approvals),
    campaigns,
    new BookingNextActionsService(prisma, new OfferCoachService(prisma, {})),
    new ReplyTriageService(prisma, approvals, registry),
    new OperationsService(prisma, audit, approvals)
  );
}

test("the migration re-applies over existing shows and settlements without changing them", async () => {
  const ctx = await band("migration", { startsAt: daysFromNow(-200) });
  const artistId = ctx.artist.id;
  await client.bandEvent.update({ where: { id: ctx.event.id }, data: { guaranteeMinor: 30000, depositMinor: 5000 } });
  await sheets.save(artistId, ctx.event.id, { deal: { type: "guarantee", guaranteeMinor: 30000 }, splits: [{ bandMemberId: ctx.members[0].id, basisPoints: 10000 }] }, { actorLabel: ctx.owner.email, actorOperatorId: ctx.owner.id });
  const read = async () => ({
    event: await client.bandEvent.findUnique({ where: { id: ctx.event.id } }),
    settlement: await client.settlement.findUnique({ where: { eventId: ctx.event.id }, include: { splits: true } }),
    sheet: await sheets.sheet(artistId, ctx.event.id)
  });
  const before = await read();
  const sql = readFileSync(join(root, "prisma/migrations/20261214120000_show_money_v1/migration.sql"), "utf8");
  for (const statement of sql.split(";").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
    await client.$executeRawUnsafe(statement);
  }
  const after_ = await read();
  assert.deepEqual(after_, before);
  for (const column of ["dealType", "doorSplitBasisPoints", "expectedDoorGrossMinor", "bonusMinor", "agentCommissionBasisPoints", "merchHouseCutBasisPoints", "depositReceivedMinor", "depositReceivedAt", "balanceReceivedMinor", "balanceReceivedAt"]) {
    assert.equal(after_.event[column], null, column);
  }
  assert.doesNotMatch(sql, /\b(DROP|UPDATE|DELETE|NOT NULL|DEFAULT)\b/);
});

test("deal, expense, profit, shares, invoice draft and rollup over HTTP, with nothing sent", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("money code called fetch"); });
  const as = await http(t);
  const ctx = await band("crud");
  const artistId = ctx.artist.id;
  const call = as(ctx.owner.id, artistId);
  const month = ctx.event.startsAt.toISOString().slice(0, 7);
  const before = await outbound(artistId);

  const empty = await call("GET", `/show-money/${ctx.event.id}`);
  assert.equal(empty.status, 200);
  assert.deepEqual([empty.body.summary.basis, empty.body.summary.profitMinor, empty.body.summary.missing], ["incomplete", null, ["deal_type"]]);

  const saved = await call("PATCH", `/show-money/${ctx.event.id}`, {
    expectedUpdatedAt: empty.body.event.updatedAt, dealType: "guarantee_vs_door", guaranteeMinor: 50000, expectedDoorGrossMinor: 90000,
    doorSplitBasisPoints: 7000, agentCommissionBasisPoints: 1000, depositMinor: 25000, depositDueAt: daysFromNow(3).toISOString()
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.summary.dealGrossMinor, 63000);
  const stale = await call("PATCH", `/show-money/${ctx.event.id}`, { expectedUpdatedAt: empty.body.event.updatedAt, bonusMinor: 1 });
  assert.equal(stale.status, 409);

  const expense = await call("POST", "/expenses", { eventId: ctx.event.id, category: "gas", description: "Example fuel", amountMinor: 4001, currency: "USD", incurredAt: now.toISOString() });
  assert.equal(expense.status, 201, JSON.stringify(expense.body));

  const view = (await call("GET", `/show-money/${ctx.event.id}`)).body;
  assert.equal(view.summary.profitMinor, 63000 - 4001 - 6300);
  assert.equal(view.summary.expensesByCategory.gas, 4001);
  assert.deepEqual(view.payouts.payouts.map((row) => row.amountMinor), [26349, 26350]);

  const shares = await call("PUT", "/show-money/member-shares", { shares: [{ bandMemberId: ctx.members[0].id, basisPoints: 6000 }, { bandMemberId: ctx.members[1].id, basisPoints: 4000 }] });
  assert.equal(shares.status, 200, JSON.stringify(shares.body));
  const shared = (await call("GET", `/show-money/${ctx.event.id}`)).body;
  assert.equal(shared.payouts.source, "member_defaults");
  assert.equal(shared.payouts.payouts.reduce((sum, row) => sum + row.amountMinor, 0), shared.summary.profitMinor);

  const draft = await call("GET", `/show-money/${ctx.event.id}/invoice-draft`);
  assert.equal(draft.status, 200);
  assert.deepEqual([draft.body.draft, draft.body.totalMinor], [true, 63000]);
  assert.equal((await call("GET", `/show-money/${ctx.event.id}/invoice-draft?kind=deposit_request`)).body.totalMinor, 25000);

  const rollup = await call("GET", `/show-money/rollup?month=${month}`);
  assert.equal(rollup.status, 200);
  // The show is 20 days out, so it is listed but not in month-to-date.
  assert.deepEqual([rollup.body.profitMinor, rollup.body.upcomingCount, rollup.body.shows.map((show) => [show.eventId, show.profitMinor])], [0, 1, [[ctx.event.id, view.summary.profitMinor]]]);

  assert.deepEqual(await outbound(artistId), before);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "event.money_updated" } }), 1);
});

test("another band cannot read, change, draft or total this band's money, and viewers cannot write", async (t) => {
  const as = await http(t);
  const a = await band("iso-a");
  const b = await band("iso-b");
  await client.bandEvent.update({ where: { id: a.event.id }, data: { dealType: "guarantee", guaranteeMinor: 70000 } });
  const event = await client.bandEvent.findUniqueOrThrow({ where: { id: a.event.id } });
  const outsider = as(b.owner.id, b.artist.id);
  const change = { expectedUpdatedAt: event.updatedAt.toISOString(), guaranteeMinor: 1 };
  assert.equal((await outsider("GET", `/show-money/${a.event.id}`)).status, 404);
  assert.equal((await outsider("PATCH", `/show-money/${a.event.id}`, change)).status, 404);
  assert.equal((await outsider("GET", `/show-money/${a.event.id}/invoice-draft`)).status, 404);
  const month = a.event.startsAt.toISOString().slice(0, 7);
  const rollup = (await outsider("GET", `/show-money/rollup?month=${month}`)).body;
  assert.ok(!rollup.shows.some((show) => show.eventId === a.event.id));
  assert.equal(rollup.profitMinor, 0);

  const spoof = as(b.owner.id, b.artist.id, a.artist.id);
  assert.equal((await spoof("GET", `/show-money/${a.event.id}`)).status, 403);
  assert.equal((await spoof("GET", `/show-money/rollup?month=${month}`)).status, 403);
  const shareSteal = await outsider("PUT", "/show-money/member-shares", { shares: [{ bandMemberId: a.members[0].id, basisPoints: 10000 }] });
  assert.equal(shareSteal.status, 400);
  assert.equal((await client.bandMember.findUniqueOrThrow({ where: { id: a.members[0].id } })).defaultSplitBasisPoints, null);

  const viewer = await operator(a.artist.id, "viewer");
  const readOnly = as(viewer.id, a.artist.id);
  // Per-show profit, payouts and expenses are for band members, like the rollup.
  assert.equal((await readOnly("GET", `/show-money/${a.event.id}`)).status, 403);
  assert.equal((await readOnly("GET", `/show-money/rollup?month=${month}`)).status, 403);
  const member = await operator(a.artist.id, "member");
  assert.equal((await as(member.id, a.artist.id)("GET", `/show-money/${a.event.id}`)).status, 200);
  assert.equal((await readOnly("PATCH", `/show-money/${a.event.id}`, change)).status, 403);
  assert.equal((await readOnly("GET", `/show-money/${a.event.id}/invoice-draft`)).status, 403);
  assert.equal((await client.bandEvent.findUniqueOrThrow({ where: { id: a.event.id } })).guaranteeMinor, 70000);
});

test("an overdue deposit reaches only its own band's Today and clears once recorded", async () => {
  const a = await band("today-a");
  const b = await band("today-b");
  const artistId = a.artist.id;
  const deal = await client.dealOffer.create({ data: { artistId, eventId: a.event.id, title: "Example offer", status: "accepted", offerAmountMinor: 50000, currency: "USD", acceptedAt: now } });
  const task = await client.task.create({ data: { artistId, eventId: a.event.id, title: "Check the deposit arrived", sourceKey: `deal-flow:${deal.id}:deposit`, dueAt: daysFromNow(-2) } });
  await client.bandEvent.update({ where: { id: a.event.id }, data: { dealType: "guarantee", depositMinor: 25000, depositDueAt: daysFromNow(-2) } });
  // Band B's deposit is not due yet.
  await client.bandEvent.update({ where: { id: b.event.id }, data: { depositMinor: 25000, depositDueAt: daysFromNow(5) } });
  const today = todayService();
  const key = `money_overdue:deposit:${a.event.id}`;
  const before = await outbound(artistId);

  const itemsA = (await today.today(artistId, now)).items;
  assert.equal(itemsA.filter((item) => item.key === key).length, 1);
  const itemsB = (await today.today(b.artist.id, now)).items;
  assert.ok(!itemsB.some((item) => item.kind === "money_overdue"), "a future deposit and another band's deposit stay off");
  assert.deepEqual((await moneyOverdueRows(client, b.artist.id, now)).map((row) => row.eventId), []);

  const event = await client.bandEvent.findUniqueOrThrow({ where: { id: a.event.id } });
  await money.patch(artistId, a.event.id, { expectedUpdatedAt: event.updatedAt.toISOString(), depositReceivedMinor: 25000, depositReceivedAt: now.toISOString() }, { actorLabel: a.owner.email, actorOperatorId: a.owner.id });
  assert.ok(!(await today.today(artistId, now)).items.some((item) => item.key === key));
  assert.equal((await client.task.findUniqueOrThrow({ where: { id: task.id } })).status, "done");
  assert.deepEqual(await outbound(artistId), before);
});

/** A booked show with an accepted deal whose deposit was due two days ago. */
async function lateDeposit(label, { depositMinor = 25000, taskStatus = "todo" } = {}) {
  const ctx = await band(label);
  const artistId = ctx.artist.id;
  const deal = await client.dealOffer.create({ data: { artistId, eventId: ctx.event.id, title: "Example offer", status: "accepted", offerAmountMinor: 50000, currency: "USD", acceptedAt: now } });
  const task = await client.task.create({ data: { artistId, eventId: ctx.event.id, title: "Check the deposit arrived", status: taskStatus, sourceKey: `deal-flow:${deal.id}:deposit`, dueAt: daysFromNow(-2) } });
  await client.bandEvent.update({ where: { id: ctx.event.id }, data: { dealType: "guarantee", depositMinor, depositDueAt: daysFromNow(-2) } });
  const record = async (depositReceivedMinor) => {
    const event = await client.bandEvent.findUniqueOrThrow({ where: { id: ctx.event.id } });
    return money.patch(artistId, ctx.event.id, {
      expectedUpdatedAt: event.updatedAt.toISOString(), depositReceivedMinor,
      depositReceivedAt: depositReceivedMinor == null ? null : now.toISOString()
    }, { actorLabel: ctx.owner.email, actorOperatorId: ctx.owner.id });
  };
  const taskNow = async () => (await client.task.findUniqueOrThrow({ where: { id: task.id } })).status;
  const overdueKeys = async () => (await todayService().today(artistId, now)).items.filter((item) => item.kind === "money_overdue").map((item) => item.key);
  return { ...ctx, record, taskNow, overdueKeys, key: `money_overdue:deposit:${ctx.event.id}` };
}

test("a checked-off deposit task from before receipts raises no overdue deposit", async () => {
  const paid = await lateDeposit("legacy-done", { taskStatus: "done" });
  assert.deepEqual(await paid.overdueKeys(), []);
  const view = await money.summary(paid.artist.id, paid.event.id, now);
  assert.deepEqual([view.summary.deposit.status, view.summary.deposit.receivedMinor, view.summary.deposit.checkedOffMinor], ["settled", 0, 25000]);
  assert.equal(view.summary.balance.dueMinor, 25000);

  const open = await lateDeposit("legacy-open");
  assert.deepEqual(await open.overdueKeys(), [open.key]);
  assert.equal((await money.summary(open.artist.id, open.event.id, now)).summary.deposit.status, "overdue");
});

test("removing a deposit receipt reopens its task so overdue shows again", async () => {
  const show = await lateDeposit("undo");
  await show.record(25000);
  assert.equal(await show.taskNow(), "done");
  await show.record(null);
  assert.equal(await show.taskNow(), "todo");
  assert.deepEqual(await show.overdueKeys(), [show.key]);
});

test("a receipt against no agreed deposit amount is recorded and leaves the task open", async () => {
  const show = await lateDeposit("unknown-amount", { depositMinor: null });
  const view = await show.record(1);
  assert.deepEqual([view.summary.deposit.status, view.summary.deposit.receivedMinor], ["recorded", 1]);
  assert.equal(await show.taskNow(), "todo");
});

test("an unpaid balance surfaces after the show date and not once the settlement is finalized", async () => {
  const ctx = await band("balance", { startsAt: daysFromNow(-70) });
  const artistId = ctx.artist.id;
  await client.bandEvent.update({ where: { id: ctx.event.id }, data: { dealType: "guarantee", guaranteeMinor: 40000 } });
  const key = `money_overdue:balance:${ctx.event.id}`;
  const today = todayService();
  assert.ok((await today.today(artistId, now)).items.some((item) => item.key === key), "past the settle window the balance item carries it");
  await client.settlement.create({ data: { artistId, eventId: ctx.event.id, status: "finalized", grossMinor: 40000, expenseMinor: 0, netMinor: 40000 } });
  assert.ok(!(await today.today(artistId, now)).items.some((item) => item.key === key));
});

test("a deposit recorded under Settle up clears readiness, day-of and Duder, once, and taking it back asks again", async () => {
  const { artist, owner, event } = await band("receipt-both");
  const actor = { actorLabel: "Avery", actorOperatorId: owner.id };
  const deal = await client.dealOffer.create({ data: { artistId: artist.id, eventId: event.id, title: "Main stage", status: "accepted", currency: "USD", offerAmountMinor: 62_500, depositMinor: 10_000 } });
  const operations = new OperationsService(prisma, audit, {});
  const ask = new AskStoryBoardService(prisma, audit, {}, {}, {});
  const seen = async () => {
    const { dayOf, readiness } = await operations.eventDayOf(artist.id, event.id, now);
    const [listed] = await operations.eventReadinessList(artist.id, 90, now);
    const answer = await ask.ask(artist.id, owner, "What's our next show?", now);
    const asked = [readiness.gaps, listed.gaps].map((gaps) => gaps.some((gap) => gap.code === "deposit_unpaid"));
    return { left: dayOf.depositRemainingMinor, paid: dayOf.recordedPaidMinor, asked: [...asked, /Deposit not fully paid/.test(answer.answer)] };
  };
  const save = async (fields) => money.patch(artist.id, event.id, { expectedUpdatedAt: (await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } })).updatedAt.toISOString(), ...fields }, actor, now);

  assert.deepEqual(await seen(), { left: 10_000, paid: 0, asked: [true, true, true] });
  await save({ depositReceivedMinor: 10_000, depositReceivedAt: now.toISOString() });
  assert.deepEqual(await seen(), { left: 0, paid: 10_000, asked: [false, false, false] });
  await client.invoice.create({ data: { artistId: artist.id, eventId: event.id, dealOfferId: deal.id, number: "EX-1", recipientName: "Pat Example", subtotalMinor: 62_500, totalMinor: 62_500, paidMinor: 10_000, currency: "USD", status: "partially_paid" } });
  assert.deepEqual(await seen(), { left: 0, paid: 10_000, asked: [false, false, false] });
  await client.invoice.deleteMany({ where: { artistId: artist.id } });
  await save({ depositReceivedMinor: null, depositReceivedAt: null });
  assert.deepEqual(await seen(), { left: 10_000, paid: 0, asked: [true, true, true] });
});

test("finishing the deal's deposit task clears readiness, day-of and Duder as it does Settle up, for that deal only", async () => {
  const { artist, owner, event } = await band("task-both");
  const deal = (title, offerAmountMinor, depositMinor) => client.dealOffer.create({ data: { artistId: artist.id, eventId: event.id, title, status: "accepted", currency: "USD", offerAmountMinor, depositMinor, acceptedAt: now } });
  const main = await deal("Main stage", 62_500, 10_000);
  const task = await client.task.create({ data: { artistId: artist.id, eventId: event.id, title: "Check the deposit arrived", sourceKey: `deal-flow:${main.id}:deposit` } });
  const operations = new OperationsService(prisma, audit, {});
  const ask = new AskStoryBoardService(prisma, audit, {}, {}, {});
  const seen = async () => {
    const { dayOf, readiness } = await operations.eventDayOf(artist.id, event.id, now);
    const [listed] = await operations.eventReadinessList(artist.id, 90, now);
    const answer = await ask.ask(artist.id, owner, "What's our next show?", now);
    const { deposit } = (await money.summary(artist.id, event.id, now)).summary;
    const asked = [readiness.gaps, listed.gaps].map((gaps) => gaps.some((gap) => gap.code === "deposit_unpaid"));
    return { settleUp: deposit.status, open: [deposit.outstandingMinor, dayOf.depositRemainingMinor], asked: [...asked, /Deposit not fully paid/.test(answer.answer)] };
  };
  const set = (status) => client.task.update({ where: { id: task.id }, data: { status } });

  assert.deepEqual(await seen(), { settleUp: "due", open: [10_000, 10_000], asked: [true, true, true] });
  await set("done");
  assert.deepEqual(await seen(), { settleUp: "settled", open: [0, 0], asked: [false, false, false] });
  await set("todo");
  assert.deepEqual(await seen(), { settleUp: "due", open: [10_000, 10_000], asked: [true, true, true] });

  await set("done");
  await deal("Late set", 30_000, 5_000);
  await client.bandEvent.update({ where: { id: event.id }, data: { depositMinor: 15_000 } });
  assert.deepEqual(await seen(), { settleUp: "partial", open: [5_000, 5_000], asked: [true, true, true] });
});
