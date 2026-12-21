import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const load = async path => (await import(`../../dist/${path}.js`)).default;
const { createPrismaClient } = await load("lib/prisma");
const { AuditService } = await load("audit/audit.service");
const { MembershipService } = await load("auth/membership.service");
const { RolePolicyService } = await load("auth/role-policy.service");
const { BandPreferencesService, loadBandVoiceContext } = await load("band-preferences/band-preferences.service");
const { BandPreferencesController } = await load("band-preferences/band-preferences.controller");
const { AskStoryBoardService } = await load("manager/ask-storyboard.service");

test("owner changes are isolated, audited, bounded and visible to members and Ask", async t => {
  const client = createPrismaClient();
  const prisma = { client };
  const audit = new AuditService(prisma);
  const service = new BandPreferencesService(prisma, audit);
  const controller = new BandPreferencesController(service, new MembershipService(prisma), new RolePolicyService(prisma));
  const ask = new AskStoryBoardService(prisma, audit);
  const ids = [randomUUID(), randomUUID()];
  const [a, b] = ids;
  const operators = [];
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: ids } } });
    await client.artist.deleteMany({ where: { id: { in: ids } } });
    await client.operator.deleteMany({ where: { id: { in: operators } } });
    await client.$disconnect();
  });
  for (const id of ids) await client.artist.create({ data: { id, slug: id, name: "Voice test" } });
  async function member(artistId, role) {
    const op = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
    operators.push(op.id);
    await client.artistMembership.create({ data: { artistId, operatorId: op.id, role } });
    return [op, {}, artistId];
  }
  const owner = await member(a, "owner");
  const other = await member(b, "owner");
  const status = code => error => error.getStatus() === code;
  assert.equal((await controller.get(...owner)).preferences.noDashes, true);
  await controller.save({ writingVoice: "punk", blackoutDays: [2], minimumPay: 400 }, ...owner);
  const rule = await controller.add({ text: "  Keep Sundays free  " }, ...owner);
  assert.equal(rule.text, "Keep Sundays free");
  for (const role of ["member", "viewer"]) {
    const reader = await member(a, role);
    const result = await controller.get(...reader);
    assert.equal(result.canEdit, false);
    assert.equal(result.memoryRules[0].id, rule.id);
    await assert.rejects(controller.save({ noDashes: false }, ...reader), status(403));
    await assert.rejects(controller.add({ text: "Another" }, ...reader), status(403));
    await assert.rejects(controller.edit(rule.id, { enabled: false }, ...reader), status(403));
    await assert.rejects(controller.remove(rule.id, ...reader), status(403));
  }
  await assert.rejects(controller.get(other[0], {}, a), status(403));
  assert.deepEqual((await controller.get(...other)).memoryRules, []);
  await assert.rejects(controller.edit(rule.id, { text: "Wrong band" }, ...other), status(404));
  await assert.rejects(controller.remove(rule.id, ...other), status(404));
  await assert.rejects(controller.add({ text: "bad\nrule" }, ...owner), status(400));
  await assert.rejects(controller.save({ artistId: b }, ...owner), status(400));
  await controller.edit(rule.id, { text: "Avoid festivals" }, ...owner);
  const answer = await ask.ask(a, owner[0], "What does Duder remember about us?");
  assert.match(answer.answer, /punk.*Tuesday.*Avoid festivals/s);
  assert.match(answer.citations[0].href, /^\/settings/);
  await controller.edit(rule.id, { enabled: false }, ...owner);
  assert.deepEqual((await loadBandVoiceContext(client, a)).memoryRules, []);
  assert.doesNotMatch((await ask.ask(a, owner[0], "What are our band rules?")).answer, /Avoid festivals/);
  await controller.remove(rule.id, ...owner);
  assert.deepEqual((await controller.get(...owner)).memoryRules, []);
  const logs = await client.auditEvent.findMany({ where: { artistId: a } });
  assert.ok(logs.length >= 7);
  assert.doesNotMatch(JSON.stringify(logs), /Avoid festivals|Keep Sundays/);
  await client.bandMemoryRule.createMany({ data: Array.from({ length: 49 }, () => ({
    artistId: a, text: "Existing rule", createdByOperatorId: owner[0].id
  })) });
  const results = await Promise.allSettled([1, 2].map(() => controller.add({ text: "Final rule" }, ...owner)));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.getStatus(), 400);
  assert.equal(await client.bandMemoryRule.count({ where: { artistId: a } }), 50);
});
