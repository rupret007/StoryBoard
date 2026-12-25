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
const { ManagerDigestService } = await load("manager-today/manager-digest.service");
const { WeeklySummaryService } = await load("summary/weekly-summary.service");
const { WeeklySummaryController } = await load("summary/weekly-summary.controller");
const { AskStoryBoardService } = await load("manager/ask-storyboard.service");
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
const todayController = new ManagerTodayController(today, membership, roles, new ManagerTodayFeedbackService(prisma, audit, today), new ManagerDigestService(prisma, today));
const summary = new WeeklySummaryController(new WeeklySummaryService(prisma), membership, roles);
const ask = new AskStoryBoardService(prisma, audit, { answerRecordedQuestion: async () => null }, {}, {});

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
  const [shell, stats, insights, homePage, todayPage, digest, weekly, queue] = await Promise.all([
    auth.shell(who, artistId, role),
    dashboard.stats(who, {}, artistId),
    dashboard.insights(who, {}, artistId),
    dashboard.home(who, {}, artistId),
    todayController.list(who, {}, artistId),
    todayController.digest(who, {}, artistId),
    summary.get(who, {}, artistId),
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
    weekly: numbers(weekly.approvalWorkQueue.counts),
    weeklyTitles: weekly.pendingApprovals.map((row) => row.title),
    digestCount: digest.weekly.counts.approvalsWaiting,
    digestTitles: digest.weekly.lists.approvalsWaiting.map((row) => row.title),
    digestToday: approvalItems(digest.needsYou),
    today: approvalItems(todayPage),
    homeToday: approvalItems(homePage.today),
    advice: homePage.summary.recommendations.concat(weekly.recommendations).filter((line) => /approv/i.test(line)),
    actions: insights.priorityActions.concat(homePage.insights.priorityActions).filter((action) => /approv/i.test(action.id)).map((action) => action.id),
    aged: insights.signals.pendingApprovalAgingCount,
    waitingForAdmin: queue.waitingForAdmin,
    capabilities: queue.capabilities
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
  await approval(artistId, "social_post_batch", { status: "executed" });

  const none = { pendingDecision: 0, readyToExecute: 0, needsReconciliation: 0, attentionTotal: 0 };
  const manages = await told(artistId, manager, "member");
  assert.deepEqual(manages, {
    queue: none, badge: none, stats: none, homeStats: none, weekly: none, weeklyTitles: [],
    digestCount: 0, digestTitles: [], digestToday: [],
    today: [], homeToday: [], advice: [], actions: [], aged: 0, waitingForAdmin: 3,
    capabilities: { canDecide: false, canExecute: false, canReconcile: false }
  });

  const all = { pendingDecision: 1, readyToExecute: 1, needsReconciliation: 1, attentionTotal: 3 };
  const leads = await told(artistId, owner, "owner");
  assert.deepEqual([leads.queue, leads.badge, leads.stats, leads.homeStats, leads.weekly], [all, all, all, all, all]);
  assert.deepEqual([leads.digestCount, leads.digestTitles, leads.weeklyTitles], [1, ["Example social_post_batch"], ["Example social_post_batch"]]);
  assert.deepEqual([leads.aged, leads.waitingForAdmin], [1, 0]);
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
  assert.deepEqual([seen.queue, seen.badge, seen.stats, seen.homeStats, seen.weekly], [counts, counts, counts, counts, counts]);
  assert.deepEqual([seen.digestCount, seen.digestTitles, seen.weeklyTitles], [1, ["Example outbound_email_batch"], ["Example outbound_email_batch"]]);
  assert.deepEqual([seen.aged, seen.waitingForAdmin], [1, 1]);
  assert.ok(seen.today.some(([kind, count]) => kind === "approval_decisions" && count === 1));
});

test("Ask names an Admin as the person who approves a social post", async () => {
  const artistId = await band();
  const manager = await person(artistId, "member");
  await approval(artistId, "social_post_batch", { status: "pending", title: "Friday flyer" });
  await approval(artistId, "outbound_email_batch", { status: "pending", title: "Example Hall pitch" });
  const { answer } = await ask.ask(artistId, manager, "Which approvals are waiting?");
  assert.match(answer, /Friday flyer · pending · an Admin approves social posts/);
  assert.match(answer, /Example Hall pitch · pending(?! · an Admin)/);
});

test("the band-wide count used for the band's own alerts still includes social posts", async () => {
  const artistId = await band();
  await approval(artistId, "social_post_batch", { status: "pending" });
  assert.equal((await intelligence.getApprovalAttention(artistId)).pendingDecision, 1);
});
