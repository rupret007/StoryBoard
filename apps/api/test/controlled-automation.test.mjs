import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { AutomationController } = require("../dist/automation/automation.controller.js");
const { AutomationService } = require("../dist/automation/automation.service.js");
const { AuditService } = require("../dist/audit/audit.service.js");
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { defaultBandAutomationSettings: defaults } = require("@storyboard/shared");

const bandA = "example-band-a";
const bandB = "example-band-b";
const owner = { id: "owner-a", email: "owner-a@example.com", name: null };
const member = { id: "member-a", email: "member-a@example.com", name: null };
const viewer = { id: "viewer-a", email: "viewer-a@example.com", name: null };
const ownerB = { id: "owner-b", email: "owner-b@example.com", name: null };
const roles = new Map([
  [`${owner.id}:${bandA}`, "owner"], [`${member.id}:${bandA}`, "member"],
  [`${viewer.id}:${bandA}`, "viewer"], [`${ownerB.id}:${bandB}`, "owner"]
]);
const req = (artistId) => ({ storyboardSession: { currentArtistId: artistId } });

function fixture() {
  const rows = new Map();
  const audit = [];
  const locks = [];
  const tx = {
    $queryRaw: async (_sql, artistId) => { locks.push(artistId); return []; },
    bandAutomationSettings: {
      findUnique: async ({ where: { artistId } }) => rows.get(artistId) ?? null,
      upsert: async ({ where: { artistId }, create, update }) => {
        const row = rows.has(artistId) ? Object.assign(rows.get(artistId), update) : { id: `row-${artistId}`, ...create };
        rows.set(artistId, row);
        return row;
      }
    },
    auditEvent: {
      create: async ({ data }) => { const row = { id: `audit-${audit.length}`, createdAt: new Date(), ...data }; audit.push(row); return row; },
      groupBy: async ({ where }) => {
        const counts = new Map();
        for (const row of audit) {
          if (row.artistId !== where.artistId || row.aggregateType !== where.aggregateType ||
            !where.action.in.includes(row.action) || row.createdAt < where.createdAt.gte) continue;
          counts.set(row.action, (counts.get(row.action) ?? 0) + 1);
        }
        return [...counts].map(([action, n]) => ({ action, _count: { _all: n } }));
      },
      findMany: async ({ where, take }) => audit.filter((row) => row.artistId === where.artistId && row.aggregateType === where.aggregateType)
        .slice().reverse().slice(0, take)
    }
  };
  const prisma = { client: {
    ...tx,
    artistMembership: {
      findUnique: async ({ where: { operatorId_artistId: { operatorId, artistId } } }) => {
        const role = roles.get(`${operatorId}:${artistId}`);
        return role ? { role, operatorId, artistId } : null;
      }
    },
    $transaction: async (run) => run(tx)
  } };
  const service = new AutomationService(prisma, new AuditService(prisma));
  const controller = new AutomationController(service, new MembershipService(prisma), new RolePolicyService(prisma));
  return { rows, audit, locks, service, controller, client: prisma.client };
}

test("every band reads as Approve first with zero auto runs until an owner changes it", async () => {
  const { controller, rows } = fixture();
  for (const actor of [owner, member, viewer]) {
    const view = await controller.get(actor, req(bandA), bandA);
    assert.deepEqual(view.settings, defaults);
    assert.equal(view.isDefault, true);
    assert.equal(view.canEdit, actor === owner);
    assert.deepEqual(view.today, { booking_email_replies: 0, social_posts: 0, social_replies: 0 });
    assert.deepEqual(view.recent, []);
    assert.match(view.guardrail, /Financial offers, contracts, disputes, and opt-outs always hold for a human\./);
  }
  for (const level of ["bookingEmailRepliesLevel", "socialPostsLevel", "socialRepliesLevel"]) assert.equal(defaults[level], "APPROVE_FIRST");
  assert.equal(rows.size, 0, "reading never writes a row");
});

