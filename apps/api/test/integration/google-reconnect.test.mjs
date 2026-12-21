import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { createPrismaClient } from "../../dist/lib/prisma.js";
import resolverMod from "../../dist/integrations/adapter-registry.resolver.js";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

const { AdapterRegistryResolver } = resolverMod;
process.env.DATABASE_URL = requireTestDatabaseUrl();
const client = createPrismaClient();
after(() => client.$disconnect());

const config = { get: (key) => ({ GOOGLE_CLIENT_ID: "synthetic-client", GOOGLE_CLIENT_SECRET: "synthetic-secret" })[key] };
const secretBox = { configured: () => true, decryptJson: () => ({ v: 1, refreshToken: "synthetic-refresh" }) };

test("database integration: a revoked Google grant flips only this band to reconnect_required and keeps its secrets", async (t) => {
  const mine = randomUUID();
  const other = randomUUID();
  t.after(async () => { await client.auditEvent.deleteMany({ where: { artistId: { in: [mine, other] } } }); await client.artist.deleteMany({ where: { id: { in: [mine, other] } } }); });
  for (const id of [mine, other]) {
    await client.artist.create({ data: { id, slug: `test-band-${id}`, name: "Test Band" } });
    await client.integrationConnection.create({ data: {
      artistId: id, provider: "google", status: "active", scopes: ["https://www.googleapis.com/auth/gmail.compose"],
      encryptedSecrets: { blob: "synthetic-encrypted-fixture" }
    } });
  }
  const resolver = new AdapterRegistryResolver(config, { client }, secretBox);
  assert.equal(await resolver.artistHasGoogleConnection(mine), true);
  assert.equal((await resolver.resolveForArtist(mine)).gmail.mode, "real");

  const observed = await client.integrationConnection.findUniqueOrThrow({ where: { artistId_provider: { artistId: mine, provider: "google" } } });
  assert.equal(await resolver.markReconnectRequired(mine, observed.updatedAt), true);
  const row = await client.integrationConnection.findUniqueOrThrow({ where: { artistId_provider: { artistId: mine, provider: "google" } } });
  assert.equal(row.status, "reconnect_required");
  assert.deepEqual(row.encryptedSecrets, { blob: "synthetic-encrypted-fixture" }, "nothing is deleted; reconnect replaces it");
  assert.equal(await resolver.artistHasGoogleConnection(mine), false, "sends refuse until an owner reconnects");
  assert.equal(await resolver.markReconnectRequired(mine, observed.updatedAt), false, "already marked: no second change");

  const untouched = await client.integrationConnection.findUniqueOrThrow({ where: { artistId_provider: { artistId: other, provider: "google" } } });
  assert.equal(untouched.status, "active", "the other band is not affected");

  // Reconnect (the OAuth callback upserts status active) brings it straight back.
  await client.integrationConnection.update({ where: { id: row.id }, data: { status: "active", updatedAt: new Date(observed.updatedAt.getTime() + 1000) } });
  assert.equal(await resolver.artistHasGoogleConnection(mine), true);
  assert.equal(await resolver.markReconnectRequired(mine, observed.updatedAt), false, "a stale failure cannot invalidate a reconnected grant");
  assert.equal(await resolver.artistHasGoogleConnection(mine), true);
});
