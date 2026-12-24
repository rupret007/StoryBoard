import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import approvalsMod from "../../dist/approvals/approvals.service.js";
import operationsMod from "../../dist/operations/operations.service.js";
import serviceMod from "../../dist/operations/show-promotion.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

test("a confirmed gig with a venue prepares one review, and incomplete or past shows do not", async (t) => {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-auto-promo-${suffix}` } });
  const other = await client.artist.create({ data: { name: "Example Duo", slug: `example-auto-promo-other-${suffix}` } });
  const actor = await client.operator.create({ data: { email: `example-auto-${suffix}@example.test` } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: [artist.id, other.id] } } });
    await client.artist.deleteMany({ where: { id: { in: [artist.id, other.id] } } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: actor.id, role: "owner" } });
  const notifications = [];
  const audit = new auditMod.AuditService(prisma);
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, {
    resolveForArtist() { assert.fail("promotion must never resolve provider adapters"); }
  }, { enqueueApprovalNotify: async (input) => notifications.push(input) });
  const operations = new operationsMod.OperationsService(prisma, audit, approvals);
  const promotion = new serviceMod.ShowPromotionService(prisma, approvals, audit);
  const artistId = artist.id;
  const draft = await operations.createEvent(artistId, {
    type: "gig", status: "draft", title: "Draft night", currency: "USD",
    startsAt: "2030-06-16T00:30:00.000Z", timezone: "America/Chicago", locationName: "Example Hall"
  }, actor.email, actor.id);
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: draft.id, actionType: "show_promotion_review" } }), 0);

  const noVenue = await operations.createEvent(artistId, {
    type: "gig", status: "confirmed", title: "Confirmed without a room", currency: "USD",
    startsAt: "2030-06-17T00:30:00.000Z", timezone: "America/Chicago"
  }, actor.email, actor.id);
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: noVenue.id, actionType: "show_promotion_review" } }), 0);

  const held = await operations.createEvent(artistId, {
    type: "gig", status: "hold", title: "Hold night", currency: "USD",
    startsAt: "2030-06-19T00:30:00.000Z", timezone: "America/Chicago", locationName: "Example Hall"
  }, actor.email, actor.id);
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: held.id, actionType: "show_promotion_review" } }), 0);

  const cancelled = await operations.createEvent(artistId, {
    type: "gig", status: "cancelled", title: "Cancelled night", currency: "USD",
    startsAt: "2030-06-20T00:30:00.000Z", timezone: "America/Chicago", locationName: "Example Hall"
  }, actor.email, actor.id);
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: cancelled.id, actionType: "show_promotion_review" } }), 0);

  const ready = await operations.createEvent(artistId, {
    type: "gig", status: "confirmed", title: "Example Music Night", currency: "USD",
    startsAt: "2030-06-18T00:30:00.000Z", timezone: "America/Chicago", locationName: "Example Hall"
  }, actor.email, actor.id);
  const first = await promotion.get(artistId, ready.id, new Date("2030-05-01T12:00:00Z"));
  assert.equal(first.approval.status, "pending");
  assert.equal(first.tasks.length, 4);
  await operations.patchEvent(artistId, ready.id, { guestListNotes: "Four names" }, actor.email, actor.id);
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: ready.id, actionType: "show_promotion_review" } }), 1);

  const confirmedLater = await operations.patchEvent(artistId, draft.id, {
    status: "confirmed", locationName: "Example Hall"
  }, actor.email, actor.id);
  assert.equal(confirmedLater.status, "confirmed");
  assert.equal((await promotion.get(artistId, draft.id, new Date("2030-05-01T12:00:00Z"))).approval.status, "pending");

  const past = await operations.createEvent(artistId, {
    type: "gig", status: "confirmed", title: "Last week's show", currency: "USD",
    startsAt: "2020-06-16T00:30:00.000Z", timezone: "America/Chicago", locationName: "Example Hall"
  }, actor.email, actor.id);
  assert.equal(past.status, "confirmed");
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: past.id, actionType: "show_promotion_review" } }), 0);

  await assert.rejects(promotion.get(other.id, ready.id), { status: 404 });
  assert.deepEqual(notifications, []);
});
