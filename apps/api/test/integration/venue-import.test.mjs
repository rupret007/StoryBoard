import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { AuditService } from "../../dist/audit/audit.service.js";
import { createPrismaClient } from "../../dist/lib/prisma.js";
import { VenuesService } from "../../dist/venues/venues.service.js";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const client = createPrismaClient();
after(() => client.$disconnect());

test("database integration: a late audit failure rolls back the venue, contact, and audit", async (t) => {
  const artistId = randomUUID();
  const operator = { id: randomUUID(), email: "operator@example.com", name: null };
  const where = { artistId };
  const rows = [{ name: "Example Hall", city: "Sample City", bookingEmail: "booking@example.com" }];
  t.after(async () => {
    await client.auditEvent.deleteMany({ where });
    await client.artist.deleteMany({ where: { id: artistId } });
    await client.operator.deleteMany({ where: { id: operator.id } });
  });

  const prisma = { client: {
    venue: client.venue,
    // Seed the fixtures in the same real transaction so parallel suites' resets
    // cannot remove them between setup and import.
    $transaction: (run, options) => client.$transaction(async (tx) => {
      await tx.artist.create({ data: { id: artistId, slug: `test-band-${artistId}`, name: "Test Band" } });
      await tx.operator.create({ data: operator });
      return run(tx);
    }, options)
  } };
  const audit = new AuditService({ client });
  const auditError = new Error("Example audit failure");
  const venues = new VenuesService(prisma, {
    log: async (input, tx) => {
      assert.ok(tx);
      const venue = await tx.venue.findFirstOrThrow({ where });
      const contact = await tx.contact.findFirstOrThrow({ where: { artistId, venueId: venue.id } });
      assert.equal(contact.email, rows[0].bookingEmail);
      await audit.log(input, tx);
      assert.equal(await tx.auditEvent.count({ where }), 1);
      throw auditError;
    }
  });

  const { planHash } = await venues.importRows(artistId, { dryRun: true, rows }, operator);
  await assert.rejects(
    venues.importRows(artistId, { dryRun: false, rows, expectedPlanHash: planHash }, operator),
    auditError
  );
  assert.equal(await client.venue.count({ where }), 0);
  assert.equal(await client.contact.count({ where }), 0);
  assert.equal(await client.auditEvent.count({ where }), 0);
});
