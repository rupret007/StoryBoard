import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { BookingAgentController } = require("../dist/booking-agent/booking-agent.controller.js");
const { BookingAgentService } = require("../dist/booking-agent/booking-agent.service.js");
const { AgentSendGate } = require("../dist/booking-agent/agent-send-gate.js");
const { AuditService } = require("../dist/audit/audit.service.js");
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { validateEnv } = require("../dist/config/env.validation.js");
const { defaultBookingAgentSettings: defaults } = require("@storyboard/shared");
const actor = { id: "example-operator", email: "operator@example.com", name: null };
const req = { storyboardSession: { currentArtistId: "example-owner-band" } };

function fixture() {
  const settings = new Map();
  const optOuts = [{ id: "foreign-opt-out", artistId: "example-member-band", source: "manual", value: "other@example.com" },
    { id: "reply-opt-out", artistId: req.storyboardSession.currentArtistId, source: "reply", value: "reply@example.com" }];
  const audit = [];
  const matching = (row, where) => Object.entries(where).every(([key, val]) => row[key] === val);
  const tx = {
    $queryRaw: async (_sql, artistId) => assert.match(artistId, /^example-(owner|member|viewer)-band$/),
    auditEvent: { create: async ({ data }) => audit.push(data) },
    bookingAgentSettings: {
      findUnique: async ({ where: { artistId } }) => settings.get(artistId),
      findUniqueOrThrow: async ({ where: { artistId } }) => settings.get(artistId),
      createMany: async ({ data: { artistId }, skipDuplicates }) => {
        assert.equal(skipDuplicates, true);
        if (!settings.has(artistId)) settings.set(artistId, { id: artistId, ...defaults });
      },
      update: async ({ where: { artistId }, data }) => Object.assign(settings.get(artistId), data)
    },
    bookingOptOut: {
      findMany: async ({ where }) => optOuts.filter((row) => matching(row, where)),
      findFirst: async ({ where }) => optOuts.find((row) => matching(row, where)),
      createManyAndReturn: async ({ data }) => {
        const { artistId, kind, value } = data;
        if (optOuts.some((row) => matching(row, { artistId, kind, value }))) return [];
        const row = { id: "new-opt-out", ...data };
        optOuts.push(row);
        return [row];
      },
      deleteMany: async ({ where }) => {
        const index = optOuts.findIndex((row) => matching(row, where));
        return { count: index < 0 ? 0 : optOuts.splice(index, 1).length };
      }
    }
  };
  const prisma = { client: {
    bookingAgentSettings: tx.bookingAgentSettings,
    bookingOptOut: tx.bookingOptOut,
    artistMembership: { findUnique: async ({ where: { operatorId_artistId: key } }) => {
      assert.equal(key.operatorId, actor.id);
      return /^example-(owner|member|viewer)-band$/.test(key.artistId) ? { role: key.artistId.split("-")[1] } : null;
    } },
    $transaction: async (run) => run(tx)
  } };
  return { settings, audit, controller: new BookingAgentController(
    new BookingAgentService(prisma, new AuditService(prisma)), new MembershipService(prisma), new RolePolicyService(prisma), { sync: async () => {} }
  ) };
}

test("settings use the resolved artist, return lazy defaults, and audit every change", async () => {
  const { controller, settings, audit } = fixture();
  assert.deepEqual(await controller.settings(actor, req, "example-viewer-band"), defaults);
  assert.equal(settings.size, 0);
  await assert.rejects(controller.settings(actor, req, "foreign-band"), { status: 403 });
  await assert.rejects(controller.put(actor, req, "example-member-band", { enabled: true }), { status: 403 });
  await assert.rejects(controller.put(actor, req, "example-viewer-band", { enabled: true }), { status: 403 });
  const result = await controller.put(actor, req, undefined, { autonomyLevel: "auto_within_limits", enabled: true });
  assert.deepEqual(result, { ...defaults, autonomyLevel: "auto_within_limits", enabled: true });
  assert.deepEqual(audit.map(({ aggregateType, action, actorOperatorId, artistId, metadata }) =>
    ({ aggregateType, action, actorOperatorId, artistId, metadata })), [{
    aggregateType: "booking_agent", action: "settings_changed", actorOperatorId: actor.id,
    artistId: req.storyboardSession.currentArtistId, metadata: { before: defaults, after: result }
  }]);
  assert.deepEqual(await controller.settings(actor, req, "example-viewer-band"), defaults);
});

