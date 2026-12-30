import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { validateMemberAccountLink } = require("../dist/manager/member-account-link.js");
const { ManagerController } = require("../dist/manager/manager.controller.js");
const { ManagerService } = require("../dist/manager/manager.service.js");
const { OperationsService } = require("../dist/operations/operations.service.js");

function fixture() {
  let state = {
    members: [
      { id: "performer-a", artistId: "band-a", name: "Player", linkedOperatorId: null, active: true },
      { id: "performer-b", artistId: "band-b", name: "Example Performer", linkedOperatorId: null, active: true }
    ],
    participant: { id: "participant-a", response: "unknown", assignment: "Lead vocal", notes: "Bring guitar" },
    audits: []
  };
  let failAudit = false;
  const memberships = new Map([["owner", "owner"], ["player", "member"], ["viewer", "viewer"]]);
  const matchesWhere = (member, where) => Object.entries(where).every(([key, value]) =>
    value === undefined || member[key] === value
  );
  const makeClient = (getState) => ({
    artistMembership: { findUnique: async ({ where }) => where.operatorId_artistId.artistId === "band-a" && memberships.has(where.operatorId_artistId.operatorId) ? { role: memberships.get(where.operatorId_artistId.operatorId) } : null },
    bandMember: {
      findMany: async ({ where = {} } = {}) => getState().members.filter((member) => matchesWhere(member, where)),
      findUnique: async ({ where }) => {
        const { artistId, linkedOperatorId } = where.artistId_linkedOperatorId;
        return structuredClone(getState().members.find((member) => member.artistId === artistId && member.linkedOperatorId === linkedOperatorId) ?? null);
      },
      findFirst: async ({ where = {} } = {}) => structuredClone(
        getState().members.find((member) => matchesWhere(member, where)) ?? null
      ),
      update: async ({ where, data }) => Object.assign(getState().members.find((member) => member.id === where.id), data),
      create: async ({ data }) => {
        const member = { id: `performer-${getState().members.length + 1}`, ...data };
        getState().members.push(member);
        return member;
      }
    },
    bandEvent: { findFirst: async ({ where }) => where.artistId === "band-a" && where.id === "event-a" ? { id: "event-a" } : null },
    eventParticipant: { upsert: async ({ update }) => Object.assign(getState().participant, update) },
    auditEvent: { create: async ({ data }) => { if (failAudit) throw new Error("audit failed"); getState().audits.push(data); } }
  });
  const client = makeClient(() => state);
  client.$transaction = async (work) => { const draft = structuredClone(state); const result = await work(makeClient(() => draft)); state = draft; return result; };
  const audit = { log: async (entry, tx) => { assert.ok(tx, "audit must commit with the mutation"); return tx.auditEvent.create({ data: entry }); } };
  return { client, manager: new ManagerService({ client }, audit, { get: () => false }), operations: new OperationsService({ client }, audit, {}), state: () => ({ ...state, member: state.members[0] }), failAudit: () => { failAudit = true; } };
}

test("member routes use the requested band and grant viewers read-only roster access", async () => {
  const { manager, client, state } = fixture();
  const prisma = { client };
  const controller = new ManagerController(manager, new MembershipService(prisma), new RolePolicyService(prisma));
  const req = { storyboardSession: { currentArtistId: "band-b" } };
  const viewer = { id: "viewer", email: "viewer@example.com" };
  const player = { id: "player", email: "player@example.com" };
  const band = "band-a";

  assert.deepEqual((await controller.members(viewer, req, band)).map((member) => member.id), ["performer-a"]);
  await assert.rejects(() => controller.members(viewer, req, "band-b"), { status: 403 });
  await assert.rejects(() => controller.createMember({ name: "Test Performer" }, viewer, req, band), { status: 403 });
  await assert.rejects(() => controller.patchMember("performer-a", { active: false }, viewer, req, band), { status: 403 });
  const otherMember = structuredClone(state().members.find((member) => member.id === "performer-b"));
  await assert.rejects(() => controller.patchMember("performer-b", { active: false }, player, req, band), { status: 404 });
  assert.deepEqual(state().members.find((member) => member.id === otherMember.id), otherMember);
  assert.equal(state().audits.length, 0);

  const created = await controller.createMember({ name: "Test Performer", instruments: ["Drums"] }, player, req, band);
  assert.equal(created.artistId, band);
  assert.equal(created.active, true);
  const inactive = await controller.patchMember(created.id, { active: false }, player, req, band);
  assert.equal(inactive.active, false);
  assert.deepEqual(inactive.instruments, ["Drums"]);
  assert.deepEqual((await controller.members(viewer, req, band)).map((member) => member.id), ["performer-a", created.id]);
  assert.deepEqual(state().audits.map(({ artistId, action }) => [artistId, action]), [
    [band, "manager.member_created"],
    [band, "manager.member_updated"]
  ]);
});

