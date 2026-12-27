import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import operationsMod from "../../dist/operations/operations.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const BANDS = 5;
const ROUNDS = 30;
const start = "2031-05-10T01:00:00.000Z";

test("five bands saving their own shows at the same moment never refuse a save", async (t) => {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const actor = await client.operator.create({ data: { email: `show-save-other-band-${suffix}@example.test` } });
  const artistIds = [];
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: artistIds } } });
    await client.artist.deleteMany({ where: { id: { in: artistIds } } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  const operations = new operationsMod.OperationsService(prisma, new auditMod.AuditService(prisma));
  const shows = [];
  for (let band = 0; band < BANDS; band++) {
    const artist = await client.artist.create({ data: { name: `Band ${band}`, slug: `show-save-other-band-${suffix}-${band}` } });
    artistIds.push(artist.id);
    await client.artistMembership.create({ data: { artistId: artist.id, operatorId: actor.id, role: "owner" } });
    const show = await operations.createEvent(artist.id, {
      type: "gig", status: "hold", title: `Show ${band}`, startsAt: start, timezone: "America/Chicago", currency: "USD"
    }, actor.email, actor.id);
    shows.push({ artistId: artist.id, id: show.id });
  }

  let saves = 0;
  const refusals = [];
  for (let round = 0; round < ROUNDS; round++) {
    // Every save moves the show between hold and confirmed on the same date, the
    // save that runs the date review.
    const status = round % 2 === 0 ? "confirmed" : "hold";
    const results = await Promise.allSettled(shows.map(({ artistId, id }) =>
      operations.patchEvent(artistId, id, { title: `Show renamed ${round}`, status }, actor.email, actor.id)));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") refusals.push(`round ${round} band ${index}: ${result.reason?.message}`);
      else saves++;
    }
  }

  assert.deepEqual(refusals, [], "a show save was refused because of another band's save");
  assert.equal(saves, BANDS * ROUNDS);
  // Every save is on the record once, and nothing but these saves was written.
  const history = await client.auditEvent.count({
    where: { artistId: { in: artistIds }, aggregateType: "BandEvent", action: "event.updated" }
  });
  assert.equal(history, saves);
  for (const { artistId, id } of shows) {
    const row = await client.bandEvent.findUniqueOrThrow({ where: { id } });
    assert.equal(row.title, `Show renamed ${ROUNDS - 1}`);
    assert.equal(row.artistId, artistId);
  }
});
