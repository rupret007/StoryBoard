import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { createRequire } from "node:module";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const require = createRequire(import.meta.url);
const { Test } = require("@nestjs/testing");
const { FastifyAdapter } = require("@nestjs/platform-fastify");
const { ConfigService } = require("@nestjs/config");
const { ApprovalsService } = require("../../dist/approvals/approvals.service.js");
const { createPrismaClient } = require("../../dist/lib/prisma.js");
const { PrismaService } = require("../../dist/prisma/prisma.service.js");
const { AuditService } = require("../../dist/audit/audit.service.js");
const { AuthService } = require("../../dist/auth/auth.service.js");
const { SignupPolicyService } = require("../../dist/auth/signup-policy.service.js");
const { SessionAuthGuard } = require("../../dist/auth/session-auth.guard.js");
const { MembershipService } = require("../../dist/auth/membership.service.js");
const { RolePolicyService } = require("../../dist/auth/role-policy.service.js");
const { signSessionPayload } = require("../../dist/auth/session-cookie.js");
const { AutomationService } = require("../../dist/automation/automation.service.js");
const { AutomationController } = require("../../dist/automation/automation.controller.js");
const { SocialInboxService } = require("../../dist/manager/social-inbox.service.js");
const { SocialService } = require("../../dist/social/social.service.js");
const { SocialExecutionService } = require("../../dist/social/social-execution.service.js");
const { automationLocalHour } = require("@storyboard/shared");

const secret = "controlled-automation-integration-secret";
const client = createPrismaClient();
const prisma = { client };
const audit = new AuditService(prisma);
const automation = new AutomationService(prisma, audit);
const artists = [];
const operators = [];

after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: operators } } });
  await client.$disconnect();
});

async function band(label) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: `Example ${label}`, slug: `example-automation-${label}-${suffix}` } });
  artists.push(artist.id);
  const owner = await client.operator.create({ data: { email: `owner-${label}-${suffix}@example.test` } });
  const member = await client.operator.create({ data: { email: `member-${label}-${suffix}@example.test` } });
  operators.push(owner.id, member.id);
  await client.artistMembership.createMany({ data: [
    { artistId: artist.id, operatorId: owner.id, role: "owner" },
    { artistId: artist.id, operatorId: member.id, role: "member" }
  ] });
  return { artistId: artist.id, owner: { id: owner.id, email: owner.email, name: null }, member: { id: member.id, email: member.email, name: null } };
}

const noQuiet = { quietHoursStart: 0, quietHoursEnd: 0 };
const autoAll = { bookingEmailRepliesLevel: "AUTO_WITHIN_RULES", socialPostsLevel: "AUTO_WITHIN_RULES", socialRepliesLevel: "AUTO_WITHIN_RULES", ...noQuiet };
const autoRuns = (artistId, action) => client.auditEvent.count({ where: { artistId, aggregateType: "band_automation", action } });

