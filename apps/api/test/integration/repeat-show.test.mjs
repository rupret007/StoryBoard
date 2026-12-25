import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import operationsMod from "../../dist/operations/operations.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const start = "2031-04-12T01:00:00.000Z";
const later = "2031-04-12T03:00:00.000Z";

async function setup(t) {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `repeat-show-${suffix}` } });
  const other = await client.artist.create({ data: { name: "Other Band", slug: `repeat-show-other-${suffix}` } });
  const actor = await client.operator.create({ data: { email: `repeat-show-${suffix}@example.test` } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: [artist.id, other.id] } } });
    await client.artist.deleteMany({ where: { id: { in: [artist.id, other.id] } } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: actor.id, role: "owner" } });
  await client.artistMembership.create({ data: { artistId: other.id, operatorId: actor.id, role: "owner" } });
  const operations = new operationsMod.OperationsService(prisma, new auditMod.AuditService(prisma));
  const draft = (title, startsAt, extra = {}) => ({
    type: "gig", status: "draft", title, startsAt, timezone: "America/Chicago", currency: "USD", ...extra
  });
  return { client, artist, other, actor, operations, draft };
}

test("adding the same title and start twice keeps one draft unless the person asks for another", async (t) => {
  const { client, artist, other, actor, operations, draft } = await setup(t);
  const first = await operations.createEvent(artist.id, draft("Night Market", start), actor.email, actor.id);
  const again = await operations.createEvent(artist.id, draft("Night Market", start), actor.email, actor.id);
  assert.equal(again.id, first.id);
  assert.equal(again.alreadyRecorded, true);
  assert.equal(await client.bandEvent.count({ where: { artistId: artist.id, title: "Night Market" } }), 1);

  const [left, right] = await Promise.all([
    operations.createEvent(artist.id, draft("Late Set", later), actor.email, actor.id),
    operations.createEvent(artist.id, draft("Late Set", later), actor.email, actor.id)
  ]);
  assert.equal(left.id, right.id);
  assert.equal(await client.bandEvent.count({ where: { artistId: artist.id, title: "Late Set" } }), 1);

  const matinee = await operations.createEvent(artist.id, draft("Sunday Matinee", "2031-04-12T18:00:00.000Z"), actor.email, actor.id);
  const evening = await operations.createEvent(artist.id, draft("Sunday Evening", "2031-04-13T01:00:00.000Z"), actor.email, actor.id);
  assert.notEqual(matinee.id, evening.id);
  assert.equal(await client.bandEvent.count({ where: { artistId: artist.id, startsAt: { gte: new Date("2031-04-12T00:00:00.000Z"), lt: new Date("2031-04-14T00:00:00.000Z") } } }), 4);

  const foreign = await operations.createEvent(other.id, draft("Night Market", start), actor.email, actor.id);
  assert.notEqual(foreign.id, first.id);

  const chosen = await operations.createEvent(artist.id, draft("Night Market", start, { allowDuplicate: true }), actor.email, actor.id);
  assert.notEqual(chosen.id, first.id);
  assert.equal(chosen.alreadyRecorded, undefined);
  assert.equal(await client.bandEvent.count({ where: { artistId: artist.id, title: "Night Market" } }), 2);
});

test("confirming a show names a leftover copy instead of treating it as a different date conflict", async (t) => {
  const { client, artist, actor, operations, draft } = await setup(t);
  const first = await operations.createEvent(artist.id, draft("Night Market", start), actor.email, actor.id);
  await client.bandEvent.create({
    data: {
      artistId: artist.id, type: "gig", status: "draft", title: "Night Market",
      startsAt: new Date(start), timezone: "America/Chicago", currency: "USD"
    }
  });
  await assert.rejects(
    () => operations.patchEvent(artist.id, first.id, { status: "confirmed" }, actor.email, actor.id),
    (error) => error?.getStatus?.() === 409 && /copy of this show/.test(error.message) && /Night Market/.test(error.message)
  );
  const confirmed = await operations.patchEvent(artist.id, first.id, { status: "confirmed", acknowledgeConflicts: true }, actor.email, actor.id);
  assert.equal(confirmed.status, "confirmed");

  const otherNight = await operations.createEvent(artist.id, draft("Hall Show", "2031-05-01T01:00:00.000Z"), actor.email, actor.id);
  await operations.createEvent(artist.id, draft("Club Show", "2031-05-01T03:00:00.000Z"), actor.email, actor.id);
  await assert.rejects(
    () => operations.patchEvent(artist.id, otherNight.id, { status: "confirmed" }, actor.email, actor.id),
    (error) => error?.getStatus?.() === 409 && /Club Show/.test(error.message) && !/copy of this show/.test(error.message)
  );
});

test("two rehearsals at the same start keep both rooms and notes", async (t) => {
  const { client, artist, actor, operations } = await setup(t);
  const slot = { title: "Rehearsal", startsAt: "2031-06-01T23:00:00.000Z", endsAt: "2031-06-02T01:00:00.000Z", timezone: "America/Chicago" };
  const first = await operations.createRehearsal(artist.id, { ...slot, locationName: "Studio A", notes: "horns" }, actor.email, actor.id);
  const second = await operations.createRehearsal(artist.id, { ...slot, locationName: "Studio B", notes: "rhythm" }, actor.email, actor.id);
  assert.notEqual(second.event.id, first.event.id);
  assert.equal(second.event.alreadyRecorded, undefined);
  const rows = await client.bandEvent.findMany({
    where: { artistId: artist.id, type: "rehearsal" },
    orderBy: { createdAt: "asc" },
    select: { locationName: true, productionNotes: true }
  });
  assert.deepEqual(rows, [
    { locationName: "Studio A", productionNotes: "horns" },
    { locationName: "Studio B", productionNotes: "rhythm" }
  ]);
});
