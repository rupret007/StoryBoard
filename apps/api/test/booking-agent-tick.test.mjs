import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

process.env.NODE_ENV = "test";

const require = createRequire(import.meta.url);
const load = (path) => require(`../dist/${path}.js`);
const { BookingAgentService } = load("booking-agent/booking-agent.service");
const { BookingAgentController } = load("booking-agent/booking-agent.controller");
const { AgentSendGate } = load("booking-agent/agent-send-gate");
const { SimulatedMailbox } = load("booking-agent/simulated-mailbox");
const { composeFirstPitch, selectFirstPitchTargets } = load("booking-agent/first-pitch");
const { validateEnv } = load("config/env.validation");
const { MembershipService } = load("auth/membership.service");
const { RolePolicyService } = load("auth/role-policy.service");
const { AuditService } = load("audit/audit.service");
const { defaultBookingAgentSettings: defaults } = require("@storyboard/shared");

const artistId = "example-band";
const actor = { id: "example-owner", email: "owner@example.com", name: null };
const now = new Date("2031-06-02T15:00:00Z");
const dayAfterUtcMidnight = new Date("2031-06-03T00:30:00Z");
const profile = {
  homeCity: "Example City", homeRegion: "Example Region", homeCountry: "Example Country",
  genres: ["Example Rock"], targetCapacityMin: 75, targetCapacityMax: 200,
  bookingPitch: "Test Band plays Example Rock.", pressKitUrl: "https://example.com/press"
};
const prospect = (id, overrides = {}) => ({
  id, artistId, status: "qualified", venueId: null, name: `Example Hall ${id}`,
  city: profile.homeCity, region: profile.homeRegion, country: profile.homeCountry, capacity: 100,
  contact: { id: `contact-${id}`, artistId, email: ` ${id.toUpperCase()}@example.com `, fullName: "Example Booker" },
  ...overrides
});

