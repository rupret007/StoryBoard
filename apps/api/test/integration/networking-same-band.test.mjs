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

const tag = () => randomUUID().slice(0, 8);

test("database triggers reject UPDATEs that move a networking row to another band", async () => {
  const left = await band("upd-left");
  const right = await band("upd-right");
  const rightContact = await client.contact.create({
    data: { artistId: right.id, fullName: "Other booker", email: `other-${tag()}@example.com` }
  });
  const rightVenue = await client.venue.create({ data: { artistId: right.id, name: "Other Room", city: "Dallas" } });
  const rightConnection = await client.networkConnection.create({
    data: { artistId: right.id, kind: "band", name: "Right Band", nameKey: `right-${tag()}` }
  });
  const rightApproval = await client.approvalRequest.create({
    data: { artistId: right.id, title: "Example draft", actionType: "outbound_email_batch", payload: {} }
  });
  const leftContact = await client.contact.create({
    data: { artistId: left.id, fullName: "Own booker", email: `own-${tag()}@example.com` }
  });
  const leftVenue = await client.venue.create({ data: { artistId: left.id, name: "Own Room", city: "Dallas" } });
  const leftApproval = await client.approvalRequest.create({
    data: { artistId: left.id, title: "Own draft", actionType: "outbound_email_batch", payload: {} }
  });
  const own = await client.networkConnection.create({
    data: { artistId: left.id, kind: "band", name: "Own Band", nameKey: `own-${tag()}`, contactId: leftContact.id }
  });
  await client.networkConnectionVenue.create({ data: { connectionId: own.id, venueId: leftVenue.id, relation: "played" } });
  const touch = await client.networkTouch.create({
    data: { artistId: left.id, connectionId: own.id, kind: "starter_drafted", occurredAt: new Date(), summary: "Own touch", approvalRequestId: leftApproval.id }
  });
  const entry = await client.networkLedgerEntry.create({
    data: { artistId: left.id, connectionId: own.id, direction: "we_owe", what: "a slot", openedOn: new Date() }
  });
  const linkKey = { connectionId_venueId: { connectionId: own.id, venueId: leftVenue.id } };

  await assert.rejects(() => client.networkConnection.update({ where: { id: own.id }, data: { contactId: rightContact.id } }), /different band/);
  await assert.rejects(() => client.networkConnection.update({ where: { id: own.id }, data: { introducedById: rightConnection.id } }), /different band/);
  await assert.rejects(() => client.networkTouch.update({ where: { id: touch.id }, data: { approvalRequestId: rightApproval.id } }), /different band/);
  await assert.rejects(() => client.networkTouch.update({ where: { id: touch.id }, data: { connectionId: rightConnection.id } }), /different band/);
  await assert.rejects(() => client.networkConnectionVenue.update({ where: linkKey, data: { venueId: rightVenue.id } }), /different band/);
  await assert.rejects(() => client.networkConnectionVenue.update({ where: linkKey, data: { connectionId: rightConnection.id } }), /different band/);
  await assert.rejects(() => client.networkLedgerEntry.update({ where: { id: entry.id }, data: { connectionId: rightConnection.id } }), /different band/);

  // Nothing moved, and a same-band update still works.
  const after = await client.networkConnection.findUniqueOrThrow({ where: { id: own.id } });
  assert.equal(after.contactId, leftContact.id);
  assert.equal(after.introducedById, null);
  assert.equal((await client.networkTouch.findUniqueOrThrow({ where: { id: touch.id } })).approvalRequestId, leftApproval.id);
  assert.equal((await client.networkLedgerEntry.findUniqueOrThrow({ where: { id: entry.id } })).connectionId, own.id);
  assert.equal((await client.networkConnectionVenue.findUniqueOrThrow({ where: linkKey })).venueId, leftVenue.id);
  await client.networkConnection.update({ where: { id: own.id }, data: { notes: "still fine" } });
});

