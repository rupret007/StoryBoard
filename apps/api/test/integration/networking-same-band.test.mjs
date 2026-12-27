import { reviewed as afterReview } from "../helpers/approval-review.mjs";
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
const approvalOwners = [];

after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  if (artists.length) await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: approvalOwners } } });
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

test("a committed mailbox edit during confirmation forces review, even across bands sharing an address", async () => {
  const mod = await import(pathToFileURL(join(dir, "../../dist/networking/networking.service.js")).href);
  const { NetworkingService } = mod.default ?? mod;
  const service = new NetworkingService({ client }, {}, {});
  const email = "shared@example.test";
  async function fixture(label) {
    const { id: artistId } = await band(label);
    const contact = await client.contact.create({ data: { artistId, fullName: "Booker", email } });
    const connection = await client.networkConnection.create({ data: {
      artistId, kind: "band", name: "Example", nameKey: "example", contactId: contact.id
    } });
    const touch = await client.networkTouch.create({ data: {
      artistId, connectionId: connection.id, kind: "starter_drafted", occurredAt: new Date(), summary: "Hello"
    } });
    const approval = await client.approvalRequest.create({ data: {
      artistId, title: "Hello", actionType: "outbound_email_batch", status: "executed",
      executionAttemptedAt: touch.createdAt, sourceKey: `network:${connection.id}:${touch.id}`,
      payload: { drafts: [{ message: { to: email, subject: "Hello", body: "Hello" } }] }
    } });
    await client.networkTouch.update({ where: { id: touch.id }, data: { approvalRequestId: approval.id } });
    const { reviewKey } = await service.sentReview(artistId, touch.id);
    return { artistId, contact, touch, reviewKey };
  }
  const left = await fixture("left");
  const right = await fixture("right");
  const operator = await client.operator.create({ data: { email: `owner-${randomUUID()}@example.test` } });
  const actor = { actorLabel: "Owner", actorOperatorId: operator.id };
  const where = { artistId: { in: [left.artistId, right.artistId] }, action: "network.touch_marked_sent" };
  const conflict = (error) => error.getStatus?.() === 409;
  try {
    await assert.rejects(service.markSent(left.artistId, left.touch.id, { reviewKey: right.reviewKey }, actor), conflict);
    // Commit on a different connection after the service reads the original contact.
    const racing = client.$extends({ query: { networkTouch: {
      async updateMany({ args, query }) {
        await client.contact.update({ where: { id: left.contact.id }, data: { email: "changed@example.test" } });
        return query(args);
      }
    } } });
    const concurrent = new NetworkingService({ client: racing }, {}, {});
    await assert.rejects(concurrent.markSent(left.artistId, left.touch.id, { reviewKey: left.reviewKey }, actor), conflict);
    assert.equal(await client.auditEvent.count({ where }), 0);
    const fresh = await service.sentReview(left.artistId, left.touch.id);
    assert.equal(fresh.currentEmail, "changed@example.test");
    assert.equal(fresh.recipient, email);
    await service.markSent(left.artistId, left.touch.id, { reviewKey: fresh.reviewKey }, actor);
    const saved = await client.networkTouch.findUniqueOrThrow({ where: { id: left.touch.id } });
    assert.equal(saved.sentTo, email);
    assert.ok(saved.sentAt);
    await client.contact.update({ where: { id: left.contact.id }, data: { email: "another@example.test" } });
    const retry = await service.markSent(left.artistId, left.touch.id, { reviewKey: fresh.reviewKey }, actor);
    assert.equal(retry.touches[0].sentAt, saved.sentAt.toISOString());
    assert.equal(await client.auditEvent.count({ where }), 1);
    assert.equal((await client.networkTouch.findUniqueOrThrow({ where: { id: right.touch.id } })).sentAt, null);
  } finally {
    await client.auditEvent.deleteMany({ where });
    await client.operator.delete({ where: { id: operator.id } });
  }
});

