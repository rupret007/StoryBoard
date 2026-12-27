import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bandToday, showPromotionTaskKey } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const { OfferCoachService } = await load("booking/offer-coach.service.js");
const [prismaMod, auditMod, approvalsMod, campaignsMod, profilesMod, followUpsMod, intelligenceMod, nextActionsMod, todayMod, feedbackMod, digestMod, controllerMod, membershipMod, rolesMod, mockMod, triageMod, operationsMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/booking-campaigns.service.js"),
  load("booking/booking-profiles.service.js"),
  load("booking/booking-follow-ups.service.js"),
  load("operational-intelligence/operational-intelligence.service.js"),
  load("booking/booking-next-actions.service.js"),
  load("manager-today/manager-today.service.js"),
  load("manager-today/manager-today-feedback.service.js"),
  load("manager-today/manager-digest.service.js"),
  load("manager-today/manager-today.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js"),
  load("integrations/adapters/mock/mock-adapters.js"),
  load("booking/reply-triage.service.js"),
  load("operations/operations.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const registry = { resolveForArtist: async () => mockMod.mockAdapters, artistHasGoogleConnection: async () => false };
const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
const profiles = new profilesMod.BookingProfilesService(prisma, audit);
const today = new todayMod.ManagerTodayService(
  prisma,
  new intelligenceMod.OperationalIntelligenceService(prisma, {}, { get: () => undefined }),
  new followUpsMod.BookingFollowUpsService(prisma, approvals),
  new campaignsMod.BookingCampaignsService(prisma, audit, profiles, approvals),
  new nextActionsMod.BookingNextActionsService(prisma, new OfferCoachService(prisma, {})),
  new triageMod.ReplyTriageService(prisma, approvals, registry),
  new operationsMod.OperationsService(prisma, audit, approvals)
);
const feedback = new feedbackMod.ManagerTodayFeedbackService(prisma, audit, today);
const digests = new digestMod.ManagerDigestService(prisma, today);
const controller = new controllerMod.ManagerTodayController(today, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma), feedback, digests);
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const DAY = 86_400_000;
const ZONE = "America/Chicago";
const status = (error) => error?.getStatus?.();
const req = {};

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-fb-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: ZONE } });
  return { artistId: artist.id, owner: await operator(artist.id, "owner") };
}

const keysOf = (list) => list.items.map((item) => item.key);

test("done, snooze and never-suggest change only this band's Today, are listed back, and can be undone", async () => {
  const { artistId } = await band("a");
  const other = await band("b");
  const viewer = await operator(artistId, "viewer");
  const member = await operator(artistId, "member");
  const now = Date.now();
  await client.task.create({ data: { artistId, title: "Example chore", dueAt: new Date(now - 3 * DAY) } });
  const offer = await client.bookingOpportunity.create({ data: { artistId, title: "Example offer night", stage: "offer" } });
  await client.bookingOpportunity.create({ data: { artistId, title: "Example quiet talk", stage: "conversation", updatedAt: new Date(now - 20 * DAY) } });
  await client.task.create({ data: { artistId: other.artistId, title: "Other chore", dueAt: new Date(now - 3 * DAY) } });

  let list = await controller.list(member, req, artistId);
  assert.deepEqual(keysOf(list).sort(), [`offer_waiting:${offer.id}`, "overdue_tasks", "stalled_conversations"].sort());
  assert.deepEqual(list.hidden, []);

  await assert.rejects(controller.recordFeedback({ key: "overdue_tasks", action: "done" }, viewer, req, artistId), (error) => status(error) === 403);
  await assert.rejects(controller.recordFeedback({ key: "nope", action: "done" }, member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.recordFeedback({ key: "venue_replies", action: "never" }, member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.recordFeedback({ key: "offer_waiting:missing", action: "done" }, member, req, artistId), (error) => status(error) === 409);
  await assert.rejects(controller.recordFeedback({ key: "overdue_tasks", action: "snooze", days: 30 }, member, req, artistId), (error) => status(error) === 400);

  list = await controller.recordFeedback({ key: "overdue_tasks", action: "done" }, member, req, artistId);
  assert.equal(keysOf(list).includes("overdue_tasks"), false);
  assert.deepEqual(list.hidden.map((row) => [row.key, row.state]), [["overdue_tasks", "done"]]);
  list = await controller.recordFeedback({ key: `offer_waiting:${offer.id}`, action: "snooze", days: 3 }, member, req, artistId);
  list = await controller.recordFeedback({ key: "stalled_conversations", action: "never" }, member, req, artistId);
  assert.deepEqual(keysOf(list), []);
  assert.deepEqual(list.hidden.map((row) => row.state).sort(), ["done", "never", "snoozed"]);
  assert.equal(list.hiddenCount, 0, "hidden-by-you is listed separately from the overflow count");

  const otherList = await controller.list(other.owner, req, other.artistId);
  assert.deepEqual(keysOf(otherList), ["overdue_tasks"], "another band's Today is untouched");

  await client.task.create({ data: { artistId, title: "Example second chore", dueAt: new Date(now - 2 * DAY) } });
  list = await controller.list(member, req, artistId);
  assert.deepEqual(keysOf(list), ["overdue_tasks"], "new work brings a done item back");

  list = await today.today(artistId, new Date(now + 4 * DAY));
  assert.ok(keysOf(list).includes(`offer_waiting:${offer.id}`), "a snooze ends");
  assert.equal(keysOf(list).includes("stalled_conversations"), false, "never stays hidden");

  list = await controller.undoFeedback({ key: "stalled_conversations" }, member, req, artistId);
  assert.ok(keysOf(list).includes("stalled_conversations"));
  await assert.rejects(controller.undoFeedback({ key: "stalled_conversations" }, viewer, req, artistId), (error) => status(error) === 403);

  assert.equal(await client.auditEvent.count({ where: { artistId, action: "manager_today.feedback" } }), 3);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "manager_today.feedback_cleared" } }), 1);
  assert.equal(await client.task.count({ where: { artistId, status: "done" } }), 0, "feedback never changes the work itself");
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);
});

