import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import { review } from "../helpers/approval-review.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const load = async (path) => {
  const module = await import(`../../dist/${path}.js`);
  return module.default ?? module;
};
const { createPrismaClient } = await load("lib/prisma");
const { AuditService } = await load("audit/audit.service");
const { MembershipService } = await load("auth/membership.service");
const { RolePolicyService } = await load("auth/role-policy.service");
const { MembershipsAdminService } = await load("memberships/memberships-admin.service");
const { MembershipsController } = await load("memberships/memberships.controller");
const approvalsMod = await load("approvals/approvals.service");

const status = (code) => (error) => error.getStatus() === code;

async function setup(t) {
  const client = createPrismaClient();
  const prisma = { client };
  const audit = new AuditService(prisma);
  const roles = new RolePolicyService(prisma);
  const membership = new MembershipService(prisma);
  const admin = new MembershipsAdminService(prisma, audit, roles);
  const controller = new MembershipsController(
    {},
    admin,
    { getOrThrow: () => "https://web.example.test" },
    membership
  );
  const ids = [randomUUID(), randomUUID()];
  const [bandA, bandB] = ids;
  const operators = [];
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: ids } } });
    await client.artist.deleteMany({ where: { id: { in: ids } } });
    await client.operator.deleteMany({ where: { id: { in: operators } } });
    await client.$disconnect();
  });
  for (const id of ids) await client.artist.create({ data: { id, slug: id, name: id === bandA ? "Night Shift" : "Other Band" } });

  async function person(artistId, role, email = `${randomUUID()}@example.test`) {
    const op = await client.operator.create({ data: { email, name: email.split("@")[0] } });
    operators.push(op.id);
    await client.artistMembership.create({ data: { artistId, operatorId: op.id, role } });
    return op;
  }

  return { client, prisma, roles, membership, admin, controller, bandA, bandB, person, operators };
}

test("unauthorized promotions, cross-band targets and Free gated promotions are refused", async (t) => {
  const f = await setup(t);
  const owner = await f.person(f.bandA, "owner", "owner-a@example.test");
  const manager = await f.person(f.bandA, "member", "manager-a@example.test");
  const bandmate = await f.person(f.bandA, "viewer", "bandmate-a@example.test");
  const foreignOwner = await f.person(f.bandB, "owner", "owner-b@example.test");
  await f.client.artistMembership.create({ data: { artistId: f.bandB, operatorId: owner.id, role: "member" } });
  await f.client.artistPlan.create({ data: { artistId: f.bandA, plan: "free" } });
  await f.client.artistPlan.create({ data: { artistId: f.bandB, plan: "pro" } });

  await assert.rejects(
    () => f.controller.patchMembership(
      { artistId: f.bandA, operatorId: bandmate.id, role: "member" },
      { id: manager.id, email: manager.email }
    ),
    status(403)
  );
  await assert.rejects(
    () => f.admin.updateRole({
      artistId: f.bandA, targetOperatorId: bandmate.id, role: "owner",
      actorOperatorId: manager.id, actorLabel: manager.email
    }),
    status(403)
  );
  await assert.rejects(
    () => f.controller.patchMembership(
      { artistId: f.bandB, operatorId: foreignOwner.id, role: "member" },
      { id: owner.id, email: owner.email }
    ),
    status(403)
  );
  await assert.rejects(
    () => f.admin.updateRole({
      artistId: f.bandA, targetOperatorId: foreignOwner.id, role: "member",
      actorOperatorId: owner.id, actorLabel: owner.email
    }),
    status(404)
  );
  await assert.rejects(
    () => f.admin.updateRole({
      artistId: f.bandA, targetOperatorId: bandmate.id, role: "member",
      actorOperatorId: owner.id, actorLabel: owner.email
    }),
    (error) => error.getStatus() === 402
  );
  assert.equal((await f.client.artistMembership.findUnique({
    where: { operatorId_artistId: { operatorId: bandmate.id, artistId: f.bandA } }
  })).role, "viewer");
  assert.equal((await f.client.artistMembership.findUnique({
    where: { operatorId_artistId: { operatorId: owner.id, artistId: f.bandB } }
  })).role, "member");

  await f.client.artistPlan.update({ where: { artistId: f.bandA }, data: { plan: "pro" } });
  await f.admin.updateRole({
    artistId: f.bandA, targetOperatorId: bandmate.id, role: "member",
    actorOperatorId: owner.id, actorLabel: owner.email
  });
  assert.equal((await f.client.artistMembership.findUnique({
    where: { operatorId_artistId: { operatorId: bandmate.id, artistId: f.bandA } }
  })).role, "member");
  const audit = await f.client.auditEvent.findFirst({
    where: { artistId: f.bandA, action: "artist_membership.role_changed" },
    orderBy: { createdAt: "desc" }
  });
  assert.equal(audit.metadata.previousRole, "viewer");
  assert.equal(audit.metadata.nextRole, "member");
  assert.equal(audit.metadata.targetOperatorId, bandmate.id);
  assert.doesNotMatch(JSON.stringify(audit.metadata), /@example\.test|owner-a|bandmate-a/);
});

