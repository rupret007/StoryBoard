import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import cookie from "@fastify/cookie";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, sheetMod, controllerMod, membershipMod, rolesMod, operationsMod, payoutsMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("operations/settlement-sheet.service.js"),
  load("operations/settlement-sheet.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js"),
  load("operations/operations.service.js"),
  load("member-payouts/member-payouts.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const sheets = new sheetMod.SettlementSheetService(prisma, audit);
const controller = new controllerMod.SettlementSheetController(sheets, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  // Member splits restrict member deletes, so settlements go first.
  await client.settlement.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.test` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

async function band(label, defaults = [5000, 3000, 2000]) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-sheet-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  const owner = await operator(artist.id, "owner");
  const members = [];
  for (const [index, bp] of defaults.entries()) {
    members.push(await client.bandMember.create({ data: { artistId: artist.id, name: `Example Member ${index + 1}`, defaultSplitBasisPoints: bp } }));
  }
  const event = await client.bandEvent.create({ data: { artistId: artist.id, type: "gig", status: "confirmed", title: "Example Hall show", startsAt: new Date("2027-03-13T02:00:00.000Z") } });
  const actor = { actorLabel: owner.email, actorOperatorId: owner.id };
  return { artist, owner, members, event, actor };
}

test("the sheet fills in from the accepted deal, then saves a draft settlement from the terms with default splits", async () => {
  const ctx = await band("prefill");
  const artistId = ctx.artist.id;
  await client.dealOffer.create({ data: { artistId, eventId: ctx.event.id, title: "Example Hall offer", status: "accepted", offerAmountMinor: 40000, currency: "USD", depositMinor: 10000, acceptedAt: new Date() } });
  await client.dealOffer.create({ data: { artistId, eventId: ctx.event.id, title: "Example older offer", status: "declined", offerAmountMinor: 99999, currency: "USD" } });
  await client.expense.createMany({ data: [
    { artistId, eventId: ctx.event.id, category: "travel", description: "Example gas", amountMinor: 2501, currency: "USD", incurredAt: new Date() },
    { artistId, eventId: ctx.event.id, category: "travel", description: "Example toll", amountMinor: 500, currency: "CAD", incurredAt: new Date() }
  ] });

  const before = await sheets.sheet(artistId, ctx.event.id);
  assert.equal(before.termsSource, "deal");
  assert.deepEqual(before.terms, { type: "guarantee", guaranteeMinor: 40000, depositReceivedMinor: null });
  assert.equal(before.agreedDepositMinor, 10000, "the agreed deposit is a hint, not counted as received");
  assert.deepEqual([before.expenseMinor, before.otherCurrencyExpenses, before.grossMinor, before.netMinor], [2501, 1, 40000, 37499]);
  assert.equal(before.splitsSource, "defaults");
  assert.equal(before.settlement, null);
  assert.equal(await client.settlement.count({ where: { artistId } }), 0, "reading the sheet writes nothing");

  // Guarantee $400 vs 65% of ($1,234.56 door - $100 house costs) = $737.464 -> $737.46. Door wins.
  const deal = { type: "guarantee_vs_door", guaranteeMinor: 40000, doorGrossMinor: 123456, doorCostsMinor: 10000, doorSplitBasisPoints: 6500, depositReceivedMinor: 10000 };
  const saved = await sheets.save(artistId, ctx.event.id, { deal }, ctx.actor);
  assert.equal(saved.termsSource, "saved");
  assert.deepEqual([saved.result.doorShareMinor, saved.result.versusPaid, saved.result.dueAtShowMinor], [73746, "door", 63746]);
  const row = await client.settlement.findFirstOrThrow({ where: { artistId, eventId: ctx.event.id }, include: { splits: { orderBy: { basisPoints: "desc" } } } });
  assert.deepEqual([row.status, row.currency, row.dealType, row.grossMinor, row.expenseMinor, row.netMinor], ["draft", "USD", "guarantee_vs_door", 73746, 2501, 71245]);
  assert.deepEqual([row.guaranteeMinor, row.doorGrossMinor, row.doorCostsMinor, row.doorSplitBasisPoints, row.depositReceivedMinor], [40000, 123456, 10000, 6500, 10000]);
  // 71,245 split 50/30/20: 35622.5 -> 35622, 21373.5 -> 21373, 14249; the 1-cent remainder goes to the largest share.
  assert.deepEqual(row.splits.map((split) => [split.basisPoints, split.amountMinor]), [[5000, 35623], [3000, 21373], [2000, 14249]]);
  assert.equal(row.splits.reduce((sum, split) => sum + split.amountMinor, 0), row.netMinor, "every cent of the net is assigned");
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: row.id, action: "settlement.sheet_created" } }), 1);

  // Saving again with a flat guarantee updates the same draft; door figures are cleared, saved splits are kept.
  await client.settlement.update({ where: { id: row.id }, data: { merchAppliedMinor: 5000 } });
  const flat = await sheets.save(artistId, ctx.event.id, { deal: { type: "guarantee", guaranteeMinor: 40000, doorGrossMinor: 1, doorSplitBasisPoints: 10000 } }, ctx.actor);
  assert.equal(flat.splitsSource, "saved");
  const again = await client.settlement.findUniqueOrThrow({ where: { id: row.id } });
  assert.deepEqual([again.dealType, again.doorGrossMinor, again.doorSplitBasisPoints, again.depositReceivedMinor], ["guarantee", null, null, null]);
  assert.deepEqual([again.grossMinor, again.netMinor], [45000, 42499], "merch already applied stays in the gross");
  assert.equal(await client.settlement.count({ where: { artistId } }), 1);

  // A hand edit to the gross is flagged on the sheet.
  await client.settlement.update({ where: { id: row.id }, data: { grossMinor: 1 } });
  assert.equal((await sheets.sheet(artistId, ctx.event.id)).grossEditedByHand, true);
});

test("a draft sheet reads the saved totals and shares after a gross edit and a later expense", async () => {
  const ctx = await band("saved-figures", [6000, 4000]);
  const artistId = ctx.artist.id;
  const eventId = ctx.event.id;
  const { OperationsService } = await load("operations/operations.service.js");
  const operations = new OperationsService(prisma, audit, {});
  const { settlement } = await sheets.save(artistId, eventId, { deal: { type: "guarantee", guaranteeMinor: 40000 } }, ctx.actor);
  await operations.patchSettlement(artistId, settlement.id, { grossMinor: 50000 }, ctx.actor.actorLabel, ctx.actor.actorOperatorId);
  await operations.createExpense(artistId, {
    eventId, category: "travel", description: "Example parking", currency: "USD", amountMinor: 2500, incurredAt: "2026-12-06T18:00:00.000Z"
  }, ctx.actor.actorLabel, ctx.actor.actorOperatorId);

  const shown = await sheets.sheet(artistId, eventId);
  assert.deepEqual([shown.grossMinor, shown.expenseMinor, shown.netMinor], [50000, 0, 50000]);
  assert.deepEqual(Object.fromEntries(shown.splits.map((split) => [split.bandMemberId, split.amountMinor])), {
    [ctx.members[0].id]: 30000, [ctx.members[1].id]: 20000
  });
  assert.equal(shown.result.dealGrossMinor, 40000);
  assert.equal(shown.grossEditedByHand, true);
  assert.deepEqual(shown.expenses.map((expense) => expense.amountMinor), [2500]);

  const { SettlementsController } = await load("operations/operations.controller.js");
  const finalizations = new SettlementsController(operations, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
  const finalize = (body) => finalizations.finalize(settlement.id, ctx.owner, {}, artistId, body);
  await assert.rejects(() => finalize({}), (error) => error.getStatus() === 400 && /review/i.test(error.message));
  await assert.rejects(() => finalize({ expectedUpdatedAt: shown.settlement.updatedAt }),
    (error) => error.getStatus() === 409 && /expenses changed/i.test(error.message));
  assert.equal((await client.settlement.findUniqueOrThrow({ where: { id: settlement.id } })).status, "draft");
  assert.equal(await client.documentSnapshot.count({ where: { settlementId: settlement.id } }), 0);

  const reviewed = await sheets.save(artistId, eventId, {
    deal: { type: "guarantee", guaranteeMinor: 50000 }, expectedUpdatedAt: shown.settlement.updatedAt
  }, ctx.actor);
  await finalize({ expectedUpdatedAt: reviewed.settlement.updatedAt });
  const finalized = await sheets.sheet(artistId, eventId);
  assert.deepEqual([finalized.grossMinor, finalized.expenseMinor, finalized.netMinor], [50000, 2500, 47500]);
});

test("refusals: expenses over the deal, wrong currency, bad splits, finalized, viewers and another band", async () => {
  const ctx = await band("refuse", [6000, 3000]);
  const artistId = ctx.artist.id;
  const status = (error) => error?.getStatus?.();
  const sheet = await sheets.sheet(artistId, ctx.event.id);
  assert.equal(sheet.termsSource, null);
  assert.equal(sheet.splitsSource, null);
  assert.equal(sheet.splitsReason, "Active members' default splits add up to 90%, not 100%. Choose the splits on this sheet.");

  await client.expense.create({ data: { artistId, eventId: ctx.event.id, category: "gear", description: "Example strings", amountMinor: 30000, incurredAt: new Date() } });
  await assert.rejects(sheets.save(artistId, ctx.event.id, { deal: { type: "guarantee", guaranteeMinor: 20000 } }, ctx.actor),
    (error) => status(error) === 400 && /recorded expenses are more than the deal paid/.test(error.message));
  assert.equal(await client.settlement.count({ where: { artistId } }), 0);

  const [one, two] = ctx.members;
  await client.bandMember.update({ where: { id: two.id }, data: { active: false } });
  await assert.rejects(sheets.save(artistId, ctx.event.id, { deal: { type: "guarantee", guaranteeMinor: 50000 }, splits: [{ bandMemberId: one.id, basisPoints: 5000 }, { bandMemberId: two.id, basisPoints: 5000 }] }, ctx.actor),
    (error) => status(error) === 400 && /Inactive members/.test(error.message));
  const other = await band("other");
  await assert.rejects(sheets.save(artistId, ctx.event.id, { deal: { type: "guarantee", guaranteeMinor: 50000 }, splits: [{ bandMemberId: other.members[0].id, basisPoints: 10000 }] }, ctx.actor),
    (error) => status(error) === 404, "another band's member cannot take a split");

  const saved = await sheets.save(artistId, ctx.event.id, { currency: "usd", deal: { type: "guarantee", guaranteeMinor: 50000 } }, ctx.actor);
  assert.deepEqual([saved.settlement.status, saved.netMinor, saved.splits.length], ["draft", 20000, 0], "no default splits are invented");
  await assert.rejects(sheets.save(artistId, ctx.event.id, { currency: "EUR", deal: { type: "guarantee", guaranteeMinor: 50000 } }, ctx.actor),
    (error) => status(error) === 400 && /in USD/.test(error.message));

  await client.settlement.update({ where: { id: saved.settlement.id }, data: { status: "finalized", finalizedAt: new Date() } });
  await assert.rejects(sheets.save(artistId, ctx.event.id, { deal: { type: "guarantee", guaranteeMinor: 60000 } }, ctx.actor),
    (error) => status(error) === 400 && /finalized/.test(error.message));
  assert.equal((await client.settlement.findUniqueOrThrow({ where: { id: saved.settlement.id } })).grossMinor, 50000, "a finalized settlement is untouched");

  const viewer = await operator(artistId, "viewer");
  await assert.rejects(controller.save(ctx.event.id, { deal: { type: "guarantee", guaranteeMinor: 1 } }, viewer, {}, artistId), (error) => status(error) === 403);
  assert.equal((await controller.get(ctx.event.id, viewer, {}, artistId)).event.id, ctx.event.id, "viewers can read the sheet");
  await assert.rejects(controller.get(ctx.event.id, other.owner, {}, other.artist.id), (error) => status(error) === 404);
  await assert.rejects(controller.save(ctx.event.id, { deal: { type: "guarantee", guaranteeMinor: 1 } }, other.owner, {}, other.artist.id), (error) => status(error) === 404);
  await assert.rejects(controller.save(ctx.event.id, { deal: { type: "guarantee" } }, ctx.owner, {}, artistId), (error) => status(error) === 400, "terms are validated at the edge");
});

test("finalized sheets show the recorded totals and shares even when deal terms or member defaults differ", async () => {
  const ctx = await band("finalized");
  const artistId = ctx.artist.id;
  const eventId = ctx.event.id;
  const legacy = await client.settlement.create({ data: {
    artistId, eventId, status: "finalized", finalizedAt: new Date(), grossMinor: 16000, expenseMinor: 500, netMinor: 15500
  } });
  await client.dealOffer.create({ data: { artistId, eventId, title: "Example offer", status: "accepted", offerAmountMinor: 18000 } });
  const withoutSplits = await sheets.sheet(artistId, eventId);
  assert.equal(withoutSplits.termsSource, null);
  assert.deepEqual([withoutSplits.grossMinor, withoutSplits.expenseMinor, withoutSplits.netMinor], [16000, 500, 15500]);
  assert.deepEqual(withoutSplits.splits, [], "do not assign default shares to a finalized settlement");

  await client.settlement.update({ where: { id: legacy.id }, data: {
    dealType: "guarantee", guaranteeMinor: 12000,
    splits: { create: [{ bandMemberId: ctx.members[0].id, basisPoints: 10000, amountMinor: 15500 }] }
  } });
  const fromSavedTerms = await sheets.sheet(artistId, eventId);
  assert.equal(fromSavedTerms.terms.guaranteeMinor, 12000);
  assert.deepEqual([fromSavedTerms.grossMinor, fromSavedTerms.netMinor], [16000, 15500]);
  assert.deepEqual(fromSavedTerms.splits.map((split) => [split.bandMemberId, split.amountMinor]), [[ctx.members[0].id, 15500]]);
});

test("a positive settlement stays editable until its net is assigned to members", async () => {
  const ctx = await band("unassigned", [null, null]);
  const artistId = ctx.artist.id;
  const eventId = ctx.event.id;
  const operations = new operationsMod.OperationsService(prisma, audit, {});
  const payouts = new payoutsMod.MemberPayoutsService(prisma, audit);
  const deal = { type: "guarantee", guaranteeMinor: 20001 };
  const saved = await sheets.save(artistId, eventId, { deal }, ctx.actor);
  const id = saved.settlement.id;
  const finalize = (reviewed) => operations.finalizeSettlement(artistId, id, ctx.actor.actorLabel, ctx.actor.actorOperatorId, reviewed.settlement.updatedAt);
  assert.deepEqual(saved.splits, []);
  await assert.rejects(() => finalize(saved), /Assign member splits before finalizing/);
  assert.equal((await client.settlement.findUniqueOrThrow({ where: { id } })).status, "draft");
  assert.equal(await client.documentSnapshot.count({ where: { settlementId: id } }), 0);

  const splits = ctx.members.map((member) => ({ bandMemberId: member.id, basisPoints: 5000 }));
  const assigned = await sheets.save(artistId, eventId, { deal, splits }, ctx.actor);
  assert.equal((await finalize(assigned)).id, id);
  assert.equal((await finalize(assigned)).id, id);
  assert.equal(await client.documentSnapshot.count({ where: { settlementId: id } }), 1);
  assert.deepEqual((await payouts.list(artistId)).owed.map((row) => row.amountMinor).sort(), [10000, 10001]);
});

test("a new band without a roster can finalize its settlement after adding show merch", async (t) => {
  const [
    { AuthService }, { SESSION_COOKIE_NAME, signSessionPayload }, { SignupPolicyService },
    { OnboardingController }, { OnboardingService }, { PrismaService },
    { EventsController, MerchController, SettlementsController }, { MerchService }
  ] = await Promise.all([
    load("auth/auth.service.js"), load("auth/session-cookie.js"), load("auth/signup-policy.service.js"),
    load("memberships/onboarding.controller.js"), load("memberships/onboarding.service.js"), load("prisma/prisma.service.js"),
    load("operations/operations.controller.js"), load("operations/merch.service.js")
  ]);
  const source = await band("merch-source", [10000]);
  const sessionSecret = randomUUID();
  const config = { get: () => undefined, getOrThrow: () => sessionSecret };
  const signupPolicy = new SignupPolicyService(config, prisma);
  const auth = new AuthService(config, prisma, signupPolicy);
  const module = await Test.createTestingModule({
    controllers: [OnboardingController, EventsController, MerchController, SettlementsController],
    providers: [
      { provide: AuthService, useValue: auth },
      { provide: SignupPolicyService, useValue: signupPolicy },
      { provide: PrismaService, useValue: prisma },
      { provide: OnboardingService, useValue: new OnboardingService(prisma, audit, auth, signupPolicy) },
      { provide: membershipMod.MembershipService, useValue: new membershipMod.MembershipService(prisma) },
      { provide: rolesMod.RolePolicyService, useValue: new rolesMod.RolePolicyService(prisma) },
      { provide: operationsMod.OperationsService, useValue: new operationsMod.OperationsService(prisma, audit, {}) },
      { provide: MerchService, useValue: new MerchService(prisma, audit) }
    ]
  }).compile();

  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  t.after(() => app.close());
  await app.register(cookie);
  await app.init();
  const session = auth.newSessionPayload(source.owner.id, source.artist.id);
  const workspace = await app.inject({
    method: "POST", url: "/onboarding/additional-artist",
    headers: { cookie: `${SESSION_COOKIE_NAME}=${signSessionPayload(session, sessionSecret)}` },
    payload: { sourceArtistId: source.artist.id, name: `Example Merch Band ${randomUUID()}` }
  });
  assert.equal(workspace.statusCode, 201, workspace.body);
  const { artistId } = workspace.json();
  created.artists.push(artistId);
  assert.equal(await client.bandMember.count({ where: { artistId } }), 0);

  const sessionCookie = workspace.cookies.find(({ name }) => name === SESSION_COOKIE_NAME);
  assert.ok(sessionCookie);
  const headers = { cookie: `${sessionCookie.name}=${sessionCookie.value}`, "x-artist-id": artistId };
  async function post(url, payload, statusCode = 201) {
    const response = await app.inject({ method: "POST", url, headers, payload });
    assert.equal(response.statusCode, statusCode, `${url}: ${response.body}`);
    return response.json();
  }

  const show = await post("/events", {
    title: "Example Hall Show", type: "gig", status: "confirmed", startsAt: "2030-10-12T17:00:00Z", timezone: "America/Chicago"
  });
  const settlement = await post("/settlements", { eventId: show.id, grossMinor: 10000 });
  assert.equal(settlement.dealType, null, "manual settlements can still finalize without a review version");
  assert.deepEqual(settlement.splits, []);
  const item = await post("/merch/items", { name: "Example Tee", variant: "M", priceMinor: 1500, onHand: 5, lowStockAt: 3 });
  await post("/merch/sales", { eventId: show.id, itemId: item.id, quantity: 2 });

  const path = `/settlements/${settlement.id}`;
  const updated = await post(`${path}/merch`, {}, 200);
  assert.equal(updated.grossMinor, 13000);
  await post(`${path}/merch`, {}, 409);
  const finalized = await post(`${path}/finalize`, {});
  assert.equal(finalized.status, "finalized");
  assert.equal(finalized.netMinor, 13000);
  assert.deepEqual(finalized.splits, []);
  assert.equal(finalized.snapshots.length, 1);

  const response = await app.inject({ method: "GET", url: "/settlements", headers });
  assert.equal(response.statusCode, 200, response.body);
  const [recorded] = response.json();
  assert.equal(recorded.id, settlement.id);
  assert.equal(recorded.grossMinor, 13000);
  assert.equal(recorded.merch.grossMinor, 3000);
  assert.equal(recorded.merch.pendingMinor, 0);
});

test("a settlement sheet write rolls back its numbers and splits when audit fails", async () => {
  const ctx = await band("audit");
  const artistId = ctx.artist.id;
  const eventId = ctx.event.id;
  const failing = new sheetMod.SettlementSheetService(prisma, { log: async () => { throw new Error("Fixture audit unavailable"); } });
  const deal = { type: "guarantee", guaranteeMinor: 20000 };
  const read = () => client.settlement.findUnique({ where: { eventId }, include: { splits: { orderBy: { id: "asc" } } } });
  await assert.rejects(failing.save(artistId, eventId, { deal }, ctx.actor), /Fixture audit unavailable/);
  assert.equal(await read(), null);

  await sheets.save(artistId, eventId, { deal }, ctx.actor);
  const before = await read();
  await assert.rejects(failing.save(artistId, eventId, { deal: { ...deal, guaranteeMinor: 30000 } }, ctx.actor), /Fixture audit unavailable/);
  assert.deepEqual(await read(), before);
});

test("owner-reviewed deal memo prefills a completed show's bonus and door share and finalizes exact merch, expenses and payouts", async () => {
  const { artist, owner, members, event } = await band("complete", [6000, 4000]);
  const artistId = artist.id;
  const member = await operator(artistId, "member");
  await client.bandEvent.update({ where: { id: event.id }, data: { status: "completed" } });
  const offer = await client.dealOffer.create({ data: {
    artistId, eventId: event.id, title: "Example offer", status: "accepted", offerAmountMinor: 40000,
    currency: "USD", acceptedAt: new Date(), terms: "Guarantee versus door with a fixed show bonus."
  } });
  const item = await client.merchItem.create({ data: { artistId, name: "Example shirt", priceMinor: 2500 } });
  await client.merchSale.create({ data: { artistId, eventId: event.id, itemId: item.id, quantity: 2, unitPriceMinor: 2500 } });
  await client.expense.create({ data: { artistId, eventId: event.id, category: "travel", description: "Example travel", currency: "USD", amountMinor: 2500, incurredAt: new Date() } });
  const reviewed = {
    dealId: offer.id, expectedUpdatedAt: offer.updatedAt.toISOString(), expectedMemoVersion: null,
    terms: { type: "guarantee_vs_door", doorSplitBasisPoints: 6000, bonusMinor: 7500 }
  };
  const before = await controller.get(event.id, member, {}, artistId);
  assert.equal(before.dealNeedsReview, true);
  assert.equal(before.terms, null);
  await assert.rejects(controller.saveDealTerms(event.id, reviewed, member, {}, artistId), (error) => error.getStatus() === 403);
  const prefill = await controller.saveDealTerms(event.id, reviewed, owner, {}, artistId);
  assert.equal(prefill.termsSource, "deal");
  assert.equal(prefill.terms.type, "guarantee_vs_door");
  assert.equal(prefill.terms.doorSplitBasisPoints, 6000);
  assert.equal(prefill.terms.bonusMinor, 7500);
  assert.equal(prefill.terms.doorGrossMinor ?? null, null);
  assert.equal(prefill.grossMinor, null);
  assert.equal(prefill.merchSuggestedMinor, 5000);
  await assert.rejects(controller.saveDealTerms(event.id, reviewed, owner, {}, artistId), (error) => error.getStatus() === 409);

  const draft = await controller.save(event.id, {
    currency: "USD", deal: { ...prefill.terms, doorGrossMinor: 100000 }, includeRecordedMerch: true, expectedUpdatedAt: null
  }, member, {}, artistId);
  assert.equal(draft.settlement.status, "draft");
  assert.deepEqual([draft.grossMinor, draft.expenseMinor, draft.netMinor], [72500, 2500, 70000]);
  assert.equal(draft.merchAppliedMinor, 5000);
  const settlementId = draft.settlement.id;
  const { SettlementsController } = await load("operations/operations.controller.js");
  const operations = new operationsMod.OperationsService(prisma, audit, {});
  const finalizations = new SettlementsController(operations, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
  const receipt = { expectedUpdatedAt: draft.settlement.updatedAt };
  await assert.rejects(finalizations.finalize(settlementId, member, {}, artistId, receipt), (error) => error.getStatus() === 403);
  await assert.rejects(finalizations.finalize(settlementId, owner, {}, artistId, { expectedUpdatedAt: "2020-01-01T00:00:00Z" }),
    (error) => error.getStatus() === 409);
  const final = await finalizations.finalize(settlementId, owner, {}, artistId, receipt);
  assert.equal(final.status, "finalized");
  assert.equal(final.bonusMinor, 7500);
  const splits = await client.memberSplit.findMany({ where: { settlementId }, orderBy: { basisPoints: "desc" } });
  assert.deepEqual(splits.map(({ bandMemberId, amountMinor, paidAt }) => [bandMemberId, amountMinor, paidAt]),
    [[members[0].id, 42000, null], [members[1].id, 28000, null]]);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: settlementId, action: "settlement.finalized", actorOperatorId: owner.id } }), 1);
});

test("the open settlement sheet keeps both fees and one receipt in the show currency", async () => {
  const { artist, event } = await band("two-fees");
  const artistId = artist.id;
  const eventId = event.id;
  await client.bandEvent.update({ where: { id: eventId }, data: { dealType: "guarantee", depositReceivedMinor: 15000 } });
  const deals = [
    { title: "Early set", offerAmountMinor: 62500, depositMinor: 10000, currency: "USD" },
    { title: "Late set", offerAmountMinor: 30000, depositMinor: 5000, currency: "USD" },
    { title: "Guest set", offerAmountMinor: 23500, depositMinor: 3500, currency: "EUR" }
  ];
  for (const deal of deals) {
    await client.dealOffer.create({ data: { ...deal, artistId, eventId, status: "accepted", acceptedAt: new Date() } });
    if (deal === deals[0]) continue;
    const sheet = await sheets.sheet(artistId, eventId);
    assert.deepEqual([sheet.currency, sheet.agreedDepositMinor, sheet.result.dealGrossMinor, sheet.result.dueAtShowMinor],
      ["USD", 15000, 92500, 77500]);
  }
  const mixed = await sheets.sheet(artistId, eventId);
  assert.equal(mixed.termsSource, "deal");
  assert.match(mixed.currencyReviewMessage, /EUR/);

  await client.bandEvent.update({ where: { id: eventId }, data: { dealType: null, guaranteeMinor: 80000 } });
  const edited = await sheets.sheet(artistId, eventId);
  assert.equal(edited.termsSource, "show");
  assert.equal(edited.result.dueAtShowMinor, 65000);
});
