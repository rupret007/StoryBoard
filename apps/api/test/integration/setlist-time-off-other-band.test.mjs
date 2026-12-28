import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import operationsMod from "../../dist/operations/operations.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

async function setup(t, bands = 2) {
  const client = prismaMod.createPrismaClient();
  const suffix = randomUUID();
  const actor = await client.operator.create({ data: { email: `save-${suffix}@example.test` } });
  const artistIds = [];
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: artistIds } } });
    await client.artist.deleteMany({ where: { id: { in: artistIds } } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  for (let band = 0; band < bands; band++) {
    const artist = await client.artist.create({ data: { name: `Band ${band}`, slug: `save-${suffix}-${band}` } });
    artistIds.push(artist.id);
    await client.artistMembership.create({ data: { artistId: artist.id, operatorId: actor.id, role: "member" } });
  }
  const audit = new auditMod.AuditService({ client });
  const service = (db = client) => new operationsMod.OperationsService({ client: db }, audit);
  return { client, actor, artistIds, service };
}

// Reproduce the table-wide predicate locks of a small table even if an earlier
// test left enough rows for PostgreSQL to prefer an index scan.
function withSequentialScans(client) {
  return {
    $transaction: (work, options) => client.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL enable_indexscan = off`;
      await tx.$executeRaw`SET LOCAL enable_bitmapscan = off`;
      return work(tx);
    }, options)
  };
}

test("a setlist edit survives another band's commit while replacing its running order", async (t) => {
  const { client, actor, artistIds, service } = await setup(t);
  const operations = service();
  const lists = await Promise.all(artistIds.map((artistId) => operations.createSetlist(artistId, {
    name: "Friday", status: "draft", items: [{ itemType: "note", label: "Old" }]
  }, actor.email, actor.id)));
  const save = (db, band) => service(withSequentialScans(db)).patchSetlist(artistIds[band], lists[band].id, {
    expectedUpdatedAt: lists[band].updatedAt.toISOString(),
    items: [{ itemType: "note", label: `Intro ${band}` }, { itemType: "break", label: "Interval" }]
  }, actor.email, actor.id);

  // Commit the other band's running order after the first DELETE, before its INSERT.
  let other;
  let attempts = 0;
  const first = client.$extends({ query: { setlistItem: {
    async createMany({ args, query }) {
      attempts++;
      other ??= await save(client, 1);
      return query(args);
    }
  } } });
  const saved = await save(first, 0);
  assert.equal(attempts, 2, "the first band's running order was replayed");
  for (const [band, receipt] of [saved, other].entries()) {
    const id = lists[band].id;
    const row = await client.setlist.findUniqueOrThrow({
      where: { id }, include: { items: { orderBy: { sortOrder: "asc" } } }
    });
    assert.equal(row.artistId, artistIds[band]);
    assert.deepEqual(row.updatedAt, receipt.updatedAt);
    assert.deepEqual(row.items.map(item => item.label), [`Intro ${band}`, "Interval"]);
    assert.equal(await client.auditEvent.count({
      where: { artistId: artistIds[band], aggregateId: id, action: "setlist.updated" }
    }), 1);
  }
});

test("recurring time off saves when another band commits between the rule count and insert", async (t) => {
  const { client, actor, artistIds, service } = await setup(t);
  const members = await Promise.all(artistIds.map(artistId =>
    client.bandMember.create({ data: { artistId, name: "Drummer" } })));
  const save = (db, band) => service(withSequentialScans(db)).addTimeOffRule(artistIds[band], {
    bandMemberId: members[band].id, startsOn: "2031-05-10", frequency: "weekly", weekday: band
  }, actor.email, actor.id);

  let other;
  let attempts = 0;
  const first = client.$extends({ query: { memberUnavailabilityRule: {
    async create({ args, query }) {
      attempts++;
      other ??= await save(client, 1);
      return query(args);
    }
  } } });
  const saved = await save(first, 0);
  assert.equal(attempts, 2, "the first band's rule was replayed");
  for (const [band, receipt] of [saved, other].entries()) {
    const artistId = artistIds[band];
    const rules = await client.memberUnavailabilityRule.findMany({ where: { artistId } });
    assert.equal(rules.length, 1);
    assert.equal(rules[0].id, receipt.id);
    assert.equal(rules[0].bandMemberId, members[band].id);
    assert.equal(rules[0].weekday, band);
    assert.equal(await client.auditEvent.count({ where: { artistId, action: "member.unavailability_rule_added" } }), 1);
  }
});

test("five bands saving running orders and recurring time off at once each get one audit per save", async (t) => {
  const { client, actor, artistIds, service } = await setup(t, 5);
  const api = service();
  const bands = await Promise.all(artistIds.map(async (artistId) => ({
    artistId,
    list: await api.createSetlist(artistId, { name: "Friday", status: "draft", items: [] }, actor.email, actor.id),
    member: await client.bandMember.create({ data: { artistId, name: "Drummer" } })
  })));
  const rounds = 10;
  const failures = [];
  for (let round = 1; round <= rounds; round++) {
    const saves = await Promise.allSettled(bands.flatMap(band => [
      api.patchSetlist(band.artistId, band.list.id, {
        expectedUpdatedAt: band.list.updatedAt.toISOString(), items: [{ itemType: "note", label: `Intro ${round}` }]
      }, actor.email, actor.id).then(list => { band.list = list; }),
      api.addTimeOffRule(band.artistId, {
        bandMemberId: band.member.id, startsOn: "2031-05-10", frequency: "monthly", dayOfMonth: round
      }, actor.email, actor.id)
    ]));
    for (const result of saves) {
      if (result.status === "rejected") failures.push(result.reason.cause?.originalCode ?? result.reason.message);
    }
  }
  assert.deepEqual(failures, []);
  for (const { artistId } of bands) {
    for (const action of ["setlist.updated", "member.unavailability_rule_added"]) {
      assert.equal(await client.auditEvent.count({ where: { artistId, action } }), rounds);
    }
  }
});

test("a replay still respects a real setlist edit and the twentieth time-off rule", async (t) => {
  const { client, actor, artistIds: [artistId], service } = await setup(t, 1);
  const api = service();
  const list = await api.createSetlist(artistId, { name: "Friday", status: "draft", items: [] }, actor.email, actor.id);
  const edit = (label) => ({ expectedUpdatedAt: list.updatedAt.toISOString(), items: [{ itemType: "note", label }] });
  const member = await client.bandMember.create({ data: { artistId, name: "Drummer" } });
  const rule = { bandMemberId: member.id, startsOn: "2031-05-10", frequency: "monthly" };
  await client.memberUnavailabilityRule.createMany({
    data: Array.from({ length: 19 }, (_, i) => ({ artistId, ...rule, startsOn: new Date(rule.startsOn), dayOfMonth: i + 1 }))
  });

  let edited, added;
  const delayed = service(client.$extends({ query: {
    setlistItem: {
      async deleteMany({ args, query }) {
        edited ??= await api.patchSetlist(artistId, list.id, edit("Winner"), actor.email, actor.id);
        return query(args);
      }
    },
    memberUnavailabilityRule: {
      async create({ args, query }) {
        added ??= await api.addTimeOffRule(artistId, { ...rule, dayOfMonth: 20 }, actor.email, actor.id);
        return query(args);
      }
    }
  } }));
  await assert.rejects(delayed.patchSetlist(artistId, list.id, edit("Stale"), actor.email, actor.id),
    error => error.getStatus?.() === 409 && /changed since you opened it/.test(error.message));
  await assert.rejects(delayed.addTimeOffRule(artistId, { ...rule, dayOfMonth: 21 }, actor.email, actor.id),
    error => error.getStatus?.() === 409 && /up to 20/.test(error.message));
  assert.deepEqual(await client.setlistItem.findMany({ where: { setlistId: list.id } }), edited.items.map(({ song, ...item }) => item));
  assert.equal(await client.memberUnavailabilityRule.count({ where: { artistId } }), 20);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "setlist.updated" } }), 1);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "member.unavailability_rule_added" } }), 1);
});

function abortAfterAudit(client, service) {
  let attempts = 0;
  const api = service(client.$extends({ query: { auditEvent: {
    async create({ args, query }) {
      await query(args);
      attempts++;
      throw Object.assign(new Error("serialization abort"), { code: "P2034" });
    }
  } } }));
  return { api, attempts: () => attempts };
}

test("repeated serialization aborts never tell the editor its saved version changed", async (t) => {
  const { client, actor, artistIds: [artistId], service } = await setup(t, 1);
  const list = await service().createSetlist(artistId, { name: "Friday", status: "draft", items: [] }, actor.email, actor.id);
  const { api, attempts } = abortAfterAudit(client, service);
  await assert.rejects(api.patchSetlist(artistId, list.id, {
    expectedUpdatedAt: list.updatedAt.toISOString(), name: "New name"
  }, actor.email, actor.id), error => error.getStatus?.() === 503 && !/changed/i.test(error.message));
  assert.equal(attempts(), 3);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "setlist.updated" } }), 0);
  assert.deepEqual(await client.setlist.findUniqueOrThrow({ where: { id: list.id }, select: { updatedAt: true } }),
    { updatedAt: list.updatedAt });
});

test("three aborted time-off attempts leave no rule or audit and ask the member to retry", async (t) => {
  const { client, actor, artistIds: [artistId], service } = await setup(t, 1);
  const member = await client.bandMember.create({ data: { artistId, name: "Drummer" } });
  const { api, attempts } = abortAfterAudit(client, service);
  await assert.rejects(api.addTimeOffRule(artistId, {
    bandMemberId: member.id, startsOn: "2031-05-10", frequency: "weekly", weekday: 5
  }, actor.email, actor.id), error => error.getStatus?.() === 503 && /try again/i.test(error.message) && !/changed/i.test(error.message));
  assert.equal(attempts(), 3);
  assert.equal(await client.memberUnavailabilityRule.count({ where: { artistId } }), 0);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "member.unavailability_rule_added" } }), 0);
});

test("a blocked final setlist attempt asks the editor to try again", async (t) => {
  const { client, actor, artistIds: [artistId], service } = await setup(t, 1);
  const list = await service().createSetlist(artistId, { name: "Friday", status: "draft", items: [] }, actor.email, actor.id);
  let attempts = 0;
  const api = service(client.$extends({ query: { setlist: {
    async findFirst({ args, query }) {
      if (++attempts <= 2) throw Object.assign(new Error("serialization abort"), { code: "P2034" });
      return query(args);
    }
  } } }));

  await client.$transaction(async (writer) => {
    await writer.$executeRaw`LOCK TABLE "SetlistItem" IN ROW EXCLUSIVE MODE`;
    await assert.rejects(api.patchSetlist(artistId, list.id, {
      expectedUpdatedAt: list.updatedAt.toISOString(), name: "New name"
    }, actor.email, actor.id), error => error.getStatus?.() === 503 && /try again/i.test(error.message));
  }, { timeout: 8000 });
  assert.equal(attempts, 2, "the blocked save must stop before the final read");
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "setlist.updated" } }), 0);
});
