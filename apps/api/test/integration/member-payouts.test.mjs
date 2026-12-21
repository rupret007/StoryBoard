import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, payoutsMod, controllerMod, membershipMod, rolesMod, ledgerMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("member-payouts/member-payouts.service.js"),
  load("member-payouts/member-payouts.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js"),
  load("operations/ledger.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const payouts = new payoutsMod.MemberPayoutsService(prisma, audit);
const controller = new controllerMod.MemberPayoutsController(payouts, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const ledger = new ledgerMod.LedgerService(prisma, audit);
const created = { artists: [], operators: [] };
after(async () => {
  // Member splits restrict member deletes, so settlements go first.
  await client.settlement.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const status = (error) => error?.getStatus?.();
const NOW = new Date("2026-12-03T18:00:00.000Z");

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.test` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-payouts-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const owner = await operator(artist.id, "owner");
  const one = await client.bandMember.create({ data: { artistId: artist.id, name: "Example One" } });
  const two = await client.bandMember.create({ data: { artistId: artist.id, name: "Example Two" } });
  const settle = async (title, status, finalizedAt) => {
    const event = await client.bandEvent.create({ data: { artistId: artist.id, type: "gig", status: "completed", title, startsAt: new Date("2026-11-20T02:00:00.000Z") } });
    return client.settlement.create({
      data: { artistId: artist.id, eventId: event.id, status, finalizedAt, grossMinor: 30001, netMinor: 30001, currency: "USD",
        splits: { create: [{ bandMemberId: one.id, basisPoints: 5000, amountMinor: 15001 }, { bandMemberId: two.id, basisPoints: 5000, amountMinor: 15000 }] } }
    });
  };
  const finalized = await settle("Example Hall show", "finalized", new Date("2026-11-21T18:00:00.000Z"));
  const draft = await settle("Example Room show", "draft", null);
  const actor = { actorLabel: owner.email, actorOperatorId: owner.id };
  return { artist, owner, one, two, finalized, draft, actor };
}

test("finalized shares are owed until a payout is recorded; the ledger shows the record; an owner can undo it", async () => {
  const ctx = await band("record");
  const artistId = ctx.artist.id;
  let list = await payouts.list(artistId);
  assert.deepEqual(list.owed.map((row) => [row.memberName, row.show, row.amountMinor]), [["Example One", "Example Hall show", 15001], ["Example Two", "Example Hall show", 15000]], "draft shares are not owed yet");
  assert.deepEqual(list.owedByMember.map((row) => [row.memberName, row.owedMinor]), [["Example One", 15001], ["Example Two", 15000]]);
  assert.deepEqual(list.paid, []);

  list = await payouts.record(artistId, ctx.finalized.id, ctx.one.id, { paidOn: "2026-12-02", method: "bank_transfer", note: "Example note" }, ctx.actor, NOW);
  assert.deepEqual(list.owed.map((row) => row.memberName), ["Example Two"]);
  assert.deepEqual(list.paid.map((row) => [row.memberName, row.amountMinor, row.paidOn, row.method, row.note]), [["Example One", 15001, "2026-12-02", "bank_transfer", "Example note"]]);
  const split = await client.memberSplit.findFirstOrThrow({ where: { settlementId: ctx.finalized.id, bandMemberId: ctx.one.id } });
  assert.deepEqual([split.paidAt.toISOString(), split.paidByOperatorId, split.amountMinor], ["2026-12-02T12:00:00.000Z", ctx.owner.id, 15001], "the amount is never changed");
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: split.id, action: "member_payout.recorded" } }), 1);

  const lines = await ledger.lines(artistId, "USD");
  const paidLine = lines.find((line) => line.id === `${split.id}:paid`);
  assert.deepEqual([paidLine.kind, paidLine.amountMinor, paidLine.date, paidLine.note], ["payment", -15001, "2026-12-02", "Bank transfer · Example note"]);
  const summary = await ledger.summary(artistId, "USD");
  assert.deepEqual(summary.map((row) => [row.name, row.balanceMinor]).sort(), [["Example One", 0], ["Example Two", 15000]]);

  await assert.rejects(payouts.record(artistId, ctx.finalized.id, ctx.one.id, { paidOn: "2026-12-03", method: "cash" }, ctx.actor, NOW),
    (error) => status(error) === 409 && /already recorded as paid on 2026-12-02/.test(error.message));

  const member = await operator(artistId, "member");
  await assert.rejects(controller.undo(ctx.finalized.id, ctx.one.id, member, {}, artistId), (error) => status(error) === 403, "only an owner can undo");
  list = await controller.undo(ctx.finalized.id, ctx.one.id, ctx.owner, {}, artistId);
  assert.deepEqual(list.owed.map((row) => row.memberName), ["Example One", "Example Two"]);
  const cleared = await client.memberSplit.findUniqueOrThrow({ where: { id: split.id } });
  assert.deepEqual([cleared.paidAt, cleared.paidMethod, cleared.paidNote, cleared.paidByOperatorId], [null, null, null, null]);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: split.id, action: "member_payout.undone" } }), 1);
  await assert.rejects(payouts.undo(artistId, ctx.finalized.id, ctx.one.id, ctx.actor), (error) => status(error) === 400);
});

test("refusals: drafts, future or pre-finalize dates, zero shares, viewers and another band", async () => {
  const ctx = await band("refuse");
  const other = await band("other");
  const artistId = ctx.artist.id;
  await assert.rejects(payouts.record(artistId, ctx.draft.id, ctx.one.id, { paidOn: "2026-12-02", method: "cash" }, ctx.actor, NOW),
    (error) => status(error) === 400 && /Finalize the settlement first/.test(error.message));
  await assert.rejects(payouts.record(artistId, ctx.finalized.id, ctx.one.id, { paidOn: "2026-12-04", method: "cash" }, ctx.actor, NOW),
    (error) => status(error) === 400 && /future/.test(error.message), "Dec 4 is tomorrow in the band's time zone");
  await assert.rejects(payouts.record(artistId, ctx.finalized.id, ctx.one.id, { paidOn: "2026-11-20", method: "cash" }, ctx.actor, NOW),
    (error) => status(error) === 400 && /before the settlement was finalized/.test(error.message));
  await client.memberSplit.updateMany({ where: { settlementId: ctx.finalized.id, bandMemberId: ctx.two.id }, data: { amountMinor: 0 } });
  await assert.rejects(payouts.record(artistId, ctx.finalized.id, ctx.two.id, { paidOn: "2026-12-02", method: "cash" }, ctx.actor, NOW),
    (error) => status(error) === 400 && /Nothing is owed/.test(error.message));
  assert.equal((await payouts.list(artistId)).owed.some((row) => row.bandMemberId === ctx.two.id), false, "a zero share is never owed");

  await assert.rejects(payouts.record(other.artist.id, ctx.finalized.id, ctx.one.id, { paidOn: "2026-12-02", method: "cash" }, other.actor, NOW), (error) => status(error) === 404);
  await assert.rejects(payouts.record(artistId, ctx.finalized.id, other.one.id, { paidOn: "2026-12-02", method: "cash" }, ctx.actor, NOW), (error) => status(error) === 404);
  await assert.rejects(controller.undo(ctx.finalized.id, ctx.one.id, other.owner, {}, other.artist.id), (error) => status(error) === 404);
  assert.deepEqual((await controller.list(other.owner, {}, other.artist.id)).owed.map((row) => row.settlementId), [other.finalized.id, other.finalized.id], "each band sees only its own shares");

  const viewer = await operator(artistId, "viewer");
  await assert.rejects(controller.record(ctx.finalized.id, ctx.one.id, { paidOn: "2026-12-02", method: "cash" }, viewer, {}, artistId), (error) => status(error) === 403);
  await assert.rejects(controller.record(ctx.finalized.id, ctx.one.id, { paidOn: "2026-12-02", method: "cash", amountMinor: 1 }, ctx.owner, {}, artistId), (error) => status(error) === 400);
  assert.equal(await client.memberSplit.count({ where: { settlementId: ctx.finalized.id, paidAt: { not: null } } }), 0, "nothing above recorded a payout");
});

test("payout calendar bounds match the band, and the show date follows its recorded timezone", async () => {
  const ctx = await band("calendar");
  const artistId = ctx.artist.id;
  const now = new Date("2026-11-21T02:00:00.000Z");
  await client.bandEvent.update({
    where: { id: ctx.finalized.eventId },
    data: { startsAt: new Date("2026-11-20T06:30:00.000Z"), timezone: "America/Los_Angeles" }
  });
  await client.settlement.update({ where: { id: ctx.finalized.id }, data: { finalizedAt: now } });
  const list = await payouts.list(artistId, now);
  assert.equal(list.today, "2026-11-20");
  assert.equal(list.owed[0].showDate, "2026-11-19");
  assert.equal(list.owed[0].finalizedOn, "2026-11-20");
  const result = await payouts.record(artistId, ctx.finalized.id, ctx.one.id, { paidOn: list.today, method: "cash" }, ctx.actor, now);
  assert.equal(result.today, list.today);
  assert.equal(result.paid[0].paidOn, "2026-11-20");
});

test("payout recording and undo roll back when their audit write fails", async () => {
  const ctx = await band("audit");
  const artistId = ctx.artist.id;
  const read = () => client.memberSplit.findUniqueOrThrow({
    where: { settlementId_bandMemberId: { settlementId: ctx.finalized.id, bandMemberId: ctx.one.id } }
  });
  const failing = new payoutsMod.MemberPayoutsService(prisma, { log: async () => { throw new Error("Fixture audit unavailable"); } });
  const input = { paidOn: "2026-12-02", method: "cash", note: "Example payout record" };
  await assert.rejects(failing.record(artistId, ctx.finalized.id, ctx.one.id, input, ctx.actor, NOW), /Fixture audit unavailable/);
  assert.equal((await read()).paidAt, null, "the failed record leaves the share owed");

  await payouts.record(artistId, ctx.finalized.id, ctx.one.id, input, ctx.actor, NOW);
  const recorded = await read();
  await assert.rejects(failing.undo(artistId, ctx.finalized.id, ctx.one.id, ctx.actor), /Fixture audit unavailable/);
  assert.deepEqual(await read(), recorded, "the failed undo leaves the payout on record");
});