test("performer accounts require owner approval and current same-band member access", async () => {
  const f = fixture();
  await assert.rejects(() => validateMemberAccountLink(f.client, "band-a", "player", "player"), (error) => error.getStatus() === 403);
  await assert.rejects(() => validateMemberAccountLink(f.client, "band-a", "viewer", null), (error) => error.getStatus() === 403);
  await assert.rejects(() => validateMemberAccountLink(f.client, "band-b", "owner", "player"), (error) => error.getStatus() === 403);
  await assert.rejects(() => validateMemberAccountLink(f.client, "band-a", "owner", "outsider"), (error) => error.getStatus() === 404);
  await assert.rejects(() => validateMemberAccountLink(f.client, "band-a", "owner", "viewer"), (error) => error.getStatus() === 400);
  await validateMemberAccountLink(f.client, "band-a", "owner", "player");
  await validateMemberAccountLink(f.client, "band-a", "player", undefined);
});

test("account links are tenant scoped, unique and audited atomically; normal member edits remain allowed", async () => {
  const f = fixture();
  await f.manager.patchMember("band-a", "performer-a", { linkedOperatorId: "player" }, "owner@test", "owner");
  assert.equal(f.state().member.linkedOperatorId, "player");
  assert.equal(f.state().audits[0].actorOperatorId, "owner");
  assert.equal(f.state().audits[0].metadata.previousLinkedOperatorId, null);
  await assert.rejects(() => validateMemberAccountLink(f.client, "band-a", "owner", "player", "other-performer"), (error) => error.getStatus() === 409);
  await assert.rejects(() => f.manager.patchMember("band-b", "performer-a", { linkedOperatorId: "player" }, "owner@test", "owner"), (error) => error.getStatus() === 404);
  await assert.rejects(() => f.manager.patchMember("band-a", "performer-a", { linkedOperatorId: null }, "player@test", "player"), (error) => error.getStatus() === 403);
  await f.manager.patchMember("band-a", "performer-a", { roles: ["guitar"] }, "player@test", "player");
  f.failAudit();
  await assert.rejects(() => f.manager.patchMember("band-a", "performer-a", { linkedOperatorId: null }, "owner@test", "owner"), /audit failed/);
  assert.equal(f.state().member.linkedOperatorId, "player");
});

test("create and intake cannot bypass owner approval for account links", async () => {
  const f = fixture();
  await assert.rejects(() => f.manager.createMember("band-a", { name: "Player", linkedOperatorId: "player" }, "player@test", "player"), (error) => error.getStatus() === 403);
  await assert.rejects(() => f.manager.completeIntake("band-a", { profile: {}, members: [{ name: "Player", linkedOperatorId: "player" }] }, "player@test", "player"), (error) => error.getStatus() === 403);
  assert.equal(f.state().audits.length, 0);
});