test("manual send confirmation rolls back with its audit and commits only one timestamp under contention", async () => {
  const mod = await import(pathToFileURL(join(dir, "../../dist/networking/networking.service.js")).href);
  const { NetworkingService } = mod.default ?? mod;
  const service = new NetworkingService({ client }, {}, {});
  const { id: artistId } = await band("manual");
  const foreign = await band("foreign");
  const connection = await client.networkConnection.create({
    data: { artistId, kind: "band", name: "Example", nameKey: "example" }
  });
  const touch = await client.networkTouch.create({
    data: { artistId, connectionId: connection.id, kind: "nudge_drafted", occurredAt: new Date(), summary: "Hello" }
  });
  const approval = await client.approvalRequest.create({ data: {
    artistId, title: "Example", actionType: "outbound_email_batch", status: "executed",
    executionAttemptedAt: touch.createdAt, sourceKey: `network:${connection.id}:${touch.id}`,
    payload: { drafts: [{ message: { to: "approved@example.test", subject: "Hello", body: "Hello" } }] }
  } });
  await client.networkTouch.update({ where: { id: touch.id }, data: { approvalRequestId: approval.id } });
  const operator = await client.operator.create({ data: { email: `owner-${randomUUID()}@example.test` } });
  const where = { artistId, aggregateId: connection.id, action: "network.touch_marked_sent" };
  const sentTimes = [1000, 2000].map((ms) => new Date(touch.createdAt.getTime() + ms));
  const { reviewKey } = await service.sentReview(artistId, touch.id);
  const confirm = (index, id = artistId, actorOperatorId = operator.id) => service.markSent(
    id, touch.id, { reviewKey, sentAt: sentTimes[index].toISOString() }, { actorLabel: "Owner", actorOperatorId }, sentTimes[1]
  );
  const saved = () => client.networkTouch.findUniqueOrThrow({ where: { id: touch.id } });
  try {
    await assert.rejects(confirm(0, foreign.id), (error) => error.getStatus?.() === 404);
    // A missing operator violates the audit FK after the touch update.
    await assert.rejects(confirm(0, artistId, randomUUID()), (error) => error.code === "P2003");
    assert.equal((await saved()).sentAt, null);
    assert.equal((await saved()).sentTo, null);
    assert.equal(await client.auditEvent.count({ where }), 0);
    const responses = await Promise.all([confirm(0), confirm(1)]);
    const row = await saved();
    assert.equal(row.sentTo, "approved@example.test");
    assert.ok(sentTimes.some((time) => time.getTime() === row.sentAt?.getTime()));
    for (const response of responses) assert.equal(response.touches[0].sentAt, row.sentAt.toISOString());
    await confirm(0);
    const audits = await client.auditEvent.findMany({ where });
    assert.equal(audits.length, 1);
    assert.equal(audits[0].metadata.sentAt, row.sentAt.toISOString());
    assert.equal(audits[0].metadata.sentTo, row.sentTo);
  } finally {
    await client.auditEvent.deleteMany({ where });
    await client.operator.delete({ where: { id: operator.id } });
  }
});

