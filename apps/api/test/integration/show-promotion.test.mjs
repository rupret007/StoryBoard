import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import approvalsMod from "../../dist/approvals/approvals.service.js";
import serviceMod from "../../dist/operations/show-promotion.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

test("prepare saves one review and four tasks, and a reschedule invalidates the old draft", async (t) => {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-promotion-${suffix}` } });
  const other = await client.artist.create({ data: { name: "Example Duo", slug: `example-promotion-other-${suffix}` } });
  const actor = await client.operator.create({ data: { email: `example-${suffix}@example.test` } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: [artist.id, other.id] } } });
    await client.artist.deleteMany({ where: { id: { in: [artist.id, other.id] } } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  const artistId = artist.id;
  await client.artistMembership.create({ data: { artistId, operatorId: actor.id, role: "owner" } });
  const event = await client.bandEvent.create({
    data: {
      artistId, type: "gig", status: "confirmed", title: "Example Music Night",
      locationName: "Example Hall", startsAt: new Date("2030-06-16T00:30:00Z"), timezone: "America/Chicago"
    }
  });
  const notifications = [];
  const audit = new auditMod.AuditService(prisma);
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, {
    resolveForArtist() { assert.fail("promotion must never resolve provider adapters"); }
  }, { enqueueApprovalNotify: async (input) => notifications.push(input) });
  const promotion = new serviceMod.ShowPromotionService(prisma, approvals, audit);
  const now = new Date("2030-05-01T12:00:00Z");

  await assert.rejects(promotion.get(other.id, event.id), { status: 404 });
  const preview = await promotion.get(artistId, event.id, now);
  assert.equal(preview.approval, null);
  assert.deepEqual(preview.tasks, []);
  const input = { expectedRevision: preview.revision, details: { ticketUrl: "https://example.test/tickets", ticketType: "Tickets" } };
  const first = await promotion.prepare(artistId, event.id, input, actor, now);
  assert.equal(first.approval.status, "pending");
  assert.equal(first.tasks.length, 4);
  assert.equal(first.tasks.find(({ key }) => key === "day-of").dueOn, "2030-06-15");
  const replay = await promotion.prepare(artistId, event.id, input, actor, now);
  assert.deepEqual(replay, first);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
  const [announce, remind] = first.tasks;
  await client.task.update({ where: { id: announce.id }, data: { status: "done" } });
  await client.task.update({ where: { id: remind.id }, data: { dueAt: new Date("2030-06-11T00:00:00Z") } });
  await client.bandEvent.update({ where: { id: event.id }, data: { startsAt: new Date("2030-06-23T00:30:00Z") } });

  const stale = await promotion.get(artistId, event.id, now);
  assert.equal(stale.approval, null);
  assert.equal(stale.needsRefresh, true);
  assert.equal(stale.previousStartLabel, first.kit.startLabel);
  assert.notEqual(stale.previousStartLabel, stale.kit.startLabel);
  await assert.rejects(promotion.prepare(artistId, event.id, input, actor, now), { status: 409 });
  const updated = await promotion.prepare(artistId, event.id, { ...input, expectedRevision: stale.revision }, actor, now);
  assert.notEqual(updated.approval.id, first.approval.id);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: first.approval.id } })).status, "expired");
  assert.equal(updated.tasks.length, 4);
  assert.equal(updated.previousStartLabel, undefined);
  assert.equal(updated.tasks.find(({ key }) => key === "announce").status, "done");
  assert.equal(updated.tasks.find(({ key }) => key === "remind").dueOn, "2030-06-11");
  assert.equal(updated.tasks.find(({ key }) => key === "day-of").dueOn, "2030-06-22");

  await afterReview(approvals, actor.id).approve(artistId, updated.approval.id, actor.email, actor.id);
  assert.equal((await promotion.get(artistId, event.id, now)).approval.status, "approved");
  await assert.rejects(afterReview(approvals, actor.id).executeApproved(artistId, updated.approval.id, actor.email), /Execution not enabled/);
  assert.deepEqual(notifications, []);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "promotion.draft_prepared" } }), 2);
  const late = await client.bandEvent.create({
    data: { artistId, type: "gig", status: "confirmed", title: "Late start", locationName: "West Hall",
      startsAt: new Date("2030-05-04T19:00:00Z"), timezone: "America/Chicago" }
  });
  const plan = await promotion.get(artistId, late.id, now);
  const lateInput = { expectedRevision: plan.revision, details: {} };
  const showDay = new Date("2030-05-04T18:00:00Z");
  await assert.rejects(promotion.prepare(artistId, late.id, lateInput, actor, showDay), { status: 409 });
  const lateKit = await promotion.prepare(artistId, late.id, lateInput, actor, now);
  assert.deepEqual(lateKit.tasks.map(({ key }) => key), ["remind", "day-of", "thank"]);
  assert.equal(lateKit.tasks[0].dueOn, "2030-05-01");
  const review = await client.approvalRequest.findUniqueOrThrow({ where: { id: lateKit.approval.id } });
  assert.deepEqual(review.payload.kit.steps.map(({ key, dueOn }) => [key, dueOn]),
    lateKit.tasks.map(({ key, dueOn }) => [key, dueOn]));
  const after = new Date("2030-05-05T18:00:00Z");
  const unverified = await promotion.get(artistId, late.id, after);
  assert.deepEqual(unverified.timing.remaining, []);
  await assert.rejects(promotion.prepare(artistId, late.id, { ...lateInput, expectedRevision: unverified.revision }, actor, after), { status: 409 });
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: late.id } }), 1);
  await client.bandEvent.update({ where: { id: late.id }, data: { status: "completed" } });
  assert.deepEqual((await promotion.get(artistId, late.id, after)).timing.remaining, ["thank"]);
  await client.bandEvent.update({ where: { id: late.id }, data: { status: "confirmed", startsAt: new Date("2030-05-30T19:00:00Z") } });
  const moved = await promotion.get(artistId, late.id, after);
  const fresh = await promotion.prepare(artistId, late.id, { ...lateInput, expectedRevision: moved.revision }, actor, after);
  assert.equal(fresh.tasks.find(task => task.key === "remind").dueOn, "2030-05-25");
  assert.deepEqual(notifications, []);
  await client.bandEvent.update({ where: { id: event.id }, data: { status: "cancelled" } });
  await assert.rejects(promotion.get(artistId, event.id, now), { status: 404 });
});