test("database triggers refuse a parent that changes band under linked networking rows", async () => {
  const left = await band("parent-left");
  const right = await band("parent-right");
  const contact = await client.contact.create({ data: { artistId: left.id, fullName: "Own booker", email: `own-${tag()}@example.com` } });
  const spare = await client.contact.create({ data: { artistId: left.id, fullName: "Unlinked", email: `spare-${tag()}@example.com` } });
  const venue = await client.venue.create({ data: { artistId: left.id, name: "Own Room", city: "Dallas" } });
  const approval = await client.approvalRequest.create({ data: { artistId: left.id, title: "Own draft", actionType: "outbound_email_batch", payload: {} } });
  const own = await client.networkConnection.create({
    data: { artistId: left.id, kind: "band", name: "Own Band", nameKey: `own-${tag()}`, contactId: contact.id }
  });
  await client.networkConnectionVenue.create({ data: { connectionId: own.id, venueId: venue.id, relation: "played" } });
  await client.networkTouch.create({
    data: { artistId: left.id, connectionId: own.id, kind: "starter_drafted", occurredAt: new Date(), summary: "Own touch", approvalRequestId: approval.id }
  });

  await assert.rejects(() => client.networkConnection.update({ where: { id: own.id }, data: { artistId: right.id } }), /cannot change/);
  await assert.rejects(() => client.contact.update({ where: { id: contact.id }, data: { artistId: right.id } }), /cannot change/);
  await assert.rejects(() => client.venue.update({ where: { id: venue.id }, data: { artistId: right.id } }), /cannot change/);
  await assert.rejects(() => client.approvalRequest.update({ where: { id: approval.id }, data: { artistId: right.id } }), /cannot change/);
  assert.equal((await client.contact.findUniqueOrThrow({ where: { id: contact.id } })).artistId, left.id);

  // Rows nothing links to are not blocked, and unrelated updates still work.
  await client.contact.update({ where: { id: contact.id }, data: { fullName: "Renamed booker" } });
  await client.contact.update({ where: { id: spare.id }, data: { artistId: right.id } });
  assert.equal((await client.contact.findUniqueOrThrow({ where: { id: spare.id } })).artistId, right.id);
});

test("two concurrent Gmail checks record only one sent touch and one audit, scoped to its band", async () => {
  const mod = await import(pathToFileURL(join(dir, "../../dist/networking/networking.service.js")).href);
  const { NetworkingService } = mod.default ?? mod;
  const { id: artistId } = await band("receipt");
  const other = await band("elsewhere");
  const connection = await client.networkConnection.create({
    data: { artistId, kind: "band", name: "Example", nameKey: "example" }
  });
  const touch = await client.networkTouch.create({
    data: { artistId, connectionId: connection.id, kind: "starter_drafted", occurredAt: new Date(), summary: "Hello" }
  });
  const approval = await client.approvalRequest.create({ data: {
    artistId, title: "Hello", sourceKey: `network:${connection.id}:${touch.id}`,
    status: "executed", actionType: "outbound_email_batch", executionAttemptedAt: touch.createdAt,
    payload: {
      drafts: [{ message: { to: "band@example.test", subject: "Hello", body: "Hi" } }],
      executionResult: { gmailMode: "real", drafts: [{ providerMode: "real", threadId: "thread1", draftId: "draft1" }] }
    }
  } });
  await client.networkTouch.update({ where: { id: touch.id }, data: { approvalRequestId: approval.id } });
  const at = new Date(touch.createdAt.getTime() + 1000);
  let reads = 0;
  const service = new NetworkingService({ client }, {}, { get: () => true }, {
    sendReaderForArtist: async () => ({ findTrackedSend: async () => { reads++; return at; } })
  });
  const check = (id) => service.checkSent(id, touch.id, { actorLabel: "Test owner", actorOperatorId: null }, at);
  const where = { artistId, aggregateId: connection.id, action: "network.gmail_send_confirmed" };
  try {
    await assert.rejects(check(other.id), /not found/i);
    assert.equal(reads, 0);
    const results = await Promise.all([check(artistId), check(artistId)]);
    assert.equal(results.filter((r) => r.status === "confirmed").length, 1);
    assert.equal((await check(artistId)).status, "already_recorded");
    const saved = await client.networkTouch.findUniqueOrThrow({ where: { id: touch.id } });
    assert.deepEqual(saved.sentAt, at);
    assert.equal(saved.sentTo, "band@example.test");
    assert.equal(await client.auditEvent.count({ where }), 1);
  } finally {
    await client.auditEvent.deleteMany({ where });
  }
});
