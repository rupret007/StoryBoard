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

test("database triggers reject a networking row that points at another band", async () => {
  const left = await band("left");
  const right = await band("right");
  const contact = await client.contact.create({
    data: { artistId: right.id, fullName: "Other booker", email: `other-${randomUUID().slice(0, 8)}@example.com` }
  });
  const venue = await client.venue.create({ data: { artistId: right.id, name: "Other Room", city: "Dallas" } });
  const own = await client.networkConnection.create({
    data: { artistId: left.id, kind: "band", name: "Own Band", nameKey: `own-${randomUUID().slice(0, 8)}` }
  });
  await assert.rejects(
    () => client.networkConnection.create({
      data: { artistId: left.id, kind: "band", name: "Cross Contact", nameKey: `cross-${randomUUID().slice(0, 8)}`, contactId: contact.id }
    }),
    /different band/
  );
  await assert.rejects(
    () => client.networkConnectionVenue.create({ data: { connectionId: own.id, venueId: venue.id, relation: "played" } }),
    /different band/
  );
  await assert.rejects(
    () => client.networkTouch.create({
      data: {
        artistId: right.id, connectionId: own.id, kind: "note", occurredAt: new Date(), summary: "Cross touch"
      }
    }),
    /different band/
  );
  await assert.rejects(
    () => client.networkLedgerEntry.create({
      data: {
        artistId: right.id, connectionId: own.id, direction: "we_owe", what: "a slot", openedOn: new Date()
      }
    }),
    /different band/
  );
});