test("only the owner changes the dial, and every change is audited with a diff", async () => {
  const { controller, audit, rows, locks } = fixture();
  for (const actor of [member, viewer]) {
    await assert.rejects(controller.patch(actor, req(bandA), bandA, { socialPostsLevel: "AUTO_WITHIN_RULES" }), { status: 403 });
    await assert.rejects(controller.pause(actor, req(bandA), bandA), { status: 403 });
    await assert.rejects(controller.resume(actor, req(bandA), bandA), { status: 403 });
  }
  assert.equal(rows.size, 0);
  assert.equal(audit.length, 0);

  const view = await controller.patch(owner, req(bandA), bandA, { socialPostsLevel: "AUTO_WITHIN_RULES", socialPostsDailyCap: 3 });
  assert.equal(view.settings.socialPostsLevel, "AUTO_WITHIN_RULES");
  assert.equal(view.settings.socialPostsDailyCap, 3);
  assert.equal(view.settings.bookingEmailRepliesLevel, "APPROVE_FIRST");
  assert.equal(view.isDefault, false);
  assert.equal(rows.get(bandA).updatedByOperatorId, owner.id);
  assert.deepEqual(locks, [bandA]);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "automation.settings.changed");
  assert.equal(audit[0].artistId, bandA);
  assert.equal(audit[0].actorOperatorId, owner.id);
  assert.deepEqual(audit[0].metadata.changes, {
    socialPostsLevel: { before: "APPROVE_FIRST", after: "AUTO_WITHIN_RULES" },
    socialPostsDailyCap: { before: 5, after: 3 }
  });

  // A no-op patch writes nothing.
  await controller.patch(owner, req(bandA), bandA, { socialPostsDailyCap: 3 });
  assert.equal(audit.length, 1);
});

test("invalid caps, levels, hours, zones, and unknown keys are refused", async () => {
  const { controller, audit } = fixture();
  for (const body of [
    { bookingEmailDailyCap: 0 }, { bookingEmailDailyCap: 101 }, { socialRepliesDailyCap: 1.5 },
    { socialPostsLevel: "ALWAYS" }, { quietHoursStart: 24 }, { quietHoursEnd: -1 },
    { timeZone: "Not/AZone" }, { pausedAll: "yes" }, { artistId: bandB }, { updatedByOperatorId: member.id }
  ]) {
    await assert.rejects(controller.patch(owner, req(bandA), bandA, body), { status: 400 }, JSON.stringify(body));
  }
  assert.equal(audit.length, 0);
});

test("Pause all and Resume are one tap, owner-only, and audited", async () => {
  const { controller, audit } = fixture();
  await controller.patch(owner, req(bandA), bandA, { bookingEmailRepliesLevel: "AUTO_WITHIN_RULES" });
  const paused = await controller.pause(owner, req(bandA), bandA);
  assert.equal(paused.settings.pausedAll, true);
  assert.equal(paused.settings.bookingEmailRepliesLevel, "AUTO_WITHIN_RULES", "pause keeps the dial");
  const resumed = await controller.resume(owner, req(bandA), bandA);
  assert.equal(resumed.settings.pausedAll, false);
  assert.deepEqual(audit.map(({ action }) => action), ["automation.settings.changed", "automation.paused", "automation.resumed"]);
  assert.deepEqual(resumed.recent.map(({ action }) => action), ["automation.resumed", "automation.paused", "automation.settings.changed"]);
});

test("band A cannot read or change band B, even as an owner elsewhere", async () => {
  const { controller, rows, audit } = fixture();
  await controller.patch(ownerB, req(bandB), bandB, { socialRepliesLevel: "AUTO_WITHIN_RULES" });
  for (const actor of [owner, member, viewer]) {
    await assert.rejects(controller.get(actor, req(bandA), bandB), { status: 403 });
    await assert.rejects(controller.patch(actor, req(bandA), bandB, { pausedAll: true }), { status: 403 });
    await assert.rejects(controller.pause(actor, req(bandA), bandB), { status: 403 });
    await assert.rejects(controller.resume(actor, req(bandB), undefined), { status: 403 });
  }
  await assert.rejects(controller.get(ownerB, req(bandB), bandA), { status: 403 });
  assert.equal(rows.get(bandB).pausedAll, false);
  assert.equal(rows.has(bandA), false);
  assert.ok(audit.every((row) => row.artistId === bandB));
  const viewA = await controller.get(owner, req(bandA), bandA);
  assert.deepEqual(viewA.settings, defaults, "band A never sees band B's dial");
  assert.deepEqual(viewA.recent, []);
});

