import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const load = async (path) => { const module = await import(`../../dist/${path}.js`); return module.default ?? module; };
const { createPrismaClient } = await load("lib/prisma");
const { AuditService } = await load("audit/audit.service");
const { AuthService } = await load("auth/auth.service");
const { MembershipService } = await load("auth/membership.service");
const { RolePolicyService } = await load("auth/role-policy.service");
const { ApprovalsService } = await load("approvals/approvals.service");
const { TasksService } = await load("tasks/tasks.service");
const { OperationalIntelligenceService } = await load("operational-intelligence/operational-intelligence.service");
const { OfferCoachService } = await load("booking/offer-coach.service");
const { BookingCampaignsService } = await load("booking/booking-campaigns.service");
const { BookingProfilesService } = await load("booking/booking-profiles.service");
const { BookingFollowUpsService } = await load("booking/booking-follow-ups.service");
const { BookingNextActionsService } = await load("booking/booking-next-actions.service");
const { ReplyTriageService } = await load("booking/reply-triage.service");
const { OperationsService } = await load("operations/operations.service");
const { ManagerTodayService } = await load("manager-today/manager-today.service");
const { ManagerTodayFeedbackService } = await load("manager-today/manager-today-feedback.service");
const { ManagerTodayController } = await load("manager-today/manager-today.controller");
const { DashboardHomeService } = await load("dashboard/dashboard-home.service");
const { DashboardController } = await load("dashboard/dashboard.controller");
const { mockAdapters } = await load("integrations/adapters/mock/mock-adapters");

const DAY = 86_400_000;
const client = createPrismaClient();
const prisma = { client };
const config = { get: () => undefined, getOrThrow: () => "secret" };
const audit = new AuditService(prisma);
const registry = { resolveForArtist: async () => mockAdapters, artistHasGoogleConnection: async () => false };
const approvals = new ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
const intelligence = new OperationalIntelligenceService(prisma, new TasksService(prisma, audit), config);
const today = new ManagerTodayService(
  prisma,
  intelligence,
  new BookingFollowUpsService(prisma, approvals),
  new BookingCampaignsService(prisma, audit, new BookingProfilesService(prisma, audit), approvals),
  new BookingNextActionsService(prisma, new OfferCoachService(prisma, {})),
  new ReplyTriageService(prisma, approvals, registry),
  new OperationsService(prisma, audit, approvals)
);
const membership = new MembershipService(prisma);
const roles = new RolePolicyService(prisma);
const auth = new AuthService(config, prisma, null);
const home = new DashboardHomeService(prisma, intelligence, today, {}, {}, {}, {});
const dashboard = new DashboardController(prisma, membership, intelligence, roles, home);
const todayController = new ManagerTodayController(today, membership, roles, new ManagerTodayFeedbackService(prisma, audit, today), {});

const made = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: made.artists } } });
  await client.artist.deleteMany({ where: { id: { in: made.artists } } });
  await client.operator.deleteMany({ where: { id: { in: made.operators } } });
  await client.$disconnect();
});

async function band() {
  const id = randomUUID();
  await client.artist.create({ data: { id, slug: id, name: "Example Band" } });
  made.artists.push(id);
  return id;
}

async function person(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID()}@example.test` } });
  made.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

const approval = (artistId, actionType, data) =>
  client.approvalRequest.create({ data: { artistId, actionType, title: `Example ${actionType}`, payload: {}, ...data } });

/** Everything the app tells one person about approvals, read the way each screen reads it. */
async function told(artistId, who, role) {
  const [shell, stats, insights, homePage, todayPage, queue] = await Promise.all([
    auth.shell(who, artistId, role),
    dashboard.stats(who, {}, artistId),
    dashboard.insights(who, {}, artistId),
    dashboard.home(who, {}, artistId),
    todayController.list(who, {}, artistId),
    approvals.workQueue(artistId, true, {}, role === "owner")
  ]);
  const numbers = (row) => ({
    pendingDecision: row.pendingDecision, readyToExecute: row.readyToExecute,
    needsReconciliation: row.needsReconciliation, attentionTotal: row.attentionTotal
  });
  const approvalItems = (list) => list.items.concat(list.hidden ?? [])
    .filter((item) => ["approval_decisions", "ready_to_execute", "reconcile_approvals"].includes(item.kind)).map((item) => [item.kind, item.count]);
  return {
    queue: numbers(queue.counts),
    badge: numbers(shell.approvalAttention),
    stats: numbers(stats.approvalAttention),
    homeStats: numbers(homePage.stats.approvalAttention),
    today: approvalItems(todayPage),
    homeToday: approvalItems(homePage.today),
    advice: homePage.summary.recommendations.filter((line) => /approv/i.test(line)),
    actions: insights.priorityActions.concat(homePage.insights.priorityActions).filter((action) => /approv/i.test(action.id)).map((action) => action.id),
    aged: insights.signals.pendingApprovalAgingCount
  };
}

test("a manager is told about no social post approvals, because Approvals keeps those for an Admin", async () => {
  const artistId = await band();
  const owner = await person(artistId, "owner");
  const manager = await person(artistId, "member");
  const old = new Date(Date.now() - 60 * DAY);
  await approval(artistId, "social_post_batch", { status: "pending", createdAt: old });
  await approval(artistId, "social_post_batch", { status: "approved" });
  await approval(artistId, "social_post_batch", { status: "failed" });

  const none = { pendingDecision: 0, readyToExecute: 0, needsReconciliation: 0, attentionTotal: 0 };
  const manages = await told(artistId, manager, "member");
  assert.deepEqual(manages, {
    queue: none, badge: none, stats: none, homeStats: none,
    today: [], homeToday: [], advice: [], actions: [], aged: 0
  });

  const all = { pendingDecision: 1, readyToExecute: 1, needsReconciliation: 1, attentionTotal: 3 };
  const leads = await told(artistId, owner, "owner");
  assert.deepEqual([leads.queue, leads.badge, leads.stats, leads.homeStats], [all, all, all, all]);
  assert.equal(leads.aged, 1);
  assert.ok(leads.today.some(([kind, count]) => kind === "approval_decisions" && count === 1));
});

test("a manager still counts the approvals they can decide, and another band's stay out", async () => {
  const artistId = await band();
  const otherBand = await band();
  const manager = await person(artistId, "member");
  await approval(artistId, "social_post_batch", { status: "pending" });
  await approval(artistId, "outbound_email_batch", { status: "pending", createdAt: new Date(Date.now() - 60 * DAY) });
  await approval(artistId, "outbound_email_batch", { status: "approved" });
  await approval(artistId, "outbound_email_batch", { status: "failed" });
  await approval(otherBand, "outbound_email_batch", { status: "pending" });

  const counts = { pendingDecision: 1, readyToExecute: 1, needsReconciliation: 1, attentionTotal: 3 };
  const seen = await told(artistId, manager, "member");
  assert.deepEqual([seen.queue, seen.badge, seen.stats, seen.homeStats], [counts, counts, counts, counts]);
  assert.equal(seen.aged, 1);
  assert.ok(seen.today.some(([kind, count]) => kind === "approval_decisions" && count === 1));
});

test("the band-wide count used for the band's own alerts still includes social posts", async () => {
  const artistId = await band();
  await approval(artistId, "social_post_batch", { status: "pending" });
  assert.equal((await intelligence.getApprovalAttention(artistId)).pendingDecision, 1);
});