test("HTTP: defaults, owner-only changes, Pause all, and band isolation", async () => {
  const a = await band("http-a");
  const b = await band("http-b");
  const module = await Test.createTestingModule({
    controllers: [AutomationController],
    providers: [
      AuthService, SignupPolicyService, SessionAuthGuard, MembershipService, RolePolicyService, AuditService, AutomationService,
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: secret, SIGNUP_MODE: "invite" }) },
      { provide: PrismaService, useValue: prisma }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const headers = (operatorId, artistId, json) => ({
    cookie: `sb_session=${signSessionPayload({ v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 60_000 }, secret)}`,
    "x-artist-id": artistId, ...(json ? { "content-type": "application/json" } : {})
  });
  const call = (method, url, operatorId, artistId, payload) =>
    app.inject({ method, url, headers: headers(operatorId, artistId, Boolean(payload)), ...(payload ? { payload } : {}) });
  try {
    assert.equal((await app.inject({ method: "GET", url: "/automation" })).statusCode, 401);
    const read = await call("GET", "/automation", a.member.id, a.artistId);
    assert.equal(read.statusCode, 200);
    const view = read.json();
    assert.equal(view.isDefault, true);
    assert.deepEqual([view.settings.bookingEmailRepliesLevel, view.settings.socialPostsLevel, view.settings.socialRepliesLevel],
      ["APPROVE_FIRST", "APPROVE_FIRST", "APPROVE_FIRST"]);
    assert.equal(view.canEdit, false);

    assert.equal((await call("PATCH", "/automation", a.member.id, a.artistId, { socialPostsLevel: "AUTO_WITHIN_RULES" })).statusCode, 403);
    assert.equal((await call("POST", "/automation/pause", a.member.id, a.artistId)).statusCode, 403);
    assert.equal((await call("GET", "/automation", a.owner.id, b.artistId)).statusCode, 403);
    assert.equal((await call("PATCH", "/automation", a.owner.id, b.artistId, { pausedAll: true })).statusCode, 403);
    assert.equal((await call("POST", "/automation/resume", a.owner.id, b.artistId)).statusCode, 403);
    assert.equal((await call("PATCH", "/automation", a.owner.id, a.artistId, { socialPostsDailyCap: 0 })).statusCode, 400);
    assert.equal((await call("PATCH", "/automation", a.owner.id, a.artistId, { artistId: b.artistId })).statusCode, 400);
    assert.equal(await client.bandAutomationSettings.count({ where: { artistId: { in: [a.artistId, b.artistId] } } }), 0);

    const changed = await call("PATCH", "/automation", a.owner.id, a.artistId, { socialRepliesLevel: "AUTO_WITHIN_RULES", socialRepliesDailyCap: 4 });
    assert.equal(changed.statusCode, 200);
    assert.equal(changed.json().settings.socialRepliesLevel, "AUTO_WITHIN_RULES");
    const paused = await call("POST", "/automation/pause", a.owner.id, a.artistId);
    assert.equal(paused.json().settings.pausedAll, true);
    assert.deepEqual(paused.json().recent.map(({ action }) => action), ["automation.paused", "automation.settings.changed"]);
    const row = await client.bandAutomationSettings.findUniqueOrThrow({ where: { artistId: a.artistId } });
    assert.equal(row.updatedByOperatorId, a.owner.id);
    assert.equal(row.bookingEmailRepliesLevel, "APPROVE_FIRST");

    const other = (await call("GET", "/automation", b.owner.id, b.artistId)).json();
    assert.equal(other.isDefault, true);
    assert.equal(other.settings.pausedAll, false);
    assert.deepEqual(other.recent, []);
  } finally {
    await app.close();
  }
});

