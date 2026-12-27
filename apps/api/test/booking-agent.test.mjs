import "reflect-metadata";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
const { BookingAgentReplyClassification } = require("../dist/generated/prisma/enums.js");
const { bookingAgentReasonLabels, defaultBookingAgentSettings: defaults } = require("@storyboard/shared");
const actor = { id: "example-operator", email: "operator@example.com", name: null };
const req = { storyboardSession: { currentArtistId: "example-owner-band" } };

function fixture() {
  const settings = new Map();
  const optOuts = [{ id: "foreign-opt-out", artistId: "example-member-band", source: "manual", value: "other@example.com" },
    { id: "reply-opt-out", artistId: req.storyboardSession.currentArtistId, source: "reply", value: "reply@example.com" }];
  const audit = [];
  const matching = (row, where) => Object.entries(where).every(([key, val]) => row[key] === val);
  const tx = {
    $queryRaw: async (sql, artistId, operatorId) => {
      assert.match(artistId, /^example-(owner|member|viewer)-band$/);
      if (sql.join("").includes("ArtistMembership")) {
        assert.equal(operatorId, actor.id);
        assert.match(sql.join(""), /FOR SHARE/);
        return [{ role: artistId.split("-")[1] }];
      }
    },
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
    bookingCampaignRecipient: { findMany: async () => [] },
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

test("send gate requires a fresh ready health check, complete compliance and a send decision", () => {
  const registry = { gmail: { id: "gmail", mode: "real" } };
  const input = {
    kind: "first_pitch", pitchHistory: [], optOuts: [], sentToday: 0,
    now: new Date("2030-07-01T15:00:00Z"), text: "Test Band would love to play Example Hall.",
    target: { email: "booking@example.com", venueId: "example-hall" },
    settings: { ...defaults, enabled: true, killSwitchEngaged: false }
  };
  const sending = { artistId: "test-band", complianceComplete: true };
  const agentGate = (value, ready) => new AgentSendGate({ get: () => validateEnv({
    DATABASE_URL: "example", REDIS_URL: "example", SESSION_SECRET: "example-fixture",
    BOOKING_AGENT_REAL_SEND_ENABLED: value
  }).BOOKING_AGENT_REAL_SEND_ENABLED }, { isReady: (id) => id === sending.artistId && ready });
  for (const autonomyLevel of ["draft_only", "approve_each", "auto_within_limits"]) {
    const outbound = { ...input, settings: { ...input.settings, autonomyLevel } };
    for (const flag of [undefined, "false", "TRUE"]) assert.equal(agentGate(flag, true).gmail(registry, outbound, undefined, sending).mode, "mock");
    assert.equal(agentGate("true", true).gmail(registry, outbound, undefined, sending).mode,
      autonomyLevel === "auto_within_limits" ? "real" : "mock");
  }
  const outbound = { ...input, settings: { ...input.settings, autonomyLevel: "auto_within_limits" } };
  // The real registry above tests the generic gate. The agent only receives a simulated inbox.
  const { BookingAgentModule } = require("../dist/booking-agent/booking-agent.module.js");
  const { BOOKING_AGENT_MOCK_GMAIL } = require("../dist/booking-agent/booking-agent.service.js");
  const { useValue: gmail } = Reflect.getMetadata("providers", BookingAgentModule)
    .find((provider) => provider.provide === BOOKING_AGENT_MOCK_GMAIL);
  assert.equal(gmail.mode, "mock");
  assert.equal(agentGate("true", true).gmail({ gmail }, outbound, gmail, sending).mode, "mock");
  assert.equal(agentGate("true", false).gmail(registry, outbound, undefined, sending).mode, "mock");
  assert.equal(agentGate("true", true).gmail(registry, outbound, undefined, { ...sending, complianceComplete: false }).mode, "mock");
  assert.equal(agentGate("true", true).gmail(registry, outbound).mode, "mock");
  assert.equal(agentGate("true", true).gmail(registry, { ...outbound, sentToday: 10 }, undefined, sending).mode, "mock");
});

test("status and audit resolve viewer scope and exclude another band and unrelated audit events", async () => {
  const now = new Date("2030-06-02T03:00:00Z");
  const artistId = "example-viewer-band", other = "example-owner-band";
  const actions = [
    { artistId, kind: "first_pitch", status: "sent", createdAt: now, updatedAt: now },
    { artistId, kind: "first_pitch", status: "blocked", createdAt: new Date("2030-06-02T06:00:00Z"), updatedAt: new Date("2030-06-02T06:00:00Z") },
    { artistId: other, kind: "first_pitch", status: "sent", createdAt: now, updatedAt: now }
  ];
  const events = [
    { id: "run", artistId, aggregateType: "booking_agent", action: "run_completed", createdAt: now, metadata: {} },
    { id: "opt-out", artistId, aggregateType: "booking_agent", action: "opt_out_added", createdAt: now, metadata: { value: "booking@example.com" } },
    { id: "unrelated", artistId, aggregateType: "booking", action: "changed" },
    { id: "foreign", artistId: other, aggregateType: "booking_agent", action: "run_completed" }
  ];
  const db = { client: {
    artistMembership: { findUnique: async ({ where }) => where.operatorId_artistId.artistId === artistId ? { role: "viewer" } : null },
    bookingAgentSettings: { findUnique: async ({ where }) => {
      assert.equal(where.artistId, artistId);
      return { ...defaults, maxFollowUps: 0 };
    } },
    bookingAgentAction: { findMany: async ({ where }) => actions.filter((row) => row.artistId === where.artistId) },
    task: { count: async ({ where }) => {
      assert.deepEqual(where, { artistId, status: { not: "done" }, sourceKey: { startsWith: "booking_agent_reply:" } });
      return 1;
    } },
    auditEvent: { findMany: async ({ where, skip, take }) => events.filter((row) => row.artistId === where.artistId &&
      row.aggregateType === where.aggregateType && (!where.action || row.action === where.action)).slice(skip, skip + take) }
  } };
  const agent = new BookingAgentService(db);
  const controller = new BookingAgentController({ status: (id) => agent.status(id, now), auditEvents: agent.auditEvents.bind(agent) },
    new MembershipService(db), new RolePolicyService(db), undefined, { get: (key) => key === "BOOKING_AGENT_SCHEDULER_ENABLED" });
  const status = await controller.status(actor, req, artistId);
  assert.deepEqual(status.today, { pitched: 1, drafted: 0, approval_requested: 0, sent: 1, blocked: 0 });
  assert.deepEqual([status.openEscalations, status.dueFollowUps, status.realSendingEnabled, status.schedulerEnabled], [1, 0, false, true]);
  assert.equal((await controller.audit(actor, req, artistId, { limit: "1" })).hasMore, true);
  const page = await controller.audit(actor, req, artistId, { limit: "1", page: "2" });
  assert.equal(page.hasMore, false);
  assert.deepEqual(page.events.map(({ id, metadata }) => [id, metadata.value]), [["opt-out", "•••@example.com"]]);
  assert.deepEqual((await controller.audit(actor, req, artistId, { runs: "true" })).events.map(({ id }) => id), ["run"]);
  await assert.rejects(controller.status(actor, req, other), { status: 403 });
  await assert.rejects(controller.audit(actor, req, other, {}), { status: 403 });
});

test("shared labels cover booking policy and service reason codes", () => {
  const sources = [
    "../../../packages/shared/src/booking-agent-policy.ts", "../../../packages/shared/src/booking-agent-dates.ts",
    "../src/booking-agent/booking-agent.service.ts", "../src/booking-agent/negotiation.ts"
  ].map((path) => readFileSync(new URL(path, import.meta.url), "utf8")).join("\n");
  const expressions = /(?:\b(?:return|reason:|skipped:|escalationReason =|reasons\.push\()\s*("[a-z_]+")|(?:\breasons:\s*|\bblock\()\[([^\]\n]*)\]|\b(?:stop|skip|escalate)\(([^)\n]*)\))/g;
  const reasons = [...sources.matchAll(expressions)]
    .flatMap(([, literal, array, argument]) => [...(literal ?? array ?? argument).matchAll(/"([a-z_]+)"/g)].map(([, code]) => code));
  const codes = new Set([...reasons, ...Object.values(BookingAgentReplyClassification)]);
  assert.ok(codes.size >= 40);
  for (const code of codes) assert.match(bookingAgentReasonLabels[code] ?? "", /\.$/, code);
});