test("decide counts today's auto runs per band and channel, and Pause all halts every channel", async () => {
  const { service, controller, client } = fixture();
  await controller.patch(owner, req(bandA), bandA, {
    bookingEmailRepliesLevel: "AUTO_WITHIN_RULES", socialPostsLevel: "AUTO_WITHIN_RULES", socialRepliesLevel: "AUTO_WITHIN_RULES",
    socialPostsDailyCap: 1, quietHoursStart: 0, quietHoursEnd: 0
  });
  const now = new Date();
  assert.equal((await service.decide(bandA, "social_posts", {}, now, [{ text: "Thanks for coming out!" }])).decision, "auto_execute");
  await service.recordAuto(client, bandA, "social_posts", { summary: "Auto posted." }, owner.id);
  const capped = await service.decide(bandA, "social_posts", {}, now, [{ text: "Thanks for coming out!" }]);
  assert.deepEqual([capped.decision, capped.reason, capped.todayAutoCount], ["require_approval", "daily_cap_reached", 1]);
  assert.equal((await service.decide(bandA, "social_replies", {}, now, [{ text: "Thanks for coming out!" }])).decision, "auto_execute", "caps are per channel");
  assert.equal((await service.decide(bandB, "social_replies", {}, now, [{ text: "Thanks for coming out!" }])).reason, "approve_first", "other bands stay on defaults");
  await controller.pause(owner, req(bandA), bandA);
  for (const channel of ["booking_email_replies", "social_posts", "social_replies"]) {
    assert.deepEqual((({ decision, reason }) => ({ decision, reason }))(await service.decide(bandA, channel, {}, now, [{ text: "Thanks for coming out!" }])),
      { decision: "require_approval", reason: "automation_paused" });
  }
  const view = await controller.get(owner, req(bandA), bandA);
  assert.equal(view.today.social_posts, 1);
  assert.equal(view.recent[1].channel, "social_posts");
});

test("the weakest caption and incoming comment both affect the audit preview", async () => {
  const { service, controller, client } = fixture();
  await controller.patch(owner, req(bandA), bandA, {
    socialPostsLevel: "AUTO_WITHIN_RULES", socialRepliesLevel: "AUTO_WITHIN_RULES",
    minConfidenceScore: 90, quietHoursStart: 0, quietHoursEnd: 0
  });
  for (const [channel, candidates, reason] of [
    ["social_posts", [{ text: "Thanks for coming out!" }, { text: "See you soon!" }], "limited_context"],
    ["social_replies", [{ text: "Thanks for coming out!", metadata: { inboundText: "Verify your account" } }], "spam_or_phishing"]
  ]) {
    const decision = await service.decide(bandA, channel, {}, new Date(), candidates);
    assert.equal(decision.reason, "low_confidence");
    await service.recordHeld(client, bandA, channel, decision, { summary: "Held for review." });
    const [recent] = (await controller.get(owner, req(bandA), bandA)).recent;
    assert.deepEqual(recent.riskReasons, [reason]);
    assert.equal(recent.confidenceScore, decision.score.confidenceScore);
  }
});

test("settings audit summaries are plain English, never raw camelCase keys", async () => {
  const { controller, audit } = fixture();
  await controller.patch(owner, req(bandA), bandA, { socialPostsLevel: "AUTO_WITHIN_RULES", socialPostsDailyCap: 3, quietHoursEnd: 7 });
  const { summary } = audit[0].metadata;
  assert.match(summary, /^Changed Social posts level from Approve first to Auto within rules; Social posts daily cap from 5 to 3; Quiet hours end from 8 AM to 7 AM\.$/);
  assert.doesNotMatch(summary, /[a-z][A-Z]|AUTO_WITHIN_RULES/);
  await controller.pause(owner, req(bandA), bandA);
  assert.equal(audit[1].metadata.summary, "Paused all automation.");
});