test("approval execution refuses broken networking links before the claim and only drafts once after repair", async () => {
  const load = async (file) => {
    const mod = await import(pathToFileURL(join(dir, "../../dist", file)).href);
    return mod.default ?? mod;
  };
  const { ApprovalsService } = await load("approvals/approvals.service.js");
  const { AuditService } = await load("audit/audit.service.js");
  const { id: artistId } = await band("claim");
  const to = "contact@example.test";
  const contact = await client.contact.create({ data: { artistId, fullName: "Example", email: to } });
  const connection = await client.networkConnection.create({ data: {
    artistId, kind: "band", name: "Example", nameKey: "example", contactId: contact.id
  } });
  const touch = await client.networkTouch.create({ data: {
    artistId, connectionId: connection.id, kind: "starter_drafted", occurredAt: new Date(), summary: "Hello"
  } });
  const sourceKey = `network:${connection.id}:${touch.id}`;
  const draft = { message: { to, subject: "Hello", body: "Hello" } };
  const approval = await client.approvalRequest.create({ data: {
    artistId, title: "Example", status: "approved", actionType: "outbound_email_batch", sourceKey,
    payload: { drafts: [draft] }
  } });
  const drafts = [];
  const service = new ApprovalsService({ client }, new AuditService({ client }), {
    resolveForArtist: async () => ({ gmailSimulation: true, gmail: {
      mode: "mock",
      draftMessage: async (message) => { drafts.push(message.to); return { draftId: "example", preview: "Hello" }; },
      sendMessage: async () => assert.fail("a networking approval must never send")
    } })
  }, { enqueueApprovalNotify: async () => {} });
  const approvalOwner = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
  approvalOwners.push(approvalOwner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: approvalOwner.id, role: "owner" } });
  const approvals = service;
  const execute = () => afterReview(approvals, approvalOwner.id).executeApproved(artistId, approval.id, "Example owner");
  const read = () => client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
  const update = (data) => client.approvalRequest.update({ where: { id: approval.id }, data });
  const refused = async () => {
    await assert.rejects(execute(), (error) => error.getStatus?.() === 409);
    const row = await read();
    assert.equal(row.status, "approved");
    assert.equal(row.executionAttemptedAt, null);
    assert.deepEqual(drafts, []);
  };
  const where = { artistId, aggregateId: approval.id };
  try {
    await refused(); // missing reverse link
    await client.networkTouch.update({ where: { id: touch.id }, data: { approvalRequestId: approval.id } });
    await update({ sourceKey: null });
    await refused(); // a missing key cannot bypass the guard as ordinary mail
    await update({ sourceKey, payload: { drafts: [draft, draft] }, approvedSnapshot: { actionType: approval.actionType, payload: { drafts: [draft, draft] } }, contentHash: null });
    await refused();
    assert.equal(await client.auditEvent.count({ where: { ...where, action: "network.execution_refused" } }), 3);
    await update({ payload: { drafts: [draft] }, approvedSnapshot: { actionType: approval.actionType, payload: { drafts: [draft] } }, contentHash: null });
    assert.equal((await execute()).status, "executed");
    await assert.rejects(execute(), /already executed/);
    assert.deepEqual(drafts, [to]);
    assert.equal((await client.networkTouch.findUniqueOrThrow({ where: { id: touch.id } })).sentAt, null);
  } finally {
    await client.auditEvent.deleteMany({ where });
  }
});

test("directory reaches older connections across tied pages, respects scope and filters before paging", async () => {
  const mod = await import(pathToFileURL(join(dir, "../../dist/networking/networking.service.js")).href);
  const { NetworkingService } = mod.default ?? mod;
  const service = new NetworkingService({ client }, {}, {});
  const { id: artistId } = await band("directory");
  const foreign = await band("outside");
  const old = await client.networkConnection.create({ data: {
    artistId, kind: "band", name: "100% Live", nameKey: "100% live", homeCity: "Austin",
    createdAt: new Date("2020-01-01"), updatedAt: new Date("2020-01-01")
  } });
  const outside = await client.networkConnection.create({ data: {
    artistId: foreign.id, kind: "band", name: "100% Live", nameKey: "100% live"
  } });
  await client.networkConnection.createMany({ data: Array.from({ length: 205 }, (_, i) => ({
    artistId, kind: "band", name: "Group " + i, nameKey: "group " + i, createdAt: new Date("2025-01-01")
  })) });
  await client.networkConnection.create({ data: { artistId, kind: "band", name: "Suggested", nameKey: "suggested", status: "suggested" } });
  const intro = await client.networkConnection.findFirstOrThrow({ where: { artistId, name: "Group 2" } });
  const contact = await client.contact.create({ data: { artistId, fullName: "Local Booker", email: "live@example.test" } });
  await client.networkConnection.update({
    where: { id: old.id }, data: { introducedById: intro.id, contactId: contact.id, updatedAt: old.updatedAt }
  });
  const detail = await service.get(artistId, old.id);
  assert.equal(detail.id, old.id);
  assert.equal(detail.draftFacts.introducerName, intro.name);
  await assert.rejects(service.prepare(artistId, old.id, { expectedRecipient: "stale@example.test" }, {}), /recipient changed/i);
  await assert.rejects(service.get(artistId, outside.id), /not found/i);
  const list = (extra = {}) => service.list(artistId, { view: "all", limit: 50, ...extra });
  const seen = [];
  let result = await list();
  assert.equal(result.suggestedCount, 1);
  assert.equal(result.rows.length, 50);
  await client.networkConnection.create({ data: { artistId, kind: "band", name: "Just added", nameKey: "just added" } });
  for (let page = 0; page < 6; page++) {
    seen.push(...result.rows.map(row => row.id));
    if (!result.nextCursor) break;
    result = await list({ after: result.nextCursor });
  }
  assert.equal(seen.length, 206);
  assert.equal(new Set(seen).size, seen.length);
  assert.equal(seen.at(-1), old.id);
  for (const search of ["LiVe", "austin", "%"]) {
    const found = await list({ search });
    assert.deepEqual(found.rows.map(row => row.id), [old.id]);
    assert.equal(found.nextCursor, null);
    assert.equal(found.rows[0].draftFacts.introducerName, intro.name);
    assert.equal(found.rows[0].priority, detail.priority);
  }
  await assert.rejects(list({ after: outside.id }), /page/i);
});


