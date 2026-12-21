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
const [prismaMod, addMod] = await Promise.all([load("lib/prisma.js"), load("approvals/venue-contact-add.js")]);
const client = prismaMod.createPrismaClient();
const created = [];
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created } } });
  await client.artist.deleteMany({ where: { id: { in: created } } });
  await client.$disconnect();
});

async function band(name) {
  const artist = await client.artist.create({ data: { name, slug: `vca-${randomUUID().slice(0, 8)}` } });
  created.push(artist.id);
  const venue = await client.venue.create({ data: { artistId: artist.id, name: "Example Hall", city: "Example City" } });
  const prospect = await client.bookingProspect.create({ data: { artistId: artist.id, kind: "venue", name: "Example Hall", city: "Example City", venueId: venue.id } });
  return { id: artist.id, venue, prospect };
}
const payload = (mine, extra = {}) => ({
  bookingReplyId: "reply-1", prospectId: mine.prospect.id, venueId: null, email: "talent@example-hall.test", fullName: null,
  reason: "The reply said this address books the room.", ...extra
});
const apply = (artistId, body) => client.$transaction((tx) => addMod.applyVenueContactAdd(tx, artistId, addMod.parseVenueContactAdd(body)));

test("approved add creates one contact on this band's venue, points the prospect at it, and reuses it next time", async () => {
  const mine = await band("Example One");
  const first = await apply(mine.id, payload(mine, { email: " Talent@Example-Hall.TEST " }));
  assert.equal(first.created, true);
  assert.equal(first.prospectUpdated, true);
  const contact = await client.contact.findUniqueOrThrow({ where: { id: first.contactId } });
  assert.equal(contact.artistId, mine.id);
  assert.equal(contact.venueId, mine.venue.id);
  assert.equal(contact.email, "talent@example-hall.test");
  const prospect = await client.bookingProspect.findUniqueOrThrow({ where: { id: mine.prospect.id } });
  assert.equal(prospect.contactId, first.contactId);
  const second = await apply(mine.id, payload(mine));
  assert.equal(second.created, false);
  assert.equal(second.contactId, first.contactId);
  assert.equal(await client.contact.count({ where: { artistId: mine.id } }), 1);
});

test("another band's prospect, venue, or a blocked address is never touched", async () => {
  const mine = await band("Example One");
  const theirs = await band("Example Two");
  await assert.rejects(apply(mine.id, payload(theirs)), /prospect is gone/);
  const unlinked = await apply(mine.id, payload(mine, { prospectId: null, venueId: theirs.venue.id }));
  assert.equal((await client.contact.findUniqueOrThrow({ where: { id: unlinked.contactId } })).venueId, null);
  await client.bookingOptOut.create({ data: { artistId: mine.id, kind: "domain", value: "blocked-hall.test", source: "manual" } });
  await assert.rejects(apply(mine.id, payload(mine, { email: "talent@blocked-hall.test" })), /do-not-contact/);
  assert.equal(await client.contact.count({ where: { artistId: theirs.id } }), 0);
  assert.equal((await client.bookingProspect.findUniqueOrThrow({ where: { id: theirs.prospect.id } })).contactId, null);
});
