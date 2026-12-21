import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const loaded = await import(pathToFileURL(join(dir, "../../dist/lib/prisma.js")).href);
const clientMod = loaded.default ?? loaded;
const client = clientMod.createPrismaClient();
const artists = [];

after(async () => {
  if (artists.length) await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  if (artists.length) await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.$disconnect();
});

async function band(label) {
  const artist = await client.artist.create({
    data: { name: `Example ${label}`, slug: `example-network-${label}-${randomUUID().slice(0, 8)}` }
  });
  artists.push(artist.id);
  return artist;
}

test("a bill commitment cannot use another band's connection or move between bands", async () => {
  const a = await band("a");
  const b = await band("b");
  const connection = await client.networkConnection.create({ data: { artistId: a.id, name: "Local", nameKey: "local", kind: "band" } });
  const data = { artistId: b.id, connectionId: connection.id, status: "confirmed" };
  await assert.rejects(client.billCommitment.create({ data }), /different band/);
  const saved = await client.billCommitment.create({ data: { ...data, artistId: a.id } });
  await assert.rejects(client.billCommitment.update({ where: { id: saved.id }, data: { artistId: b.id } }), /different band/);
});