test("availability preserves assignment and notes and attributes self versus coordinator records", async () => {
  const f = fixture();
  await f.manager.patchMember("band-a", "performer-a", { linkedOperatorId: "player" }, "owner@test", "owner");
  await f.operations.participant("band-a", "event-a", { bandMemberId: "performer-a", response: "available" }, "player@test", "player", true);
  assert.equal(f.state().participant.assignment, "Lead vocal");
  assert.equal(f.state().participant.notes, "Bring guitar");
  assert.equal(f.state().audits.at(-1).metadata.recordedForSelf, true);
  await f.operations.participant("band-a", "event-a", { bandMemberId: "performer-a", response: "tentative", notes: null }, "owner@test", "owner");
  assert.equal(f.state().participant.notes, null);
  assert.equal(f.state().audits.at(-1).metadata.recordedForSelf, false);
  assert.equal(f.state().audits.at(-1).actorOperatorId, "owner");
  await assert.rejects(() => f.operations.participant("band-b", "event-a", { bandMemberId: "performer-a", response: "available" }, "player@test", "player"), (error) => error.getStatus() === 404);
  await assert.rejects(() => f.operations.participant("band-a", "event-a", { bandMemberId: "performer-a", response: "available" }, "owner@test", "owner", true), (error) => error.getStatus() === 404);
  f.failAudit();
  await assert.rejects(() => f.operations.participant("band-a", "event-a", { bandMemberId: "performer-a", response: "unavailable" }, "player@test", "player"), /audit failed/);
  assert.equal(f.state().participant.response, "tentative");
});

test("intake rejects one account linked to two performers before writing any performer or profile", async () => {
  const f = fixture();
  const writes = [];
  f.manager.putProfile = async () => { writes.push("profile"); };
  f.manager.createMember = async (_artistId, input) => { writes.push(input.name); };
  const members = [
    { name: "Player one", linkedOperatorId: "player" },
    { name: "Player two", linkedOperatorId: "player" }
  ];
  await assert.rejects(
    () => f.manager.completeIntake("band-a", { profile: { communicationCadence: "daily" }, members }, "owner@example.test", "owner"),
    (error) => error.getStatus() === 409
  );
  assert.deepEqual(writes, []);
});

function intakeFixture() {
  const { manager, state } = fixture();
  const saves = [];
  manager.putProfile = async (_band, profile) => { saves.push(profile.homeCity); };
  manager.ensurePlan = async () => {};
  manager.generateBrief = async (_band, _cadence, _label, actor) => ({ actor });
  const complete = (actor, member, homeCity = "Chicago") => manager.completeIntake(
    "band-a", { profile: { homeCity }, members: [member] }, `${actor}@test`, actor
  );
  return { complete, saves, state };
}

for (const order of [["owner", "player"], ["player", "owner"]]) {
  test(`overlapping account-link intake checks each caller when ${order[0]} submits first`, async () => {
    const { complete, state } = intakeFixture();
    const member = { name: "Drummer", linkedOperatorId: "player" };
    const results = await Promise.allSettled(order.map((actor) => complete(actor, member)));
    assert.deepEqual(results[order.indexOf("owner")], { status: "fulfilled", value: { actor: "owner" } });
    const denied = results[order.indexOf("player")];
    assert.equal(denied.status, "rejected");
    assert.equal(denied.reason.getStatus(), 403);
    assert.deepEqual(state().audits.map((entry) => entry.actorOperatorId), ["owner"]);
  });
}

test("overlapping intake A, B, A saves each lineup once in order", async () => {
  const { complete, saves, state } = intakeFixture();
  await Promise.all([
    complete("owner", { name: "Alex" }),
    complete("player", { name: "Morgan" }, "Madison"),
    complete("player", { name: "Alex" })
  ]);
  assert.deepEqual(saves, ["Chicago", "Madison"]);
  assert.deepEqual(state().members.slice(2).map((member) => member.name), ["Alex", "Morgan"]);
});

test("guided setup keeps the existing performer ID used by show availability", async () => {
  const { complete, state } = intakeFixture();
  const existing = state().member;
  await complete("owner", { name: existing.name, roles: [], instruments: [], active: true });
  assert.deepEqual(state().members.filter((member) => member.artistId === "band-a"), [existing]);
  assert.equal(state().audits.length, 0);
});
