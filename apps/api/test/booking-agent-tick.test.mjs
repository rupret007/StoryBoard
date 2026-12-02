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
const { approvalActionIsExecutable } = load("approvals/approval-lifecycle");
const { AuditService } = load("audit/audit.service");
const { classifyBookingAgentReply, answerBookingAgentReply, defaultBookingAgentSettings: defaults } = require("@storyboard/shared");

const artistId = "example-band";
const actor = { id: "example-owner", email: "owner@example.com", name: null };
const now = new Date("2031-06-02T15:00:00Z");
const dayAfterUtcMidnight = new Date("2031-06-03T00:30:00Z");
const profile = {
  homeCity: "Example City", homeRegion: "Example Region", homeCountry: "Example Country",
  genres: ["Example Rock"], targetCapacityMin: 75, targetCapacityMax: 200,
  bookingPitch: "Test Band plays Example Rock.", pressKitUrl: "https://example.com/press",
  liveVideoUrl: "https://example.com/live"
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
  const replies = [], tasks = [];
  const forArtist = (id) => assert.equal(id, artistId);
  const db = {
    $queryRaw: async (sql, id) => { forArtist(id); assert.match(sql.join(""), /FOR NO KEY UPDATE/); },
    bookingAgentSettings: { findUnique: async ({ where }) => { forArtist(where.artistId); return settings; } },
    auditEvent: { create: async ({ data }) => audit.push(data) },
    artist: { findUniqueOrThrow: async ({ where }) => { forArtist(where.id); return { name: "Test Band", bookingProfile: profile }; } },
    bookingOptOut: {
      findMany: async ({ where }) => { forArtist(where.artistId); return optOuts; },
      upsert: async ({ where: { artistId_kind_value: key }, create, update }) => {
        forArtist(key.artistId);
        const existing = optOuts.find((row) => row.artistId === key.artistId && row.kind === key.kind && row.value === key.value);
        if (existing) return Object.assign(existing, update);
        const row = { id: `opt-out-${optOuts.length}`, ...create };
        optOuts.push(row);
        return row;
      }
    },
    bookingAgentReply: {
      createManyAndReturn: async ({ data, skipDuplicates }) => {
        forArtist(data.artistId);
        assert.equal(skipDuplicates, true);
        if (replies.some((row) => row.artistId === data.artistId && row.providerMessageId === data.providerMessageId)) return [];
        const row = { id: `reply-${replies.length}`, ...data };
        replies.push(row);
        return [row];
      },
      update: async ({ where, data }) => Object.assign(replies.find((row) => row.artistId === where.artistId && row.id === where.id), data),
      findMany: async ({ where, skip, take }) => replies.filter((row) => row.artistId === where.artistId).slice(skip, skip + take)
    },
    task: { create: async ({ data }) => { forArtist(data.artistId); tasks.push(data); } },
    documentTemplate: { findFirst: async ({ where, orderBy }) => {
      assert.deepEqual(where, { artistId, kind: "pitch_first" });
      assert.deepEqual(orderBy, { version: "desc" });
      return { bodyTemplate: "Subject: Hello {{prospectName}}\nHi {{contactName}}, {{bookingPitch}}" };
    } },
    bookingProspect: {
      updateMany: async ({ where, data }) => {
        forArtist(where.artistId);
        for (const row of prospects.filter((p) => p.artistId === where.artistId && p.id === where.id && p.status === where.status)) {
          Object.assign(row, data);
        }
      },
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
        const scoped = rows.filter((row) => row.artistId === where.artistId);
        if (where.providerThreadId) return scoped.filter((row) =>
          where.kind.in.includes(row.kind) && where.status.in.includes(row.status) && row.providerThreadId != null);
        if (where.kind) return scoped.filter((row) => row.kind === where.kind && row.status !== where.status.not);
        return scoped.filter((row) => row.id !== where.id?.not && row.updatedAt >= where.updatedAt.gte &&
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
      findUniqueOrThrow: async ({ where }) => rows.find((row) => row.artistId === where.artistId && row.id === where.id),
      create: async ({ data }) => {
        forArtist(data.artistId);
        assert.ok(rows.every((row) => row.artistId !== data.artistId || row.idempotencyKey !== data.idempotencyKey));
        const row = { id: `action-${rows.length}`, ...data };
        rows.push(row);
        return row;
      },
      updateMany: async ({ where, data }) => {
        forArtist(where.artistId);
        for (const row of rows.filter((r) => r.artistId === where.artistId && r.status === where.status &&
          where.OR.some((match) => match.venueKey === r.venueKey || match.targetEmail === r.targetEmail))) Object.assign(row, data);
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
  return { agent, controller, db, mailbox, audit, rows, approvals, campaigns, deliveries, recipients, optOuts, settings, replies, tasks };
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

test("simulated venue inbox records drafts and sends and replays scripted replies by thread", async () => {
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
    const reply = (await mailbox.getTrackedThread(sent.threadId)).at(-1);
    assert.equal(reply.fromEmail, "booking@example.com");
    assert.equal(reply.isFromUser, false);
    assert.ok(reply.bodyText);
    if (kind === "yes") assert.equal(reply.bodyText, "Example yes");
  }
  assert.equal((await mailbox.getTrackedThread(sent.threadId)).length, kinds.length);
  assert.equal(mailbox.realProviderCalls, 0);
});

const replyCases = [
  ["", "We’d love to have you!", "yes"],
  ["", "Yes, let's book.", "yes"],
  ["", "Confirmed.", "yes"],
  ["Confirmed", "", "yes"],
  ["", "Confirmed?", "needs_info"],
  ["", "Confirmed!?", "needs_info"],
  ["", "We're not confirmed.", "unknown"],
  ["", "Confirmed, provided the date is still open.", "unknown"],
  ["", "Confirmed! But we need to check first.", "unknown"],
  ["", "We'd love to have you if you can do $200.", "counter_offer", [], true],
  ["", "Yes, we're confirmed. Please do not contact us.", "opt_out"],
  ["", "We'll pass, and please unsubscribe.", "opt_out"],
  ["Re: Don’t contact us", "", "opt_out"],
  ["", "Thanks,\nPlease remove me.", "opt_out"],
  ["", "Stop emailing me. We can offer June 14, 2031.", "opt_out", ["2031-06-14"]],
  ["", "Please remove me. Our rider is attached.", "opt_out", [], true],
  ["", "Not interested, but another venue might be.", "no"],
  ["", "Thanks for reaching out. We'll pass this time.", "no"],
  ["", "We can offer a shorter set instead.", "counter_offer"],
  ["", "Would June 14, 2031 work for you?", "offered_date", ["2031-06-14"]],
  ["", "Would 2032-02-29 or 2032-03-01 work?", "offered_date", ["2032-02-29", "2032-03-01"]],
  ["", "How about tomorrow?", "offered_date", ["2031-06-03"]],
  ["", "How about next Friday?", "offered_date"],
  ["", "How about June 14?", "offered_date"],
  ["", "Would 2031-02-29 work for you?", "needs_info"],
  ["", "Can you share your EPK? Where are you based?", "needs_info"],
  ["Automatic reply: Example Hall", "Thank you for writing.", "out_of_office"],
  ["", "I am currently out of the office until next week.", "out_of_office"],
  ["Re: Confirmed", "> Yes, let's book!\nWe saw your note.", "unknown"],
  ["", "We'll take a look.\nOn Example Day, Test Band wrote:\nConfirmed. Unsubscribe.", "unknown"],
  ["", "Noted.\nOn June 14, 2031 at 9:00 AM\nExample Booker wrote:\nConfirmed.", "unknown"],
  ["", "FYI\n----- Forwarded message -----\nConfirmed! June 14, 2031.", "unknown"],
  ["", "Could you share a live video?\n-- \nExample Booker\nUnsubscribe", "needs_info"],
  ["", "Can you share an EPK?\nBest,\nExample Booker\nContact for rates", "needs_info"]
];

test("reply classification is deterministic and ignores inherited pitches, signatures, and forwards", () => {
  for (const [subject, body, kind, dates = [], sensitive = false] of replyCases) {
    const result = classifyBookingAgentReply(subject, body, "2031-06-02");
    assert.deepEqual([result.kind, result.extractedDates, result.mentionsMoneyOrContract], [kind, dates, sensitive], body || subject);
    assert.ok(result.confidence >= 0 && result.confidence <= 1);
  }
  assert.deepEqual(classifyBookingAgentReply("", "Can you share an EPK? Where are you based?").questions,
    ["Can you share an EPK?", "Where are you based?"]);
  assert.deepEqual(classifyBookingAgentReply("", "How about tomorrow?").extractedDates, []);
});

test("answers contain only profile facts and require every request to match", () => {
  assert.equal(answerBookingAgentReply("", [
    "Please share your press kit link.", "Could you send a live video?", "Where are you based?",
    "What style do you play?", "What venue capacity do you typically play?"
  ].join("\n"), profile), [
    "Press kit: https://example.com/press", "Live video: https://example.com/live",
    "Home market: Example City, Example Region, Example Country", "Genres: Example Rock", "Target venue capacity: 75–200"
  ].join("\n"));
  for (const request of ["Where are you based and can you play Saturday?", "Can you share an EPK? Please confirm",
    "Can you share an EPK, and how many members are in the band?", "Can you send a rider?",
    "What is your show format?", "Could you share a live video? Please hold this date."]) {
    assert.equal(answerBookingAgentReply("", request, profile), null, request);
  }
  assert.equal(answerBookingAgentReply("", "Can you share an EPK?", profile), "Press kit: https://example.com/press");
  assert.equal(answerBookingAgentReply("Re: Can you play Saturday?", "Can you share an EPK?", profile), null);
  assert.equal(answerBookingAgentReply("", "Can you share an EPK?", { ...profile, pressKitUrl: null }), null);
});

test("ingestion classifies every scripted kind, hands off declines and sensitive replies, and skips the user", async () => {
  const scripts = [
    ["yes", "yes", "escalated"], ["no", "no", "escalated"], ["counter", "counter_offer", "escalated"],
    ["offered_date", "offered_date", "escalated"], ["unknown", "unknown", "escalated"],
    ["out_of_office", "out_of_office", "ignored"], ["opt_out", "opt_out", "opted_out"],
    ["needs_info", "needs_info", "answer_drafted"],
    ["needs_info", "needs_info", "escalated", "Could you share a live video? What is your fee?"],
    ["needs_info", "needs_info", "escalated", "Could you share a live video? Have you toured before?"],
    ["needs_info", "needs_info", "escalated", "Could you share a live video? Please confirm availability"],
    ["yes", null, null]
  ];
  const prospects = scripts.map((_script, index) => prospect(`target-${index}`));
  const f = fixture({ dailySendCap: 20 }, prospects);
  const { actions } = await f.agent.tick(artistId, { now }, actor);
  for (const [index, [kind, , , body]] of scripts.entries()) {
    f.mailbox.scriptReply(actions[index].providerThreadId, { kind, body, isFromUser: index === scripts.length - 1 });
  }
  const runs = await Promise.all([f.agent.ingestReplies(artistId, { now }, actor), f.agent.ingestReplies(artistId, { now }, actor)]);
  assert.equal(runs.reduce((count, run) => count + run.created, 0), scripts.length - 1);
  assert.equal((await f.agent.ingestReplies(artistId, { now })).created, 0);
  for (const [index, [, classification, status]] of scripts.entries()) {
    const address = `target-${index}@example.com`;
    const row = f.replies.find((item) => item.fromEmail === address);
    assert.deepEqual(row && [row.classification, row.status, row.actionId], classification ? [classification, status, actions[index].id] : undefined);
    assert.equal(f.mailbox.messagesFor(address).length, status === "answer_drafted" ? 2 : 1);
  }
  assert.equal(f.replies.find((row) => row.fromEmail === "target-8@example.com").escalationReason, "money_or_contract");
  assert.deepEqual(f.replies.find((row) => row.classification === "offered_date").extractedDates, ["2031-06-14"]);
  assert.equal(prospects[1].status, "disqualified");
  assert.equal(f.tasks.length, scripts.filter(([, , status]) => status === "escalated").length);
  assert.equal(f.audit.filter((event) => event.action === "reply_ingested" && event.actorOperatorId === actor.id).length, scripts.length - 1);
  assert.equal(f.mailbox.realProviderCalls, 0);
});

test("answer delivery uses the mock thread and follows autonomy, cap, and quiet hours", async () => {
  for (const [autonomyLevel, options, ingestedAt, status, delivery] of [
    ["draft_only", {}, now, "answer_drafted", "draft"],
    ["approve_each", {}, now, "approval_requested"],
    ["auto_within_limits", {}, now, "auto_answered", "send"],
    ["auto_within_limits", { dailySendCap: 1 }, now, "approval_requested"],
    ["auto_within_limits", {}, dayAfterUtcMidnight, "approval_requested"]
  ]) {
    // Seed the tracked thread via a mock send before applying the reply autonomy.
    const f = fixture({ autonomyLevel: "auto_within_limits" }, [prospect("first")]);
    const { actions: [pitch] } = await f.agent.tick(artistId, { now });
    Object.assign(f.settings, { autonomyLevel, ...options });
    f.mailbox.scriptReply(pitch.providerThreadId, { kind: "needs_info", subject: `Re: ${pitch.subject}` });
    const { replies: [reply] } = await f.agent.ingestReplies(artistId, { now: ingestedAt });
    assert.equal(reply.status, status);
    assert.equal(f.rows.at(-1).idempotencyKey, `reply:${reply.providerMessageId}`);
    const messages = f.mailbox.messagesFor(pitch.targetEmail);
    assert.equal(messages.length, delivery ? 2 : 1);
    assert.equal(f.approvals.length, delivery ? 0 : 1);
    if (!delivery) assert.equal(approvalActionIsExecutable(f.approvals[0].actionType), false);
    const answer = delivery ? messages.at(-1) : f.approvals[0].payload.message;
    assert.equal(answer.kind, delivery);
    assert.equal(answer.threadId, pitch.providerThreadId);
    assert.equal(answer.body, "Live video: https://example.com/live");
    assert.equal(f.mailbox.realProviderCalls, 0);
  }
});

test("only owners can ingest, and disabled or killed agents honor opt-outs without other effects", async () => {
  for (const settings of [{ enabled: false }, { killSwitchEngaged: true }]) {
    const prospects = [prospect("first"), prospect("second")];
    const f = fixture({}, prospects);
    const { actions: [first, second] } = await f.agent.tick(artistId, { now });
    const foreignId = "example-other-band";
    const foreignThread = await f.mailbox.draftMessage({ to: first.targetEmail, subject: "Example pitch", body: "Example pitch." });
    const foreign = { ...first, artistId: foreignId, providerThreadId: foreignThread.threadId, id: "other-pitch" };
    const pending = { ...first, kind: "follow_up", status: "planned", targetEmail: "other-booker@example.com", id: "follow-up" };
    f.rows.push(foreign, pending);
    f.replies.push({ artistId: foreignId, id: "other-reply" });
    const sender = "alternate@example.com";
    if (settings.enabled === false) {
      f.optOuts.push({ id: "old-suppression", artistId, kind: "email", value: sender, source: "manual" });
    }
    f.mailbox.scriptReply(first.providerThreadId, { kind: "opt_out", fromEmail: " Alternate@Example.com " });
    f.mailbox.scriptReply(second.providerThreadId, { kind: "no" });
    f.mailbox.scriptReply(foreignThread.threadId, { kind: "yes" });
    Object.assign(f.settings, settings);
    const viewer = { ...actor, id: "example-viewer" };
    for (const role of ["viewer", "member"]) {
      await assert.rejects(f.controller.ingestReplies({ ...actor, id: `example-${role}` }, {}, artistId), { status: 403 });
    }
    const { replies } = await f.controller.ingestReplies(actor, {}, artistId);
    assert.deepEqual(replies.map((r) => [r.fromEmail, r.status]), [[sender, "opted_out"], [second.targetEmail, "ignored"]]);
    assert.equal(f.optOuts.length, 1);
    assert.equal(f.optOuts[0].source, "reply");
    assert.equal(pending.status, "blocked");
    assert.equal(foreign.status, "drafted");
    assert.equal(prospects[1].status, "qualified");
    assert.equal(f.tasks.length, 0);
    assert.equal(f.approvals.length, 0);
    const page = await f.controller.replies(viewer, {}, artistId, { limit: "1" });
    assert.equal(page.hasMore, true);
    assert.equal(page.replies[0].artistId, artistId);
    await assert.rejects(f.controller.replies(viewer, {}, foreignId, {}), { status: 403 });

    // The suppression blocks a fresh prospect whose address has no pitch history.
    prospects.push(prospect("alternate"));
    Object.assign(f.settings, { enabled: true, killSwitchEngaged: false });
    assert.deepEqual((await f.agent.tick(artistId, { now })).actions, []);
    assert.equal(f.mailbox.messagesFor(sender).length, 0);
    assert.equal(f.mailbox.messagesFor(second.targetEmail).length, 1);
  }
});

test("automatic mode sends nothing for sensitive replies or a question from a newly opted-out sender", async () => {
  const f = fixture({ autonomyLevel: "auto_within_limits" }, [prospect("first"), prospect("second"), prospect("third")]);
  const { actions: [first, second, third] } = await f.agent.tick(artistId, { now });
  f.mailbox.scriptReply(first.providerThreadId, { kind: "needs_info", body: "Can you share an EPK? Do you have a contract?" });
  f.mailbox.scriptReply(second.providerThreadId, { kind: "needs_info" });
  f.mailbox.scriptReply(third.providerThreadId, { kind: "opt_out", fromEmail: second.targetEmail });
  const { replies } = await f.agent.ingestReplies(artistId, { now });
  assert.deepEqual(replies.map((r) => r.status), ["opted_out", "escalated", "ignored"]);
  assert.equal(replies[1].escalationReason, "money_or_contract");
  assert.equal(f.rows.length, 3);
  assert.equal(f.approvals.length, 0);
  assert.equal(f.mailbox.messagesFor(second.targetEmail).length, 1);
  assert.equal(f.mailbox.realProviderCalls, 0);
});