function fixture(patch = {}, prospects = [prospect("first"), prospect("second")]) {
  const settings = { ...defaults, enabled: true, killSwitchEngaged: false, ...patch };
  const mailbox = new SimulatedMailbox();
  const audit = [], rows = [], approvals = [], campaigns = [], deliveries = [], recipients = [], optOuts = [];
  const forArtist = (id) => assert.equal(id, artistId);
  const db = {
    $queryRaw: async (sql, id) => { forArtist(id); assert.match(sql.join(""), /FOR NO KEY UPDATE/); },
    bookingAgentSettings: { findUnique: async ({ where }) => { forArtist(where.artistId); return settings; } },
    auditEvent: { create: async ({ data }) => audit.push(data) },
    artist: { findUniqueOrThrow: async ({ where }) => { forArtist(where.id); return { name: "Test Band", bookingProfile: profile }; } },
    bookingOptOut: { findMany: async ({ where }) => { forArtist(where.artistId); return optOuts; } },
    documentTemplate: { findFirst: async ({ where, orderBy }) => {
      assert.deepEqual(where, { artistId, kind: "pitch_first" });
      assert.deepEqual(orderBy, { version: "desc" });
      return { bodyTemplate: "Subject: Hello {{prospectName}}\nHi {{contactName}}, {{bookingPitch}}" };
    } },
    bookingProspect: {
      findMany: async ({ where }) => {
        assert.equal(where.contact.artistId, artistId);
        return prospects.filter((p) => p.artistId === where.artistId && p.status === where.status && p.contact?.artistId === where.contact.artistId);
      },
      findFirst: async ({ where }) => prospects.find((p) => p.id === where.id && p.artistId === where.artistId && p.contact.artistId === where.contact.artistId)
    },
    bookingCampaignRecipient: { findMany: async ({ where }) => {
      forArtist(where.campaign.artistId);
      forArtist(where.prospect.artistId);
      return recipients;
    } },
    bookingAgentAction: {
      findMany: async ({ where, skip = 0, take }) => {
        if (take) return rows.filter((row) => row.artistId === where.artistId).slice(skip, skip + take);
        forArtist(where.artistId);
        if (where.kind) return rows.filter((row) => row.kind === where.kind && row.status !== where.status.not);
        return rows.filter((row) => row.id !== where.id?.not && row.updatedAt >= where.updatedAt.gte &&
          row.updatedAt < where.updatedAt.lt && (row.status === "sent" || (row.status === "planned" && row.decision === "send")));
      },
      createManyAndReturn: async ({ data, skipDuplicates }) => {
        assert.equal(skipDuplicates, true);
        return data.flatMap((row) => {
          forArtist(row.artistId);
          if (rows.some(({ idempotencyKey }) => idempotencyKey === row.idempotencyKey)) return [];
          const saved = { id: `action-${rows.length}`, ...row };
          rows.push(saved);
          return [saved];
        });
      },
      update: async ({ where, data }) => Object.assign(rows.find((r) =>
        r.artistId === where.artistId && r.id === where.id && r.status === where.status), data)
    },
    bookingCampaign: {
      create: async ({ data }) => {
        forArtist(data.artistId);
        const campaign = { ...data, id: `campaign-${campaigns.length}`, defaultFollowUpDays: 7,
          recipients: [{ ...data.recipients.create, id: `recipient-${campaigns.length}` }] };
        campaigns.push(campaign);
        return campaign;
      },
      update: async ({ where, data }) => Object.assign(campaigns.find((c) => c.artistId === where.artistId && c.id === where.id), data)
    },
    bookingCampaignDelivery: { create: async ({ data }) => { forArtist(data.artistId); deliveries.push(data); } },
    artistMembership: { findUnique: async ({ where: { operatorId_artistId: key } }) => {
      if (key.artistId !== artistId) return null;
      return { role: key.operatorId.replace("example-", "") };
    } }
  };
  let active = Promise.resolve();
  const prisma = { client: { ...db, $transaction: (run) => {
    const result = active.then(() => run(db));
    active = result.catch(() => {});
    return result;
  } } };
  const env = validateEnv({ DATABASE_URL: "example", REDIS_URL: "example", SESSION_SECRET: "example-fixture",
    BOOKING_AGENT_REAL_SEND_ENABLED: "false" });
  assert.equal(env.BOOKING_AGENT_REAL_SEND_ENABLED, false);
  const gate = new AgentSendGate({ get: (key) => env[key] });
  const agent = new BookingAgentService(prisma, new AuditService(prisma), {
    // Simulate a connected venue inbox to exercise the real-provider fence without a provider.
    gmail: (registry, input, mock) => {
      assert.equal(registry.gmail, mailbox);
      return gate.gmail({ gmail: mailbox.providerProbe }, input, mock);
    }
  }, {
    createMany: async (id, specs, { tx }) => {
      forArtist(id);
      assert.equal(tx, db);
      return specs.map((spec) => {
        const approval = { id: `approval-${approvals.length}`, ...spec };
        approvals.push(approval);
        return approval;
      });
    }
  }, mailbox);
  const controller = new BookingAgentController(agent, new MembershipService(prisma), new RolePolicyService(prisma));
  return { agent, controller, db, mailbox, audit, rows, approvals, campaigns, deliveries, recipients, optOuts };
}

test("kill switch and disabled ticks only audit the skip", async () => {
  for (const [patch, reason] of [[{ killSwitchEngaged: true, enabled: false }, "kill_switch"], [{ enabled: false }, "disabled"]]) {
    const f = fixture(patch);
    f.db.bookingProspect.findMany = () => assert.fail("skipped tick queried prospects");
    assert.deepEqual(await f.agent.tick(artistId, { now }, actor), { skipped: reason });
    assert.deepEqual(f.rows, []);
    assert.deepEqual(f.mailbox.messagesFor("first@example.com"), []);
    assert.equal(f.audit[0].aggregateType, "booking_agent");
    assert.equal(f.audit[0].action, "tick_skipped");
    assert.equal(f.audit[0].actorOperatorId, actor.id);
  }
});