test("social replies: Approve first does nothing; Auto within rules replies to routine comments only", async () => {
  const a = await band("replies-a");
  const b = await band("replies-b");
  const inbox = new SocialInboxService(prisma, audit, automation);
  const actor = { label: a.member.email, operatorId: a.member.id };
  const record = async (body, artistId = a.artistId, extra = {}) =>
    (await inbox.recordItem(artistId, { platform: "instagram", kind: extra.kind ?? "dm", authorLabel: "Fan", body, ...extra }, actor)).recordedId;

  const uncertain = await band("uncertain-delivery");
  const owner = { label: uncertain.owner.email, operatorId: uncertain.owner.id };
  await automation.update(uncertain.artistId, uncertain.owner, autoAll);
  const pending = await inbox.recordItem(uncertain.artistId, {
    platform: "instagram", kind: "comment", authorLabel: "Guest", body: "Thank you for the show!"
  }, owner);
  await client.socialReplyDraft.create({
    data: { inboxItemId: pending.recordedId, body: "Thank you!", status: "failed" }
  });
  assert.equal((await inbox.autoReplyIfAllowed(uncertain.artistId, pending.recordedId, owner)).executed, false);
  assert.equal((await inbox.processAutoReplies(uncertain.artistId, owner)).checked, 0);
  assert.equal(await client.approvalRequest.count({ where: { artistId: uncertain.artistId } }), 0);
  assert.equal(await client.socialReplyDraft.count({ where: { inboxItemId: pending.recordedId } }), 1);

  // An owner edit must not become eligible when an Auto rule is enabled later.
  const manual = await band("manual-reply");
  const author = { label: manual.owner.email, operatorId: manual.owner.id };
  const makeReview = async (externalId) => {
    const comment = await inbox.recordItem(manual.artistId, {
      platform: "instagram", kind: "comment", authorLabel: "Guest", body: "Great show!", externalId
    }, author);
    const draft = await inbox.draftReply(manual.artistId, comment.recordedId, author);
    return inbox.commentReview(manual.artistId, author.operatorId, draft.draftId);
  };
  const edit = await makeReview("edited");
  const skip = await makeReview("skipped");
  const changed = await inbox.reviseComment(manual.artistId, edit.draftId,
    { action: "edit", review: edit, reply: "Thanks!" }, author);
  await inbox.reviseComment(manual.artistId, skip.draftId, { action: "skip", review: skip }, author);
  await automation.update(manual.artistId, manual.owner, autoAll);
  for (const comment of [edit, skip]) {
    assert.equal((await inbox.autoReplyIfAllowed(manual.artistId, comment.itemId, author)).executed, false);
    await assert.rejects(inbox.draftReply(manual.artistId, comment.itemId, author), error => error.getStatus() === 409);
  }
  assert.equal((await inbox.processAutoReplies(manual.artistId, author)).checked, 0);
  assert.equal((await inbox.commentReview(manual.artistId, author.operatorId, changed.nextDraftId)).reply, "Thanks!");
  await inbox.recordItem(manual.artistId, {
    platform: "instagram", kind: "comment", authorLabel: "Guest", body: "Loved the songs!", externalId: "edited"
  }, author);
  await assert.rejects(inbox.commentReview(manual.artistId, author.operatorId, changed.nextDraftId),
    error => error.getStatus() === 404);
  assert.equal((await inbox.autoReplyIfAllowed(manual.artistId, edit.itemId, author)).executed, false);
  assert.equal(await client.approvalRequest.count({ where: { artistId: manual.artistId } }), 0);

  for (const body of ["What time are doors?", "Can you play our venue on June 12?", "Terrible sound", "Hello"]) {
    await inbox.recordItem(manual.artistId, {
      platform: "instagram", kind: "comment", authorLabel: "Guest", body, externalId: "edited"
    }, author);
    await inbox.draftReply(manual.artistId, edit.itemId, author);
    const fresh = await inbox.draftReply(manual.artistId, edit.itemId, author);
    const held = await inbox.commentReview(manual.artistId, author.operatorId, fresh.draftId);
    assert.equal(held.skipOnly, true, body);
    assert.equal(held.reply, "");
    await assert.rejects(inbox.reviseComment(manual.artistId, fresh.draftId,
      { action: "edit", review: held, reply: "Thanks!" }, author), error => error.getStatus() === 409);
    await inbox.reviseComment(manual.artistId, fresh.draftId, { action: "skip", review: held }, author);
    assert.equal((await inbox.autoReplyIfAllowed(manual.artistId, edit.itemId, author)).executed, false);
  }
  assert.equal(await client.approvalRequest.count({ where: { artistId: manual.artistId } }), 0);

  const thanksId = await record("Great show last night, thank you!");
  const idle = await inbox.autoReplyIfAllowed(a.artistId, thanksId, actor);
  assert.deepEqual([idle.decision, idle.executed], ["require_approval", false], "the default never auto-replies");
  assert.equal(await client.socialReplyDraft.count({ where: { inboxItemId: thanksId } }), 0, "nothing is even drafted");
  assert.equal(await client.approvalRequest.count({ where: { artistId: a.artistId } }), 0);

  await automation.update(a.artistId, a.owner, { ...autoAll, socialRepliesDailyCap: 2 });
  const commentHold = await record("Great show last night, thank you!", a.artistId, { kind: "comment" });
  const heldComment = await inbox.autoReplyIfAllowed(a.artistId, commentHold, actor);
  assert.deepEqual([heldComment.reason, heldComment.executed], ["owner_review", false]);
  assert.equal(await client.approvalRequest.count({ where: { artistId: a.artistId } }), 0);
  const duplicate = await record("Thank you for a great show!");
  await client.socialReplyDraft.createMany({
    data: ["Thanks!", "Thank you!"].map((body) => ({ inboxItemId: duplicate, body, status: "drafted" }))
  });
  const pause = await inbox.autoReplyIfAllowed(a.artistId, duplicate, actor);
  assert.deepEqual([pause.reason, pause.executed], ["multiple_replies", false]);
  assert.equal(await autoRuns(a.artistId, "automation.held"), 1);
  assert.equal(await client.approvalRequest.count({ where: { artistId: a.artistId } }), 0);
  const done = await inbox.autoReplyIfAllowed(a.artistId, thanksId, actor);
  assert.deepEqual([done.decision, done.executed], ["auto_execute", true]);
  const reply = await client.socialReplyDraft.findFirstOrThrow({ where: { inboxItemId: thanksId } });
  assert.equal(reply.status, "approved", "simulated delivery is never shown as Sent");
  assert.equal(reply.approvedBy, "Auto within rules");
  assert.match(reply.sentExternalId, /^simulated:/);
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: reply.approvalRequestId } });
  assert.equal(approval.artistId, a.artistId);
  assert.equal(approval.payload.automated, true);
  assert.equal(approval.payload.delivery, "simulated");
  assert.equal(await autoRuns(a.artistId, "automation.social_reply.auto_sent"), 1);

  // Idempotent: a retry never writes a second approval or run.
  const again = await inbox.autoReplyIfAllowed(a.artistId, thanksId, actor);
  assert.deepEqual([again.reason, again.executed], ["already_reviewed", false]);
  assert.equal(await client.approvalRequest.count({ where: { artistId: a.artistId } }), 1);

  for (const [body, extra] of [
    ["Buy cheap followers now at spam.example", {}],
    ["You guys are trash and you suck", {}],
    ["Can you play our bar on Friday? What is your fee?", {}],
    ["Please stop messaging me", { authorLabel: "Stop Fan" }],
    ["Great show, thanks!", { platform: "tiktok" }]
  ]) {
    const id = await record(body, a.artistId, extra);
    const held = await inbox.autoReplyIfAllowed(a.artistId, id, actor);
    assert.equal(held.executed, false, body);
    assert.equal(held.decision, "require_approval", body);
    assert.equal(await client.approvalRequest.count({ where: { artistId: a.artistId, sourceKey: { contains: id } } }), 0, body);
  }
  const hiddenThanks = await client.socialInboxItem.create({
    data: {
      artistId: a.artistId, platform: "instagram", kind: "dm",
      externalId: `hidden-thanks-${randomUUID().slice(0, 8)}`,
      authorLabel: "Hidden Thanks", body: `Loved the set ${"f".repeat(32)}`,
      triage: "thanks", needsReply: true
    }
  });
  const heldHidden = await inbox.autoReplyIfAllowed(a.artistId, hiddenThanks.id, actor);
  assert.equal(heldHidden.executed, false);
  assert.equal(heldHidden.decision, "require_approval");
  assert.equal(await client.approvalRequest.count({ where: { artistId: a.artistId, sourceKey: { contains: hiddenThanks.id } } }), 0);
  assert.equal((await client.socialReplyDraft.findFirstOrThrow({ where: { inboxItemId: hiddenThanks.id } })).status, "drafted");
  assert.equal(await autoRuns(a.artistId, "automation.social_reply.auto_sent"), 1);
  assert.ok(await autoRuns(a.artistId, "automation.held") >= 5);

  const earlierThanks = await record("Loved the encore, thank you!", a.artistId, { authorLabel: "Earlier Fan" });
  await inbox.draftReply(a.artistId, earlierThanks, actor);
  await record("Please stop messaging me", a.artistId, { authorLabel: "Earlier Fan" });
  const heldEarlier = await inbox.autoReplyIfAllowed(a.artistId, earlierThanks, actor);
  assert.equal(heldEarlier.executed, false);
  assert.equal(heldEarlier.reason, "opted_out");
  assert.equal((await client.socialReplyDraft.findFirstOrThrow({ where: { inboxItemId: earlierThanks } })).status, "drafted");
  assert.equal(await autoRuns(a.artistId, "automation.social_reply.auto_sent"), 1);

  const staleThanks = await record("Loved the bridge, thank you!", a.artistId, { authorLabel: "Stale Fan" });
  await inbox.draftReply(a.artistId, staleThanks, actor);
  await client.socialReplyDraft.updateMany({
    where: { inboxItemId: staleThanks }, data: { body: "That is not on file." }
  });
  const heldStale = await inbox.autoReplyIfAllowed(a.artistId, staleThanks, actor);
  assert.equal(heldStale.executed, false);
  assert.equal(heldStale.reason, "stale_draft");
  assert.equal((await client.socialReplyDraft.findFirstOrThrow({ where: { inboxItemId: staleThanks } })).status, "drafted");
  assert.equal(await autoRuns(a.artistId, "automation.social_reply.auto_sent"), 1);

  // Daily cap of two: the second routine reply runs, the third holds.
  const second = await inbox.autoReplyIfAllowed(a.artistId, await record("Loved the set, thanks so much!"), actor);
  assert.equal(second.executed, true);
  const capped = await inbox.autoReplyIfAllowed(a.artistId, await record("Thanks for a great night!"), actor);
  assert.deepEqual([capped.reason, capped.executed], ["daily_cap_reached", false]);

  // Pause all halts the channel immediately.
  await automation.update(a.artistId, a.owner, { socialRepliesDailyCap: 50 });
  await automation.setPaused(a.artistId, a.owner, true);
  const paused = await inbox.autoReplyIfAllowed(a.artistId, await record("Thanks again, great show!"), actor);
  assert.deepEqual([paused.reason, paused.executed], ["automation_paused", false]);
  await automation.setPaused(a.artistId, a.owner, false);

  // Quiet hours covering the current hour hold the reply.
  const hour = automationLocalHour(new Date(), "America/Chicago");
  await automation.update(a.artistId, a.owner, { quietHoursStart: hour, quietHoursEnd: (hour + 1) % 24 });
  const quiet = await inbox.autoReplyIfAllowed(a.artistId, await record("Thank you, see you next time!"), actor);
  assert.deepEqual([quiet.reason, quiet.executed], ["quiet_hours", false]);
  await automation.update(a.artistId, a.owner, { ...noQuiet, socialRepliesDailyCap: 50 });
  const staleFlag = await record("Loved the lights, thank you!", a.artistId, { authorLabel: "Flag Fan" });
  await inbox.draftReply(a.artistId, staleFlag, actor);
  await client.socialInboxItem.update({
    where: { id: staleFlag }, data: { triage: "spam", needsReply: false }
  });
  const swept = await inbox.processAutoReplies(a.artistId, actor);
  assert.equal(swept.results.some((row) => row.itemId === staleFlag && row.executed), true);
  assert.equal((await client.socialReplyDraft.findFirstOrThrow({ where: { inboxItemId: staleFlag } })).status, "approved");

  // Band B stays on its own defaults.
  const otherId = await record("Great show, thank you!", b.artistId);
  const other = await inbox.autoReplyIfAllowed(b.artistId, otherId, { label: b.member.email, operatorId: b.member.id });
  assert.equal(other.executed, false);
  // Band B's sweep never touches band A's items.
  assert.equal((await inbox.processAutoReplies(b.artistId, { label: b.owner.email, operatorId: b.owner.id })).checked, 0);
  await automation.update(b.artistId, b.owner, autoAll);
  await assert.rejects(inbox.autoReplyIfAllowed(b.artistId, thanksId, actor), { status: 404 });
  assert.equal(await autoRuns(b.artistId, "automation.social_reply.auto_sent"), 0);
});