test("the daily digest is in-app only and covers this band's shows, due tasks and hidden items", async () => {
  const { artistId } = await band("digest");
  const other = await band("digest-other");
  const viewer = await operator(artistId, "viewer");
  const member = await operator(artistId, "member");
  const now = Date.now();
  const soon = await client.bandEvent.create({ data: { artistId, title: "Example Soon", type: "gig", status: "confirmed", startsAt: new Date(now + 2 * DAY), timezone: ZONE } });
  await client.bandEvent.create({ data: { artistId, title: "Example Cancelled", type: "gig", status: "cancelled", startsAt: new Date(now + 2 * DAY) } });
  const later = await client.bandEvent.create({ data: { artistId, title: "Example Later", type: "gig", status: "confirmed", startsAt: new Date(now + 10 * DAY) } });
  await client.bandEvent.create({ data: { artistId: other.artistId, title: "Other Soon", type: "gig", status: "confirmed", startsAt: new Date(now + 2 * DAY) } });
  const overdue = await client.task.create({ data: { artistId, title: "Example late chore", dueAt: new Date(now - 2 * DAY) } });
  await client.task.create({ data: { artistId, title: "Example far chore", dueAt: new Date(now + 5 * DAY) } });
  await client.task.create({ data: { artistId, title: "Example done chore", dueAt: new Date(now - 2 * DAY), status: "done" } });
  await client.task.create({ data: { artistId: other.artistId, title: "Other chore", dueAt: new Date(now - 2 * DAY) } });
  const offer = await client.bookingOpportunity.create({ data: { artistId, title: "Example offer night", stage: "offer" } });
  await controller.recordFeedback({ key: `offer_waiting:${offer.id}`, action: "snooze", days: 1 }, member, req, artistId);

  const digest = await controller.digest(viewer, req, artistId);
  assert.equal(digest.delivery, "in_app_only");
  assert.equal(digest.date, bandToday(new Date(digest.generatedAt), ZONE));
  assert.deepEqual(digest.showsThisWeek.map((show) => [show.id, show.on]), [[soon.id, bandToday(soon.startsAt, ZONE)]]);
  assert.deepEqual(digest.tasksDue.map((task) => [task.id, task.overdue]), [[overdue.id, true]]);
  assert.deepEqual(digest.needsYou.items.map((item) => item.key), [
    `advance_due:${soon.id}:no_active_lineup`,
    `advance_due:${later.id}:timezone_missing`,
    `promotion_due:${showPromotionTaskKey(soon.id, "announce")}`,
    "overdue_tasks"
  ]);
  assert.deepEqual(digest.hiddenByYou.map((row) => row.key), [`offer_waiting:${offer.id}`]);
  assert.deepEqual(digest.comingBack.map((row) => row.title), ["Answer the offer: Example offer night"]);
  assert.equal(JSON.stringify(digest).includes("Other"), false, "nothing from another band");
});

test("Today opens Band profile for a confirmed dated gig with no people recorded", async () => {
  const { artistId, owner } = await band("lineup");
  const show = await client.bandEvent.create({ data: {
    artistId, type: "gig", status: "confirmed", title: "Harbor Night",
    startsAt: new Date(Date.now() + 7 * DAY), timezone: ZONE
  } });
  const list = await controller.list(owner, req, artistId);
  const lineup = list.items.find((item) => item.key === `advance_due:${show.id}:no_active_lineup`);
  assert.ok(lineup);
  assert.equal(lineup.href, "/band#band-members");
});