test("autonomy matrix prepares mock drafts, individual draft-only approvals, or mock sends", async () => {
  for (const [autonomyLevel, status, kind] of [
    ["draft_only", "drafted", "draft"], ["approve_each", "approval_requested", null], ["auto_within_limits", "sent", "send"]
  ]) {
    const f = fixture({ autonomyLevel, blackoutDates: ["2031-06-02"] });
    const { actions } = await f.agent.tick(artistId, { now });
    assert.deepEqual(actions.map((r) => r.status), [status, status]);
    for (const id of ["first", "second"]) {
      const messages = f.mailbox.messagesFor(`${id}@example.com`);
      assert.deepEqual(messages.map(({ kind, to, subject, body }) => ({ kind, to, subject, body })), kind ? [{
        kind, to: `${id}@example.com`, subject: `Hello Example Hall ${id}`, body: "Hi Example Booker, Test Band plays Example Rock."
      }] : []);
    }
    assert.equal(f.mailbox.realProviderCalls, 0);
    assert.equal(f.approvals.length, kind ? 0 : 2);
    assert.ok(f.approvals.every((a) => a.actionType === "outbound_email_batch" && a.payload.drafts.length === 1));
    assert.ok(f.campaigns.every((c) => c.deliveryMode === "draft_only" && c.approvalRequestId));
    assert.equal(f.deliveries.length, f.approvals.length);
    assert.equal(f.audit[0].action, "tick_planned");
    assert.equal(f.audit[0].metadata.claimed, 2);
  }
});

test("remaining cap and dedupe span overlapping ticks and UTC midnight in the same local day", async () => {
  const prospects = [prospect("first"), prospect("foreign", { artistId: "example-other-band" })];
  const f = fixture({ autonomyLevel: "auto_within_limits", dailySendCap: 2, quietHoursEnd: 24 }, prospects);
  const runs = await Promise.all([f.agent.tick(artistId, { now }), f.agent.tick(artistId, { now })]);
  assert.equal(runs.flatMap((run) => run.actions).length, 1);
  prospects.push(prospect("second"), prospect("third"));
  assert.equal((await f.agent.tick(artistId, { now: dayAfterUtcMidnight })).actions.length, 1);
  assert.equal((await f.agent.tick(artistId, { now: dayAfterUtcMidnight })).actions.length, 0);
  assert.deepEqual(f.rows.map((r) => r.targetEmail), ["first@example.com", "second@example.com"]);
  assert.ok(f.rows.every((r) => r.status === "sent" && r.providerMessageId));
  assert.equal(f.mailbox.messagesFor("first@example.com").length, 1);
  assert.equal(f.mailbox.messagesFor("foreign@example.com").length, 0);
  assert.equal(f.audit.length, 4);
});

test("a lost send receipt leaves a reserved claim and a repeat tick does not resend", async () => {
  const f = fixture({ autonomyLevel: "auto_within_limits" }, [prospect("first")]);
  f.db.bookingAgentAction.update = async () => { throw new Error("Example receipt failure"); };
  await assert.rejects(f.agent.tick(artistId, { now }), /Example receipt failure/);
  assert.equal(f.rows[0].status, "planned");
  assert.deepEqual((await f.agent.tick(artistId, { now })).actions, []);
  assert.equal(f.mailbox.messagesFor("first@example.com").length, 1);
});

test("campaign email snapshots and venue, opt-outs, and fit filter targets before the cap", async () => {
  const duplicate = prospect("old-email");
  const prospects = [duplicate, prospect("same-venue", { venueId: "pitched-venue" }), prospect("suppressed"),
    prospect("too-big", { capacity: 201 }), prospect("out-of-region", { region: "Other Region" }),
    prospect("wrong-genre", { sourceMetadata: { genres: ["Example Jazz"] } }),
    prospect("first", { venueId: "new-venue" }), prospect("same-email", { contact: prospect("first").contact }),
    prospect("second", { venueId: "new-venue" })];
  const f = fixture({ dailySendCap: 1 }, prospects);
  f.optOuts.push({ kind: "email", value: "suppressed@example.com" });
  f.recipients.push({ id: "legacy", prospectId: "old-prospect", prospect: { venueId: "pitched-venue" },
    contact: { email: "updated@example.com" }, deliveries: [{ approval: { payload: {
      drafts: [{ message: { to: duplicate.contact.email, subject: "Example subject", body: "Example body" } }],
      campaign: { campaignId: "legacy-campaign", recipients: [{ recipientId: "legacy", followUpDueAt: now.toISOString() }] }
    } } }] });
  assert.deepEqual((await f.agent.tick(artistId, { now })).actions.map((r) => r.prospectId), ["first"]);
  const selected = selectFirstPitchTargets(prospects.slice(3), profile, [], [], 5);
  assert.deepEqual(selected.map(({ prospect }) => prospect.id), ["first"]);
  const draft = composeFirstPitch("Test Band", profile, prospect("first"));
  assert.equal(draft.subject, "Booking inquiry — Test Band");
  assert.match(draft.body, /Example Booker/);
  assert.match(draft.body, /https:\/\/example\.com\/press/);
});