test("settings reject invalid ranges, dates, spacing, and attempts to change the switch", async () => {
  const { controller, audit } = fixture();
  for (const input of [{ dailySendCap: 51 }, { dailySendCap: -1 }, { dailySendCap: "10" },
    { minFeeMinor: -1 }, { maxDistanceKm: -1 }, { timeZone: "Invalid/Zone" }, { maxFollowUps: 3 },
    { followUpDays: [0, 14] }, { blackoutDates: ["2030-02-30"] }, { quietHoursStart: 17 },
    { autonomyLevel: "auto" }, { killSwitchEngaged: false }, { artistId: "foreign-band" }]) {
    await assert.rejects(controller.put(actor, req, undefined, input), { status: 400 });
  }
  assert.equal(audit.length, 0);
  assert.deepEqual(await controller.settings(actor, req), defaults);
});

test("a member can stop work, a viewer cannot, and only an owner can release the switch", async () => {
  const { controller, audit, settings } = fixture();
  const member = "example-member-band";
  settings.set(member, { id: member, ...defaults, killSwitchEngaged: false });
  await assert.rejects(controller.killSwitch(actor, req, "example-viewer-band", { engaged: true }), { status: 403 });
  await assert.rejects(controller.killSwitch(actor, req, member, { engaged: false }), { status: 403 });
  await assert.rejects(controller.killSwitch(actor, req, member, { engaged: "true" }), { status: 400 });
  assert.deepEqual(await controller.killSwitch(actor, req, member, { engaged: true }), { engaged: true });
  assert.deepEqual(await controller.killSwitch(actor, req, undefined, { engaged: false }), { engaged: false });
  assert.deepEqual(audit.map(({ action, actorOperatorId, artistId, metadata }) => [action, actorOperatorId, artistId, metadata]),
    [["kill_switch_changed", actor.id, member, { before: false, after: true }],
      ["kill_switch_changed", actor.id, req.storyboardSession.currentArtistId, { before: true, after: false }]]);
});

test("suppression is normalized and scoped, with protected reply opt-outs and audited manual writes", async () => {
  const { controller, audit } = fixture();
  const optOut = { kind: "email", value: " Booking@EXAMPLE.com " };
  await assert.rejects(controller.addOptOut(actor, req, "example-viewer-band", optOut), { status: 403 });
  await assert.rejects(controller.addOptOut(actor, req, undefined, { ...optOut, source: "reply" }), { status: 400 });
  await assert.rejects(controller.addOptOut(actor, req, undefined, { kind: "domain", value: "https://example.com" }), { status: 400 });
  const entry = await controller.addOptOut(actor, req, undefined, optOut);
  assert.equal(entry.value, "booking@example.com");
  await assert.rejects(controller.addOptOut(actor, req, undefined, optOut), { status: 409 });
  assert.equal((await controller.optOuts(actor, req, "example-member-band")).length, 1);
  await assert.rejects(controller.removeOptOut(actor, req, "example-member-band", entry.id), { status: 403 });
  for (const id of ["foreign-opt-out", "reply-opt-out"]) {
    await assert.rejects(controller.removeOptOut(actor, req, undefined, id), { status: 404 });
  }
  await controller.removeOptOut(actor, req, undefined, entry.id);
  assert.deepEqual(audit.map(({ action, actorOperatorId, aggregateType, artistId }) => [action, actorOperatorId, aggregateType, artistId]), [
    ["opt_out_added", actor.id, "booking_agent", req.storyboardSession.currentArtistId],
    ["opt_out_removed", actor.id, "booking_agent", req.storyboardSession.currentArtistId]
  ]);
});

test("send gate selects mock with the flag off regardless of connection or autonomy", () => {
  const registry = { gmail: { id: "gmail", mode: "real" } };
  const input = {
    kind: "first_pitch", pitchHistory: [], optOuts: [], sentToday: 0,
    now: new Date("2030-07-01T15:00:00Z"), text: "Test Band would love to play Example Hall.",
    target: { email: "booking@example.com", venueId: "example-hall" },
    settings: { ...defaults, enabled: true, killSwitchEngaged: false }
  };
  const agentGate = (value) => new AgentSendGate({ get: () => validateEnv({
    DATABASE_URL: "example", REDIS_URL: "example", SESSION_SECRET: "example-fixture",
    BOOKING_AGENT_REAL_SEND_ENABLED: value
  }).BOOKING_AGENT_REAL_SEND_ENABLED });
  for (const autonomyLevel of ["draft_only", "approve_each", "auto_within_limits"]) {
    const outbound = { ...input, settings: { ...input.settings, autonomyLevel } };
    for (const flag of [undefined, "false", "TRUE"]) assert.equal(agentGate(flag).gmail(registry, outbound).mode, "mock");
    assert.equal(agentGate("true").gmail(registry, outbound).mode, autonomyLevel === "auto_within_limits" ? "real" : "mock");
  }
  assert.equal(agentGate("true").gmail(registry, {
    ...input, sentToday: 10, settings: { ...input.settings, autonomyLevel: "auto_within_limits" }
  }).mode, "mock");
});