test("manual campaign reports block only the matching band and reviewed mailbox", async (t) => {
  const own = await band("overlap-own");
  const other = await band("overlap-other");
  const now = new Date();
  const old = new Date(now.getTime() - 30 * 86_400_000);
  const email = "reviewed@example.test";
  const contact = await client.contact.create({ data: { artistId: own.id, fullName: "Example Booker", email } });
  const connection = await client.networkConnection.create({
    data: { artistId: own.id, kind: "band", status: "active", name: "Example Band", nameKey: "example-band", contactId: contact.id }
  });
  async function report(artistId) {
    const changed = await client.contact.create({ data: { artistId, fullName: "Changed Booker", email: "changed@example.test" } });
    const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", name: "Example Room", city: "Dallas", contactId: changed.id } });
    const campaign = await client.bookingCampaign.create({ data: { artistId, name: "Example run", subjectTemplate: "Hi", bodyTemplate: "Hello" } });
    t.after(async () => { await client.bookingCampaign.deleteMany({ where: { id: campaign.id } }); });
    const recipient = await client.bookingCampaignRecipient.create({
      data: { campaignId: campaign.id, prospectId: prospect.id, contactId: changed.id, status: "drafted", manualSendReportedAt: now }
    });
    const approval = await client.approvalRequest.create({
      data: { artistId, title: "Example campaign", actionType: "outbound_email_batch", status: "executed", payload: {
        drafts: [{ message: { to: email, subject: "Hi", body: "Hello" } }],
        campaign: { campaignId: campaign.id, recipients: [{ recipientId: recipient.id, followUpDueAt: now.toISOString() }] }
      } }
    });
    await client.bookingCampaignDelivery.create({
      data: { artistId, approvalId: approval.id, recipientId: recipient.id, status: "drafted", attemptedAt: old }
    });
    return recipient;
  }
  const { NetworkingService } = await import(pathToFileURL(join(dir, "../../dist/networking/networking.service.js")).href).then((m) => m.default ?? m);
  const { assertNetworkDraftStillSendable } = await import(pathToFileURL(join(dir, "../../dist/networking/networking-execute-guard.js")).href).then((m) => m.default ?? m);
  const service = new NetworkingService({ client }, {}, {});
  await report(other.id);
  assert.equal((await service.get(own.id, connection.id, now)).nextStep.state, "starter");
  const ownReport = await report(own.id);
  assert.equal((await service.get(own.id, connection.id, now)).nextStep.reason, "booking_overlap");
  await client.bookingCampaignRecipient.update({ where: { id: ownReport.id }, data: { manualSendReportedAt: null } });
  const touch = await client.networkTouch.create({ data: {
    artistId: own.id, connectionId: connection.id, kind: "starter_drafted", occurredAt: now, summary: "Example hello"
  } });
  const approval = await client.approvalRequest.create({ data: {
    artistId: own.id, title: "Network hello", actionType: "outbound_email_batch", status: "approved",
    sourceKey: `network:${connection.id}:${touch.id}`,
    payload: { drafts: [{ message: { to: email, subject: "Hi", body: "Hello" } }] }
  } });
  await client.networkTouch.update({ where: { id: touch.id }, data: { approvalRequestId: approval.id } });
  const check = () => assertNetworkDraftStillSendable(client, own.id, approval, "Example", null, now);
  await check();
  await client.bookingCampaignRecipient.update({ where: { id: ownReport.id }, data: { manualSendReportedAt: now } });
  await assert.rejects(check(), (error) => error.getStatus?.() === 409 && /network_booking_overlap/.test(error.message));
  assert.ok(await client.auditEvent.findFirst({ where: { artistId: own.id, action: "network.execution_refused" } }));
});
