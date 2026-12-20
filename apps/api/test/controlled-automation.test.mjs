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