test("social posts: auto-publish runs once through the approval executor, inside the cap, and holds on pause", async () => {
  const a = await band("posts-a");
  const b = await band("posts-b");
  const config = new ConfigService({ SOCIAL_ADAPTER: "mock", SOCIAL_ENABLED_PLATFORMS: "facebook,instagram,youtube" });
  const execution = new SocialExecutionService(prisma, audit, config, null);
  const executed = [];
  const executionErrors = [];
  const approvals = new ApprovalsService(prisma, audit, { resolveForArtist: async () => ({}) },
    { enqueueApprovalNotify: async () => {} }, {
      async executeApproved(...args) {
        executed.push(args[1]);
        return execution.executeApproved(...args).catch(error => {
          executionErrors.push(error.message);
          throw error;
        });
      }
    });
  const social = new SocialService(prisma, approvals, audit, execution, {}, automation);
  for (const { artistId } of [a, b]) {
    await client.socialAccount.create({ data: { artistId, platform: "facebook", accountLabel: "Example Page", externalAccountId: `page-${artistId}`, voiceKey: "unknown", scopes: [] } });
  }
  const ready = async ({ artistId }, note) => {
    const account = await client.socialAccount.findFirstOrThrow({ where: { artistId } });
    const post = await client.socialPost.create({ data: { artistId, note, voiceKey: "unknown", status: "pending_approval" } });
    await client.socialPostTarget.create({ data: { postId: post.id, accountId: account.id, platform: "facebook", caption: `${note} Doors at eight.`, tags: [], status: "pending" } });
    const approval = await client.approvalRequest.create({ data: {
      artistId, title: note, actionType: "social_post_batch", payload: {}, status: "pending", sourceKey: `social_post:${post.id}`
    } });
    await client.socialPost.update({ where: { id: post.id }, data: { approvalRequestId: approval.id } });
    return post.id;
  };

  const first = await ready(a, "Friday show");
  const idle = await social.publishIfAutoAllowed(a.artistId, first);
  assert.deepEqual([idle.reason, idle.executed], ["approve_first", false], "the default leaves posts in Approvals");
  assert.equal((await client.approvalRequest.findFirstOrThrow({ where: { sourceKey: `social_post:${first}` } })).status, "pending");

  await automation.update(a.artistId, a.owner, { ...autoAll, socialPostsDailyCap: 1 });
  const run = await social.publishIfAutoAllowed(a.artistId, first);
  assert.deepEqual([run.decision, run.executed], ["auto_execute", true]);
  assert.deepEqual(executionErrors, []);
  const approval = await client.approvalRequest.findFirstOrThrow({ where: { sourceKey: `social_post:${first}` } });
  assert.equal(approval.approvedBy, "Auto within rules");
  const decision = await client.auditEvent.findFirstOrThrow({ where: { aggregateId: approval.id, action: "approval.approved" } });
  assert.deepEqual([decision.actorOperatorId, decision.metadata.approvalBasis, decision.metadata.level], [a.owner.id, "standing_rule", "AUTO_WITHIN_RULES"]);
  assert.ok(approval.executionAttemptedAt);
  const logs = await client.socialSendLog.findMany({ where: { postId: first } });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].outcome, "simulated");
  assert.equal(logs[0].adapterMode, "mock");
  assert.equal(await autoRuns(a.artistId, "automation.social_post.auto_published"), 1);

  const claim = await client.auditEvent.findFirstOrThrow({ where: { artistId: a.artistId, action: "automation.social_post.auto_published" } });
  assert.equal(claim.metadata.summary, "Approved by the Auto rule for facebook.");
  assert.equal(claim.metadata.adapterMode, "mock");
  assert.equal(claim.metadata.delivery, undefined);

  // Retries never double-post.
  const retry = await social.publishIfAutoAllowed(a.artistId, first);
  assert.deepEqual([retry.reason, retry.executed], ["already_reviewed", false]);
  assert.equal(executed.length, 1);
  assert.equal(await client.socialSendLog.count({ where: { postId: first } }), 1);

  // Over the cap: holds for a person.
  const second = await ready(a, "Saturday show");
  const capped = await social.processScheduledAutoPosts(a.artistId);
  assert.equal(capped.executed, 0);
  assert.equal(capped.results[0].reason, "daily_cap_reached");
  assert.equal((await client.approvalRequest.findFirstOrThrow({ where: { sourceKey: `social_post:${second}` } })).status, "pending");

  // Pause all halts the channel even with room under the cap.
  await automation.update(a.artistId, a.owner, { socialPostsDailyCap: 10 });
  await automation.setPaused(a.artistId, a.owner, true);
  const paused = await social.publishIfAutoAllowed(a.artistId, second);
  assert.deepEqual([paused.reason, paused.executed], ["automation_paused", false]);
  await automation.setPaused(a.artistId, a.owner, false);
  const resumed = await social.processScheduledAutoPosts(a.artistId);
  assert.equal(resumed.executed, 1);

  // Band B is untouched by band A's dial and sweep.
  const otherPost = await ready(b, "Other band show");
  assert.equal((await social.processScheduledAutoPosts(b.artistId)).checked, 0);
  assert.equal((await client.approvalRequest.findFirstOrThrow({ where: { sourceKey: `social_post:${otherPost}` } })).status, "pending");
  assert.equal((await social.publishIfAutoAllowed(a.artistId, otherPost)).reason, "no_approval_record");
  assert.equal(executed.length, 2);
});