test("quiet hours and escalation never auto-send", async () => {
  const f = fixture({ autonomyLevel: "auto_within_limits" });
  const { actions } = await f.agent.tick(artistId, { now: dayAfterUtcMidnight });
  assert.ok(actions.every((r) => r.status === "approval_requested" && r.reasons.includes("quiet_hours")));
  const g = fixture();
  g.db.documentTemplate.findFirst = async () => ({ bodyTemplate: "Subject: Our contract\nExample contract terms." });
  assert.ok((await g.agent.tick(artistId, { now })).actions.every((r) => r.status === "blocked"));
  for (const fixture of [f, g]) assert.deepEqual(fixture.mailbox.messagesFor("first@example.com"), []);
});

test("tick is owner-only and dry run is audited while viewer action history is scoped and paged", async () => {
  const f = fixture();
  const req = {};
  for (const role of ["member", "viewer"]) {
    await assert.rejects(f.controller.tick({ ...actor, id: `example-${role}` }, req, artistId, {}), { status: 403 });
  }
  await assert.rejects(f.controller.tick(actor, req, artistId, null), { status: 400 });
  assert.equal((await f.controller.tick(actor, req, artistId, { dryRun: true })).actions.length, 2);
  assert.deepEqual(f.rows, []);
  assert.deepEqual(f.mailbox.messagesFor("first@example.com"), []);
  assert.equal(f.audit[0].metadata.dryRun, true);
  await f.controller.tick(actor, req, artistId, {});
  const viewer = { ...actor, id: "example-viewer" };
  const page = await f.controller.actions(viewer, req, artistId, { page: "1", limit: "1" });
  assert.equal(page.hasMore, true);
  assert.equal(page.actions.length, 1);
  await assert.rejects(f.controller.actions(viewer, req, "example-other-band", {}), { status: 403 });
});

test("simulated venue inbox records drafts and sends and consumes scripted replies by thread", async () => {
  const mailbox = new SimulatedMailbox();
  const message = { to: " Booking@EXAMPLE.com ", subject: "Example pitch", body: "Test Band would like to play Example Hall." };
  const draft = await mailbox.draftMessage(message);
  const sent = await mailbox.sendMessage(message);
  const other = await mailbox.sendMessage({ ...message, to: "other@example.com" });
  assert.deepEqual(mailbox.messagesFor("booking@example.com").map((m) => m.id), [draft.draftId, sent.messageId]);
  const kinds = ["yes", "no", "counter", "needs_info", "offered_date", "opt_out"];
  kinds.forEach((kind) => mailbox.scriptReply(message.to, { kind, ...(kind === "yes" ? { body: "Example yes" } : {}) }));
  assert.deepEqual(await mailbox.getTrackedThread(other.threadId), []);
  for (const kind of kinds) {
    const [reply] = await mailbox.getTrackedThread(sent.threadId);
    assert.equal(reply.fromEmail, "booking@example.com");
    assert.equal(reply.isFromUser, false);
    assert.ok(reply.bodyText);
    if (kind === "yes") assert.equal(reply.bodyText, "Example yes");
  }
  assert.deepEqual(await mailbox.getTrackedThread(sent.threadId), []);
  assert.equal(mailbox.realProviderCalls, 0);
});