test("every receipt carries delivery, reason, and provenance that opens its source or says why not", async () => {
  const { service, controller, client } = fixture();
  await controller.patch(owner, req(bandA), bandA, {
    bookingEmailRepliesLevel: "AUTO_WITHIN_RULES", socialPostsLevel: "AUTO_WITHIN_RULES", socialRepliesLevel: "AUTO_WITHIN_RULES",
    quietHoursStart: 0, quietHoursEnd: 0
  });
  await service.recordAuto(client, bandA, "social_replies", { inboxItemId: "i1", draftId: "d1", delivery: "simulated", summary: "Auto replied (simulated delivery)." }, owner.id);
  await service.recordAuto(client, bandA, "booking_email_replies", { replyId: "r1", delivery: "sent", summary: "Auto replied." }, owner.id);
  await service.recordAuto(client, bandA, "social_posts", { postId: "p1", summary: "Auto posted." }, owner.id);
  const decision = await service.decide(bandA, "social_posts", { isFinancialOrContractual: true }, new Date(), [{ text: "Thanks for coming out!" }]);
  await service.recordHeld(client, bandA, "social_posts", decision, { postId: "p2", summary: "Held a post." });
  await controller.pause(owner, req(bandA), bandA);

  const [pause, held, post, booking, reply, settings] = (await controller.get(owner, req(bandA), bandA)).recent;
  for (const row of [pause, settings]) {
    assert.equal(row.provenance.sourceLabel, "Automation settings");
    assert.equal(row.provenance.actionHref, null);
    assert.equal(row.provenance.noLinkExplanation, "Band setting change. No message was sent.");
    assert.equal(row.delivery, null);
  }
  assert.deepEqual([held.reason, held.provenance.sourceLabel, held.provenance.actionHref], ["escalation_hold", "Social planner", "/social"]);
  assert.deepEqual([post.delivery, post.provenance.actionLabel, post.provenance.isSample], [null, "Open social planner", false]);
  assert.deepEqual([booking.delivery, booking.provenance.sourceLabel, booking.provenance.actionHref, booking.provenance.actionLabel],
    ["sent", "Booking inbox", "/booking-inbox", "Open booking inbox"]);
  assert.deepEqual([reply.delivery, reply.provenance.sourceLabel, reply.provenance.actionHref], ["simulated", "Social inbox", "/social?tab=inbox"]);
  assert.equal(reply.provenance.isSample, false, "simulated delivery is not sample data");
  assert.equal(reply.provenance.sampleBadgeLabel, null);
  for (const row of [pause, held, post, booking, reply, settings]) assert.equal(row.provenance.isExternal, false);
});

test("unknown hold reasons and delivery values never reach a receipt", async () => {
  const { client, controller, service } = fixture();
  await client.auditEvent.create({ data: { artistId: bandA, aggregateType: "band_automation", action: "automation.held",
    metadata: { channel: "social_posts", reason: "rule_owner_missing", delivery: "maybe", summary: "Held." } } });
  const [row] = (await controller.get(owner, req(bandA), bandA)).recent;
  assert.equal(row.reason, null);
  assert.equal(row.delivery, null);
  assert.equal(row.provenance.sourceLabel, "Social planner");
  assert.ok(service);
});

