import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bandRulesPatchSchema } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, rulesMod] = await Promise.all([load("lib/prisma.js"), load("booking/band-rules.service.js")]);

const client = prismaMod.createPrismaClient();
const service = new rulesMod.BandRulesService({ client });
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

async function band(label) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-rules-${label}-${suffix}` } });
  created.artists.push(artist.id);
  const operator = await client.operator.create({ data: { email: `owner-${suffix}@example.test` } });
  created.operators.push(operator.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  return { artist, actor: { actorLabel: operator.email, actorOperatorId: operator.id } };
}

test("rules start empty, every change needs owner approval again, and bands never see each other's rules", async () => {
  const ctx = await band("a");
  const other = await band("b");
  const artistId = ctx.artist.id;

  const empty = await service.get(artistId);
  assert.equal(empty.configured, false);
  assert.equal(empty.approved, false);
  assert.equal(empty.rules.feeFloorMinor, null);
  assert.deepEqual(empty.facts, []);
  assert.equal(await client.bandBookingRules.count({ where: { artistId } }), 0, "reading never creates rules");
  await assert.rejects(service.approve(artistId, new Date().toISOString(), ctx.actor), /Set the rules before approving/);

  const saved = await service.update(artistId, bandRulesPatchSchema.parse({
    feeFloorMinor: 40000, preferredNights: [6, 5], playbook: [{ topic: "Backline", answer: "We bring our own amps." }]
  }), ctx.actor);
  assert.equal(saved.configured, true);
  assert.equal(saved.approved, false, "new rules wait for an owner");
  assert.deepEqual(saved.rules.preferredNights, [5, 6]);
  assert.deepEqual(saved.rules.playbook, [{ topic: "Backline", answer: "We bring our own amps." }]);
  assert.deepEqual(saved.facts, ["Fee floor: $400.00", "Preferred nights: Friday, Saturday"]);
  assert.equal(saved.rules.maxDriveMinutes, null, "untouched rules stay unset");

  await assert.rejects(service.approve(artistId, "2020-01-01T00:00:00.000Z", ctx.actor), /changed after you reviewed/);
  const approved = await service.approve(artistId, saved.updatedAt, ctx.actor);
  assert.equal(approved.approved, true);
  const again = await service.approve(artistId, saved.updatedAt, ctx.actor);
  assert.equal(again.approved, true, "approving twice is harmless");
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "band_rules.approved" } }), 1);

  const changed = await service.update(artistId, { maxDriveMinutes: 90 }, ctx.actor);
  assert.equal(changed.approved, false, "any change goes back to the owner");
  assert.equal(changed.rules.feeFloorMinor, 40000, "a partial change keeps the other rules");
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "band_rules.updated" } }), 2);
  const audit = await client.auditEvent.findFirst({ where: { artistId, action: "band_rules.updated" }, orderBy: { createdAt: "desc" } });
  assert.deepEqual(audit.metadata, { fields: ["maxDriveMinutes"] });

  const check = await service.check(artistId, { feeMinor: 30000, currency: "USD", date: "2027-03-10", driveMinutes: 60 });
  assert.equal(check.approved, false);
  assert.equal(check.needsPerson, true);
  assert.deepEqual(check.checks.map((item) => [item.rule, item.status]), [["fee_floor", "warn"], ["night", "warn"], ["drive", "ok"], ["set_length", "unset"]]);

  const otherView = await service.get(other.artist.id);
  assert.equal(otherView.configured, false);
  assert.equal((await service.check(other.artist.id, { feeMinor: 1, currency: "USD", date: null })).checks[0].status, "unset");
  assert.equal(await client.bandBookingRules.count({ where: { artistId: other.artist.id } }), 0);
  const latest = await service.approve(artistId, changed.updatedAt, ctx.actor);
  assert.equal(latest.approved, true);
  await assert.rejects(service.approve(artistId, saved.updatedAt, ctx.actor), /changed after you reviewed/);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "band_rules.approved" } }), 2);
});