test("parallel last-owner demotions leave one owner", async (t) => {
  const f = await setup(t);
  const first = await f.person(f.bandA, "owner", "first-owner@example.test");
  const second = await f.person(f.bandA, "owner", "second-owner@example.test");
  const results = await Promise.allSettled([
    f.admin.updateRole({
      artistId: f.bandA, targetOperatorId: second.id, role: "member",
      actorOperatorId: first.id, actorLabel: first.email
    }),
    f.admin.updateRole({
      artistId: f.bandA, targetOperatorId: first.id, role: "member",
      actorOperatorId: second.id, actorLabel: second.email
    })
  ]);
  const owners = await f.client.artistMembership.count({
    where: { artistId: f.bandA, role: "owner" }
  });
  assert.equal(owners, 1);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const remaining = await f.client.artistMembership.findMany({ where: { artistId: f.bandA } });
  assert.equal(remaining.filter((row) => row.role === "owner").length, 1);
  assert.equal(remaining.length, 2);
});

test("a revoked member cannot reuse an open approval card", async (t) => {
  const f = await setup(t);
  const owner = await f.person(f.bandA, "owner", "owner-approve@example.test");
  const manager = await f.person(f.bandA, "member", "manager-approve@example.test");
  const approvals = new approvalsMod.ApprovalsService(
    f.prisma,
    { log: async () => {} },
    { resolveForArtist: async () => ({ gmail: { mode: "mock" } }) },
    { enqueueApprovalNotify: async () => {} }
  );
  const created = await f.client.approvalRequest.create({
    data: {
      artistId: f.bandA,
      title: "Draft",
      status: "pending",
      actionType: "outbound_email_batch",
      payload: { drafts: [{ message: { to: "room@example.test", subject: "Friday", body: "Open?" } }] }
    }
  });
  const row = await approvals.get(f.bandA, created.id);
  const input = { ...review(row), decision: "approve", surface: "web_approvals" };
  const card = await approvals.card(f.bandA, created.id, manager.id);
  assert.equal(card.canDecide, true);

  await f.admin.updateRole({
    artistId: f.bandA, targetOperatorId: manager.id, role: "viewer",
    actorOperatorId: owner.id, actorLabel: owner.email
  });
  await assert.rejects(
    () => f.roles.assertCanMutateWorkflow(manager.id, f.bandA),
    status(403)
  );
  const stale = await approvals.decisions.decide(f.bandA, created.id, manager, input);
  assert.equal(stale.outcome, "forbidden");
  const after = await approvals.card(f.bandA, created.id, manager.id);
  assert.equal(after.canDecide, false);
  assert.equal((await approvals.get(f.bandA, created.id)).status, "pending");

  await f.admin.removeMember({
    artistId: f.bandA, targetOperatorId: manager.id,
    actorOperatorId: owner.id, actorLabel: owner.email
  });
  await assert.rejects(() => approvals.card(f.bandA, created.id, manager.id), status(403));
  await assert.rejects(
    () => approvals.decisions.decide(f.bandA, created.id, manager, { ...input, idempotencyKey: randomUUID() }),
    status(403)
  );
});

test("team pagination starts without a cursor and refuses foreign or malformed cursors", async t => {
  const f = await setup(t);
  const owner = await f.person(f.bandA, "owner");
  await f.person(f.bandA, "member");
  await f.person(f.bandB, "viewer");
  const foreign = await f.client.artistMembership.findFirstOrThrow({ where: { artistId: f.bandB } });
  const first = await f.controller.listMembers(owner, f.bandA, "1");
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const next = await f.controller.listMembers(owner, f.bandA, "1", first.nextCursor);
  assert.equal(next.items.length, 1);
  assert.notEqual(next.items[0].id, first.items[0].id);
  assert.equal(next.nextCursor, null);
  await assert.rejects(f.controller.listMembers(owner, f.bandA, "1", foreign.id), status(400));
  await assert.rejects(f.controller.listMembers(owner, f.bandA, "1bad"), status(400));
});

test("an old confirmation cannot overwrite a different role on the same membership", async t => {
  const f = await setup(t);
  const owner = await f.person(f.bandA, "owner");
  const target = await f.person(f.bandA, "owner");
  await assert.rejects(f.controller.patchMembership({
    artistId: f.bandA, operatorId: target.id, expectedRole: "member", role: "viewer"
  }, owner), status(409));
  assert.equal(await f.roles.getRole(target.id, f.bandA), "owner");
  assert.equal(await f.client.auditEvent.count({ where: { artistId: f.bandA, action: "artist_membership.role_changed" } }), 0);
});