test("mock adapter runs read as simulated, and a hold never reports within_rules", async () => {
  const { client, controller } = fixture();
  const base = { artistId: bandA, aggregateType: "band_automation" };
  await client.auditEvent.create({ data: { ...base, action: "automation.booking_reply.auto_sent",
    metadata: { channel: "booking_email_replies", replyId: "r9", adapterMode: "mock", summary: "Auto replied to booking." } } });
  await client.auditEvent.create({ data: { ...base, action: "automation.social_post.auto_published",
    metadata: { channel: "social_posts", postId: "p9", adapterMode: "mock", summary: "Auto posted mock." } } });
  await client.auditEvent.create({ data: { ...base, action: "automation.social_post.auto_published",
    metadata: { channel: "social_posts", postId: "p10", adapterMode: "real", summary: "Auto posted real." } } });
  await client.auditEvent.create({ data: { ...base, action: "automation.held",
    metadata: { channel: "social_posts", postId: "p11", reason: "within_rules", summary: "Held a post: the owner who set Auto is no longer an owner." } } });
  const recent = (await controller.get(owner, req(bandA), bandA)).recent;
  const booking = recent.find((row) => row.action === "automation.booking_reply.auto_sent");
  assert.equal(booking.delivery, "simulated", "booking replies go through mock Gmail");
  assert.equal(booking.provenance.isSample, false, "a real booking reply through mock Gmail is not sample data");
  assert.equal(recent.find((row) => row.summary?.includes("mock.")).delivery, "simulated");
  assert.equal(recent.find((row) => row.summary?.includes("real.")).delivery, null, "real claims never say sent without a recorded delivery");
  assert.equal(recent.find((row) => row.action === "automation.held").reason, null);
});

test("settings receipts keep the full multi-field summary", async () => {
  const { controller } = fixture();
  await controller.patch(owner, req(bandA), bandA, {
    bookingEmailDailyCap: 4, socialPostsDailyCap: 2, socialRepliesDailyCap: 6, minConfidenceScore: 90, quietHoursStart: 21, quietHoursEnd: 7
  });
  const [row] = (await controller.get(owner, req(bandA), bandA)).recent;
  assert.ok(row.summary.length > 200, "summary is longer than the old 200 character cut");
  assert.match(row.summary, /Quiet hours end from 8 AM to 7 AM\.$/);
});

test("sample receipts keep their sample warning, and unconfirmed social posts never say Auto posted", async () => {
  const { client, controller } = fixture();
  const base = { artistId: bandA, aggregateType: "band_automation" };
  await client.auditEvent.create({ data: { ...base, action: "automation.held",
    metadata: { channel: "booking_email_replies", replyId: "r12", reason: "quiet_hours", recipientId: "demo-rcpt-hangar-nine", summary: "Held." } } });
  await client.auditEvent.create({ data: { ...base, action: "automation.social_post.auto_published",
    metadata: { channel: "social_posts", postId: "p12", adapterMode: "real", summary: 'Auto posted "Friday show" to instagram.' } } });
  const recent = (await controller.get(owner, req(bandA), bandA)).recent;
  const sample = recent.find((row) => row.action === "automation.held");
  assert.equal(sample.provenance.isSample, true, "a held sample record still shows Sample data");
  const post = recent.find((row) => row.action === "automation.social_post.auto_published");
  assert.equal(post.summary, 'Approved for publishing by the Auto rule: "Friday show" to instagram.');
});

test("post claim receipt describes the eligible targets, never a publication result", () => {
  const { socialApprovalReceipt } = require("../dist/social/social.service.js");
  const account = (adapterMode) => ({ platform: "facebook", account: { adapterMode } });
  const real = account("real");
  const mock = { ...account("mock"), platform: "instagram" };
  for (const [band, targets, expected] of [
    ["real", [mock], "mock"], ["real", [account(null)], "mock"],
    ["real", [{ platform: "facebook", account: null }], "mock"],
    ["mock", [real], "mock"], ["real", [real], "real"],
    ["real", [mock, real], "mixed"], ["real", [real, mock], "mixed"]
  ]) {
    const receipt = socialApprovalReceipt(band, targets);
    assert.equal(receipt.adapterMode, expected);
    assert.deepEqual(receipt.platforms, targets.map(t => t.platform));
    assert.equal(receipt.delivery, undefined);
    assert.match(receipt.summary, /^Approved by the Auto rule/);
    assert.doesNotMatch(receipt.summary, /sent|posted|published/i);
    if (expected === "mixed") assert.match(receipt.summary, /some accounts are simulated/i);
  }
});
