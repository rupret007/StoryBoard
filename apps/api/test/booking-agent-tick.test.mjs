import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { bandProgressFixture } from "./helpers/band-progress.mjs";

process.env.NODE_ENV = "test";

const require = createRequire(import.meta.url);
const load = (path) => require(`../dist/${path}.js`);
const { BookingAgentService } = load("booking-agent/booking-agent.service");
const { BookingAgentController } = load("booking-agent/booking-agent.controller");
const { BookingAgentScheduler } = load("booking-agent/booking-agent.scheduler");
const { StoryboardQueueService } = load("queue/storyboard-queue.service");
const { MockVenueDiscoverySource, TicketmasterVenueDiscoverySource } = load("booking-agent/venue-discovery-sources");
const { matchReplyToAction } = load("booking-agent/reply-match");
const { AgentSendGate } = load("booking-agent/agent-send-gate");
const { SimulatedMailbox } = load("booking-agent/simulated-mailbox");
const { composeFirstPitch, composePitch, selectFirstPitchTargets } = load("booking-agent/first-pitch");
const { pitchFacts } = load("booking/pitch-facts");
const { validateEnv } = load("config/env.validation");
const { MembershipService } = load("auth/membership.service");
const { RolePolicyService } = load("auth/role-policy.service");
const { approvalActionIsExecutable } = load("approvals/approval-lifecycle");
const { AuditService } = load("audit/audit.service");
const { BookingCampaignsController } = load("booking/booking-campaigns.controller");
const { BookingCampaignsService } = load("booking/booking-campaigns.service");
const { classifyBookingAgentReply, answerBookingAgentReply, evaluateBookingAgentDates, inferLikelyOpenDates,
  bookingCopyLintViolations, defaultBookingAgentSettings: defaults } = require("@storyboard/shared");

const artistId = "example-band-1";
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

function fixture(patch = {}, prospects = [prospect("first"), prospect("second")], sources = [], compliance = {},
  automation = undefined, analytics = undefined) {
  const settings = { ...defaults, enabled: true, killSwitchEngaged: false, updatedByOperatorId: actor.id, updatedAt: now, ...patch };
  const mailbox = new SimulatedMailbox();
  const audit = [], rows = [], approvals = [], campaigns = [], deliveries = [], recipients = [], optOuts = [];
  const replies = [], tasks = [], opportunities = [], events = [], calendarHolds = [], venues = [];
  let liveCalendarCalls = 0;
  let receivedAt = now;
  const received = new Map();
  const getThread = mailbox.getTrackedThread.bind(mailbox);
  mailbox.getTrackedThread = async (thread) => (await getThread(thread)).map((message) => {
    if (!received.has(message.messageId)) received.set(message.messageId, receivedAt.toISOString());
    return { ...message, receivedAt: received.get(message.messageId) };
  });
  const update = (table, where, data) => {
    forArtist(where.artistId);
    const row = table.find((item) => Object.entries(where).every(([key, value]) => item[key] === value));
    assert.ok(row);
    Object.assign(row, data);
    return { ...row };
  };
  const forArtist = (id) => assert.equal(id, artistId);
  const db = {
    managerSettings: { findUnique: async ({ where }) => { forArtist(where.artistId); return null; } },
    memberUnavailability: { findMany: async ({ where }) => { forArtist(where.artistId); return []; } },
    memberUnavailabilityRule: { findMany: async ({ where }) => { forArtist(where.artistId); return []; } },
    $queryRaw: async (sql, id, operatorId) => {
      forArtist(id);
      if (sql.join("").includes("ArtistMembership")) {
        assert.match(sql.join(""), /FOR SHARE/);
        return operatorId === actor.id ? [{ role: "owner", createdAt: now }] : [];
      }
      assert.match(sql.join(""), /FOR NO KEY UPDATE/);
    },
    bookingAgentSettings: {
      findUnique: async ({ where }) => { forArtist(where.artistId); return settings; },
      findMany: async ({ where }) => settings.enabled === where.enabled && settings.killSwitchEngaged === where.killSwitchEngaged ? [{ artistId }] : []
    },
    auditEvent: {
      create: async ({ data }) => audit.push(data),
      findMany: async ({ where }) => audit.filter((event) => event.artistId === where.artistId &&
        event.action === where.action && (!where.createdAt || event.createdAt >= where.createdAt.gte))
    },
    venue: { findMany: async ({ where }) => venues.filter((venue) => venue.artistId === where.artistId) },
    contact: { findMany: async ({ where }) => prospects.map(({ contact }) => contact).filter(
      (contact) => contact?.artistId === where.artistId && contact.email) },
    artistBookingProfile: { findUnique: async ({ where }) => { forArtist(where.artistId); return profile; } },
    bookingMarketSprint: { findMany: async ({ where }) => { forArtist(where.artistId); return []; } },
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
      update: async ({ where, data }) => update(replies, where, data),
      findFirst: async ({ where }) => {
        if (where.OR) return replies.find((row) => row.artistId === where.artistId && where.AND[0].OR.some(
          ({ classification, OR }) => classification.notIn
            ? !classification.notIn.includes(row.classification)
            : classification.in.includes(row.classification) && (row.receivedAt ?? row.createdAt) > OR[0].receivedAt.gt
        ) && where.OR.some(({ action, threadId }) =>
          threadId?.in.includes(row.threadId) || action && rows.some((entry) => entry.id === row.actionId &&
            entry.artistId === action.artistId && action.OR.some((match) =>
              match.venueKey === entry.venueKey || match.targetEmail === entry.targetEmail))));
        const reply = replies.find((row) => row.artistId === where.artistId && row.id === where.id && row.status === where.status);
        return reply && { ...reply, action: rows.find((row) => row.artistId === where.artistId && row.id === reply.actionId) };
      },
      findMany: async ({ where, skip = 0, take, select }) => {
        if (where.threadId) {
          assert.equal(take, 1, "only one conflict witness per locked decision");
          assert.deepEqual(select, { id: true });
        }
        return replies.filter((row) => row.artistId === where.artistId &&
          (!where.status || row.status === where.status) &&
          (!where.threadId || (row.threadId === where.threadId && row.fromEmail === where.fromEmail &&
            where.OR.some(match => Object.entries(match).every(([key, value]) => row[key] === value)) &&
            rows.some(action => action.id === row.actionId &&
              Object.entries(where.action).every(([key, value]) => action[key] === value)))) &&
          (!where.escalationReason ||
            (where.escalationReason.in.includes(row.escalationReason) && rows.some((action) =>
              action.artistId === where.action.artistId && action.id === row.actionId && action.venueKey === where.action.venueKey))))
          .slice(skip, take === undefined ? undefined : skip + take);
      }
    },
    task: {
      findMany: async ({ where }) => tasks.filter((row) => row.artistId === where.artistId && where.sourceKey.in.includes(row.sourceKey)),
      create: async ({ data }) => { forArtist(data.artistId); tasks.push(data); },
      findFirst: async ({ where }) => tasks.find((task) => task.artistId === where.artistId &&
        task.status !== where.status.not && where.sourceKey.in.includes(task.sourceKey))
    },
    bookingOpportunity: {
      findFirst: async ({ where }) => opportunities.find((row) =>
        row.artistId === where.artistId && row.id === where.id &&
        (where.venueId === undefined || row.venueId === where.venueId)),
      findMany: async ({ where }) => {
        forArtist(where.artistId);
        return opportunities.filter((row) => {
          if (row.artistId !== where.artistId || !row.targetDate || (where.id && row.id === where.id.not)) return false;
          // Negotiations request active stages directly. Open dates also filter by expiry and horizon.
          if (where.stage) return where.stage.in.includes(row.stage);
          const [booked, held] = where.OR;
          if (row.targetDate < where.targetDate.gte || row.targetDate >= where.targetDate.lt) return false;
          return booked.stage.in.includes(row.stage) || (held.stage === row.stage &&
            (row.holdExpiresOn == null || row.holdExpiresOn >= held.OR[1].holdExpiresOn.gte));
        });
      },
      update: async ({ where, data }) => update(opportunities, where, data)
    },
    bandEvent: {
      findMany: async ({ where, include }) => {
        forArtist(where.artistId);
        return events.filter((row) => row.artistId === where.artistId &&
          (!where.type || row.type === where.type) &&
          (where.status === "hold" ? row.status === "hold" :
            !where.status || (where.status.in ? where.status.in.includes(row.status) : row.status !== where.status.not)) &&
          (!where.OR || row.opportunityId !== where.OR[1].opportunityId.not) &&
          (!where.startsAt || row.startsAt) && (!where.bookingAgentHoldReplyId || row.bookingAgentHoldReplyId) &&
          (!where.bookingAgentHoldReply || replies.some((reply) => reply.artistId === where.artistId &&
            reply.id === row.bookingAgentHoldReplyId && rows.some((action) => action.id === reply.actionId &&
              Object.entries(where.bookingAgentHoldReply.action).every(([key, value]) => action[key] === value)))))
          .map((row) => include ? { ...row, bookingAgentHoldReply: replies.find((reply) => reply.id === row.bookingAgentHoldReplyId) } : row);
      },
      create: async ({ data }) => {
        forArtist(data.artistId);
        const event = { id: `event-${events.length}`, updatedAt: now, ...data };
        events.push(event);
        opportunities.find((row) => row.artistId === data.artistId && row.id === data.opportunityId).event = event;
        return event;
      },
      update: async ({ where, data }) => update(events, where, data)
    },
    documentTemplate: { findFirst: async ({ where, orderBy }) => {
      forArtist(where.artistId);
      assert.deepEqual(orderBy, { version: "desc" });
      return where.kind === "pitch_first" ? { bodyTemplate: "Subject: Hello {{prospectName}}\nHi {{contactName}}, {{bookingPitch}}" } : null;
    } },
    bookingProspect: {
      updateMany: async ({ where, data }) => {
        forArtist(where.artistId);
        for (const row of prospects.filter((p) => p.artistId === where.artistId && p.id === where.id && p.status === where.status)) {
          Object.assign(row, data);
        }
      },
      findMany: async ({ where }) => {
        if (where.id?.in) return prospects.filter((row) => row.artistId === where.artistId && where.id.in.includes(row.id));
        if (where.kind) return prospects.filter((p) => p.artistId === where.artistId).map((p) => ({ ...p }));
        assert.equal(where.contact.artistId, artistId);
        return prospects.filter((p) => p.artistId === where.artistId && p.status === where.status && p.contact?.artistId === where.contact.artistId);
      },
      findFirst: async ({ where }) => prospects.find((p) => p.id === where.id && p.artistId === where.artistId &&
        p.contact?.artistId === where.contact.artistId &&
        (!where.status || (where.status.in?.includes(p.status) ?? where.status === p.status))),
      create: async ({ data }) => {
        forArtist(data.artistId);
        const row = { ...data, id: `discovered-${prospects.length}` };
        prospects.push(row);
        return { ...row };
      },
      update: async ({ where, data }) => update(prospects, where, data)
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
        if (where.status?.in) return scoped.filter((row) => where.kind.in.includes(row.kind) && where.status.in.includes(row.status));
        if (where.kind?.in) return scoped.filter((row) => where.kind.in.includes(row.kind) &&
          (!where.venueKey || row.venueKey === where.venueKey)).sort((a, b) => b.updatedAt - a.updatedAt);
        if (where.kind) return scoped.filter((row) => row.kind === where.kind && row.status !== where.status.not);
        return scoped.filter((row) => row.id !== where.id?.not && row.updatedAt >= where.updatedAt.gte &&
          row.updatedAt < where.updatedAt.lt && where.OR.some(({ status, decision }) => status.in.includes(row.status) && (!decision || row.decision === decision)));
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
      findUnique: async ({ where: { artistId_idempotencyKey: key } }) =>
        rows.find((row) => row.artistId === key.artistId && row.idempotencyKey === key.idempotencyKey),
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
      count: async ({ where }) => rows.filter((row) =>
        row.artistId === where.artistId && row.idempotencyKey.startsWith(where.idempotencyKey.startsWith)).length,
      update: async ({ where, data }) => update(rows, where, data)
    },
    bookingCampaign: {
      create: async ({ data }) => {
        forArtist(data.artistId);
        const campaign = { ...data, id: `campaign-${campaigns.length}`, defaultFollowUpDays: 7,
          recipients: data.status === "draft" ? [] : [{ ...data.recipients.create, id: `recipient-${campaigns.length}` }] };
        campaigns.push(campaign);
        return campaign;
      },
      update: async ({ where, data }) => Object.assign(campaigns.find((c) => c.artistId === where.artistId && c.id === where.id), data)
    },
    bookingCampaignDelivery: {
      findFirst: async () => null,
      create: async ({ data }) => { forArtist(data.artistId); deliveries.push(data); }
    },
    artistMembership: { findUnique: async ({ where: { operatorId_artistId: key } }) => {
      if (key.artistId !== artistId) return null;
      return { role: key.operatorId.replace("example-", "") };
    } }
  };
  let active = Promise.resolve();
  const runLocks = new Set();
  const prisma = { client: { ...db, $transaction: async (run, options) => {
    if (options?.timeout) {
      let acquiredKey;
      try {
        return await run({ ...db, $queryRaw: async (sql, key) => {
          assert.match(sql.join(""), /pg_try_advisory_xact_lock/);
          if (runLocks.has(key)) return [{ acquired: false }];
          acquiredKey = key;
          runLocks.add(key);
          return [{ acquired: true }];
        } });
      } finally {
        runLocks.delete(acquiredKey);
      }
    }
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
    gmail: (registry, input, mock, sending) => {
      assert.equal(registry.gmail, mailbox);
      return gate.gmail({ gmail: mailbox.providerProbe }, input, mock, sending);
    },
    calendar: () => {
      const calendar = gate.calendar({ calendar: { mode: "real", proposeHold: async () => { liveCalendarCalls++; } } });
      return { mode: calendar.mode, proposeHold: async (input) => {
        calendarHolds.push(input);
        return calendar.proposeHold(input);
      } };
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
  }, mailbox, sources, { complianceConfig: () => compliance }, automation, analytics);
  const controller = new BookingAgentController(agent, new MembershipService(prisma), new RolePolicyService(prisma));
  return { agent, controller, db, prisma, prospects, venues, mailbox, audit, rows, approvals, campaigns, deliveries, recipients, optOuts, settings, replies,
    tasks, opportunities, events, calendarHolds, get liveCalendarCalls() { return liveCalendarCalls; },
    setReceivedAt: (at) => { receivedAt = at; } };
}

test("agent open dates distinguish expired holds, active holds, offers and other bands", async () => {
  const { bandOpenDates } = load("booking/open-dates");
  const f = fixture();
  const date = day => new Date(`2031-06-0${day}T00:00:00Z`);
  f.opportunities.push(
    { artistId, stage: "hold", targetDate: date(3), holdExpiresOn: date(1) },
    { artistId, stage: "hold", targetDate: date(4), holdExpiresOn: date(2) },
    { artistId, stage: "hold", targetDate: date(5), holdExpiresOn: null },
    { artistId, stage: "offer", targetDate: date(6) },
    { artistId, stage: "confirmed", targetDate: date(7) },
    { artistId: "another-band", stage: "confirmed", targetDate: date(8) }
  );
  const dates = await bandOpenDates(f.db, artistId, {
    now, timezone: "America/Chicago", weekdays: [0, 1, 2, 3, 4, 5, 6], days: 6
  });
  assert.deepEqual(dates, ["2031-06-03", "2031-06-08"]);
});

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

test("composePitch renders known facts and removes gaps for missing facts", () => {
  const withDraw = { ...profile, typicalDraw: 150 };
  const lead = prospect("first");
  const dates = ["2026-12-11", "2026-12-12"];
  const message = composePitch("Test Band", withDraw, lead, undefined, "pitch_first", pitchFacts(withDraw, dates));
  assert.match(message.body, /Open dates we can offer: Fri, Dec 11; Sat, Dec 12\./);
  assert.match(message.body, /We play Example Rock, are based in Example City, Example Region, and typically draw around 150 people\./);
  assert.match(message.body, /https:\/\/example\.com\/press\nhttps:\/\/example\.com\/live/);
  const empty = composePitch("Test Band", null, lead);
  assert.equal(empty.body, "Hi Example Booker,\n\nWe're looking to play in Example City, Example Region, Example Country.\n\nCould we open a show you already have booked at Example Hall first?\n\nThanks,\nTest Band");
  assert.equal(pitchFacts({ ...profile, homeCity: null, homeRegion: null, genres: [], typicalDraw: 0 }).bandFacts,
    "We typically draw around 0 people.");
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
        kind, to: `${id}@example.com`, subject: `Hello Example Hall ${id}`, body: `Hi Example Booker, Test Band plays Example Rock.\n\nPress kit: ${profile.pressKitUrl}`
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

test("band progress counts a committed agent campaign once before a later manual booking draft", async () => {
  for (const operator of [actor, undefined]) {
    const { sent, newAnalytics } = bandProgressFixture();
    const analytics = newAnalytics();
    const f = fixture({ autonomyLevel: "approve_each" }, [prospect("first")], [], {}, undefined, analytics);
    await f.agent.tick(artistId, { now }, operator);
    assert.equal(f.campaigns.length, 1);
    await new Promise((resolve) => setImmediate(resolve));
    const expected = [{ distinctId: operator?.id ?? artistId, event: "first_booking_draft",
      properties: { band_id: artistId, is_demo: false } }];
    assert.deepEqual(sent, expected);

    const manual = new BookingCampaignsController(new BookingCampaignsService(f.prisma, new AuditService(f.prisma)),
      {}, new MembershipService(f.prisma), new RolePolicyService(f.prisma), analytics);
    await manual.create({ name: "Fall tour", subjectTemplate: "Open dates", bodyTemplate: "Call Jo at 555-0100",
      defaultFollowUpDays: 7 }, actor, {}, artistId);
    assert.equal(f.campaigns.length, 2);
    await analytics.onApplicationShutdown();
    assert.deepEqual(sent, expected);
  }
});

test("band progress ignores an agent campaign if dispatch fails to commit", async () => {
  const captures = [];
  const f = fixture({ autonomyLevel: "approve_each" }, [prospect("first")], [], {}, undefined,
    { captureFor: (...args) => captures.push(args) });
  const transaction = f.prisma.client.$transaction;
  f.prisma.client.$transaction = async (run) => {
    const result = await transaction(run);
    if (f.campaigns.length) throw new Error("Commit failed");
    return result;
  };
  await assert.rejects(f.agent.tick(artistId, { now }, actor), /Commit failed/);
  assert.deepEqual(captures, []);
});

test("first-pitch approval recipients keep only a linked opportunity from their own band", async () => {
  const leads = [
    ["linked", "example-opportunity"], ["unlinked", null], ["other-band", "other-opportunity"]
  ].map(([id, opportunityId]) => prospect(id, {
    opportunityId,
    contact: { id: `contact-${id}`, artistId, email: `${id}@example.test`, fullName: "Example Booker" }
  }));
  const f = fixture({ autonomyLevel: "approve_each" }, leads);
  f.opportunities.push(
    { id: "example-opportunity", artistId, venueId: null },
    { id: "other-opportunity", artistId: "other-band", venueId: null }
  );

  const { actions } = await f.agent.tick(artistId, { now });

  assert.deepEqual(actions.map(({ status }) => status), Array(3).fill("approval_requested"));
  const recipients = f.campaigns.flatMap((campaign) => campaign.recipients);
  assert.deepEqual(Object.fromEntries(recipients.map(({ prospectId, opportunityId }) => [prospectId, opportunityId])), {
    linked: "example-opportunity", unlinked: null, "other-band": null
  });
  assert.equal(f.approvals.length, leads.length);
  for (const { contact } of leads) assert.deepEqual(f.mailbox.messagesFor(contact.email), []);
});

test("an agent first pitch adds the profile press kit to the pending approval without contacting the buyer", async () => {
  const lead = prospect("first", {
    contact: { id: "contact-first", artistId, email: "buyer@example.test", fullName: "Example Booker" }
  });
  const f = fixture({ autonomyLevel: "approve_each" }, [lead]);
  const { actions: [action] } = await f.agent.tick(artistId, { now });
  assert.equal(action.status, "approval_requested");
  assert.equal(f.approvals.length, 1);
  const { message } = f.approvals[0].payload.drafts[0];
  assert.match(message.body, /Hi Example Booker, Test Band plays Example Rock\./);
  assert.equal(message.body.split(profile.pressKitUrl).length - 1, 1);
  assert.deepEqual(bookingCopyLintViolations(message.body), []);
  assert.deepEqual(f.mailbox.messagesFor(lead.contact.email), []);
  assert.equal(f.mailbox.realProviderCalls, 0);
});

test("saved first-pitch copy keeps one press kit and drops an empty press-kit line", () => {
  const url = "https://example.test/press?band=example&view=live";
  const lead = prospect("first");
  const saved = "Subject: Booking inquiry\n\nHi {{contactName}}.\n\nPress kit: {{pressKitUrl}}\n{{pressKitUrl}}\n{{liveVideoUrl}}\n\nThanks!";
  const withLink = composeFirstPitch("Test Band", { ...profile, pressKitUrl: url, liveVideoUrl: url }, lead, saved);
  assert.equal(withLink.body, `Hi Example Booker.\n\nPress kit: ${url}\n\nThanks!`);
  const withoutLink = composeFirstPitch("Test Band", { ...profile, pressKitUrl: null, liveVideoUrl: null }, lead, saved);
  assert.equal(withoutLink.body, "Hi Example Booker.\n\nThanks!");

  const literal = `Hi {{contactName}}. See ${url}.\n\nPress kit: {{pressKitUrl}}.\n{{pressKitUrl}}.`;
  assert.equal(composeFirstPitch("Test Band", { ...profile, pressKitUrl: url }, lead, literal).body,
    `Hi Example Booker. See ${url}.`);
  const punctuated = "Hi {{contactName}}.\n\nEPK: {{pressKitUrl}}.\n\nThanks!";
  assert.equal(composeFirstPitch("Test Band", { ...profile, pressKitUrl: null }, lead, punctuated).body,
    "Hi Example Booker.\n\nThanks!");
  const otherUrl = "https://example.test/press/archive";
  const relatedLink = composeFirstPitch("Test Band", { ...profile, pressKitUrl: "https://example.test/press" },
    lead, `Hi {{contactName}}. See ${otherUrl}.`);
  assert.equal(relatedLink.body, `Hi Example Booker. See ${otherUrl}.\n\nPress kit: https://example.test/press`);
});

test("outreach includes compliance in mock delivery and in the approval message", async () => {
  const config = { mailto: "unsubscribe@example.com", postalAddress: "1 Example Lane", url: "https://example.com/opt-out" };
  for (const autonomyLevel of ["auto_within_limits", "approve_each"]) {
    const f = fixture({ autonomyLevel }, [prospect("first")], [], config);
    await f.agent.tick(artistId, { now });
    const message = f.approvals[0]?.payload.drafts[0].message ?? f.mailbox.messagesFor("first@example.com")[0];
    assert.match(message.body, /Reply 'unsubscribe'.*\nPostal address: 1 Example Lane$/);
    assert.equal(message.headers["List-Unsubscribe"], "<mailto:unsubscribe@example.com>, <https://example.com/opt-out>");
    assert.equal(f.mailbox.realProviderCalls, 0);
    assert.doesNotMatch(f.rows[0].body, /1 Example Lane/);
  }
  const f = fixture({ autonomyLevel: "auto_within_limits" }, [prospect("first")], [],
    { ...config, postalAddress: "1 Contract Lane" });
  const { actions } = await f.agent.tick(artistId, { now });
  assert.ok(actions[0].reasons.includes("human_escalation_required"));
  assert.deepEqual(f.mailbox.messagesFor("first@example.com"), []);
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
  assert.equal(draft.subject, "Booking inquiry from Test Band");
  assert.match(draft.body, /Example Booker/);
  assert.match(draft.body, /https:\/\/example\.com\/press/);
});

test("first pitches skip a venue the band marked do not contact", () => {
  const prospects = [
    prospect("blocked", { venueId: "dnc-venue", venue: { capacity: 100, doNotContact: true } }),
    prospect("open", { venueId: "open-venue", venue: { capacity: 100, doNotContact: false } })
  ];
  assert.deepEqual(selectFirstPitchTargets(prospects, profile, [], [], 5).map(({ prospect: row }) => row.id), ["open"]);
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
  f.rows[0].body += " Contact first@example.com.";
  const viewer = { ...actor, id: "example-viewer" };
  const page = await f.controller.actions(viewer, req, artistId, { page: "1", limit: "1" });
  assert.equal(page.hasMore, true);
  assert.equal(page.actions.length, 1);
  assert.equal(page.actions[0].targetName, "Example Hall first");
  assert.equal(page.actions[0].targetEmail, "•••@example.com");
  assert.doesNotMatch(JSON.stringify(page), /first@example\.com/);
  assert.equal((await f.controller.actions(actor, req, artistId, {})).actions[0].targetEmail, "first@example.com");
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
  ["", "Yes, confirmed for June 21, 2031.", "yes", ["2031-06-21"]],
  ["", "Yes, confirmed for 2031-06-21?", "needs_info", ["2031-06-21"]],
  ["", "Confirmed. June 21.", "unknown"],
  ["", "Confirmed. Let's move to 2031-06-22.", "unknown", ["2031-06-22"]],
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
    "Home market: Example City, Example Region, Example Country", "Genres: Example Rock", "Target venue capacity: 75-200"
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
    ["offered_date", "offered_date", "answer_drafted"], ["unknown", "unknown", "escalated"],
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
    assert.equal(page.replies[0].status, "opted_out");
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

const offeredDay = "2031-06-21";
const later = new Date("2031-06-02T15:05:00Z");
const datedOffer = `We can offer ${offeredDay}.`;
async function negotiationFixture(settings = {}, fee = 50_000) {
  const f = fixture({ autonomyLevel: "auto_within_limits", minFeeMinor: 25_000, ...settings },
    [prospect("first", { opportunityId: "example-opportunity" })]);
  const opportunity = { id: "example-opportunity", artistId, venueId: null, title: "Example Hall",
    stage: "outreach", proposedFeeMinor: fee, deals: [], updatedAt: now };
  f.opportunities.push(opportunity);
  const { actions: [pitch] } = await f.agent.tick(artistId, { now });
  const ingest = async (kind, body, at = now, received = at) => {
    f.setReceivedAt(received);
    f.mailbox.scriptReply(pitch.providerThreadId, { kind, body, subject: `Re: ${pitch.subject}` });
    return (await f.agent.ingestReplies(artistId, { now: at }, actor)).replies[0];
  };
  return { ...f, opportunity, pitch, ingest, assertMockOnly: () => {
    assert.equal(f.liveCalendarCalls, 0);
    assert.equal(f.mailbox.realProviderCalls, 0);
  } };
}

test("a confirmed date-only hold keeps the offered day without announcing the calendar's noon placeholder", async () => {
  // Local noon is still the previous day in UTC.
  const f = await negotiationFixture({ timeZone: "Pacific/Kiritimati", quietHoursStart: 0, quietHoursEnd: 24 });
  await f.ingest("offered_date", datedOffer);
  await f.ingest("yes", `Yes, confirmed for ${offeredDay}.`, later);
  const [event] = f.events;
  assert.equal(event.status, "confirmed");
  const { ShowPromotionService } = load("operations/show-promotion.service");
  const promotion = new ShowPromotionService({ client: {
    bandEvent: { findFirst: async () => ({
      ...event, opportunity: { targetDate: f.opportunity.targetDate }, venue: { name: "Example Hall" },
      artist: { name: "Lantern Parade", socialVoiceProfile: null }, tasks: [], approvals: []
    }) }
  } }, {}, {});
  const { kit } = await promotion.get(artistId, event.id, later);
  assert.equal(kit.showOn, offeredDay);
  for (const draft of Object.values(kit.steps[0].drafts)) {
    assert.match(draft, /Jun 21, 2031/);
    assert.doesNotMatch(draft, /\d+:\d+|noon|midnight/i);
  }
  f.assertMockOnly();
});

test("mock pitch, date offer, tentative hold and explicit venue confirmation", async () => {
  const f = await negotiationFixture();
  const offer = await f.ingest("offered_date", datedOffer);
  assert.equal(f.rows.at(-1).idempotencyKey, `negotiate:${offer.id}`);
  const messages = f.mailbox.messagesFor(f.pitch.targetEmail);
  assert.equal(messages[1].threadId, f.pitch.providerThreadId);
  assert.equal(messages[1].body, `We can hold ${offeredDay}. Please confirm.`);
  assert.equal(f.opportunity.stage, "hold");
  assert.equal(f.events[0].status, "hold");
  assert.deepEqual(f.calendarHolds, [{
    kind: "hold", title: "Example Hall", start: offeredDay, end: "2031-06-22", timeZone: "America/Chicago"
  }]);
  assert.ok(!f.audit.some(({ action }) => action === "show_confirmed"));
  const confirmation = `Yes, confirmed for ${offeredDay}.`;
  const reply = await f.ingest("yes", confirmation, later);
  assert.equal(reply.status, "confirmed");
  assert.equal(f.opportunity.stage, "confirmed");
  assert.equal(f.events[0].status, "confirmed");
  assert.deepEqual(f.audit.find(({ action }) => action === "show_confirmed").metadata,
    { replyId: reply.id, quotedLine: confirmation, eventId: f.events[0].id, date: offeredDay });
  assert.deepEqual(await f.controller.negotiate(actor, {}, artistId), { replies: [] });
  for (const role of ["viewer", "member"]) {
    await assert.rejects(f.controller.negotiate({ ...actor, id: `example-${role}` }, {}, artistId), { status: 403 });
  }
  const member = { ...actor, id: "example-member" };
  f.events.push({ ...f.events[0], id: "other-event", artistId: "example-other-band" });
  assert.deepEqual((await f.controller.holds(member, {}, artistId)).map(({ id, evidence }) => [id, evidence]), [[f.events[0].id, confirmation]]);
  await assert.rejects(f.controller.holds(member, {}, "example-other-band"), { status: 403 });
  f.assertMockOnly();
});

test("a failed hold-acceptance send leaves no hold, no opportunity change, and no calendar call", async () => {
  const f = await negotiationFixture();
  const stageBefore = f.opportunity.stage;
  const send = f.mailbox.sendMessage;
  f.mailbox.sendMessage = async () => { throw new Error("simulated send failure"); };
  try {
    await f.ingest("offered_date", datedOffer);
  } catch {
    // A failed send may surface as an error; either way no hold may exist.
  }
  f.mailbox.sendMessage = send;
  assert.equal(f.mailbox.messagesFor(f.pitch.targetEmail).length, 1);
  assert.deepEqual(f.calendarHolds, []);
  assert.equal(f.events.filter(({ status }) => status === "hold").length, 0);
  assert.equal(f.opportunity.stage, stageBefore);
  assert.ok(!f.audit.some(({ action }) => action === "hold_placed"));
  f.assertMockOnly();
});

test("ambiguous or sensitive confirmations preserve the hold and open review tasks", async () => {
  const cases = [
    [`Yes, confirmed for ${offeredDay}.`, false, later, "yes"],
    ["Yes, confirmed for 2031-06-22.", true, later, "ambiguous_hold_reply"],
    [`Yes, confirmed for ${offeredDay}.`, true, now, "ambiguous_hold_reply"],
    ["Yes, confirmed, but the fee is $200.", true, later, "money_or_contract"],
    ["Yes, let's book the show.", true, later, "money_or_contract", true]
  ];
  for (const [body, hold, received, reason, priorMoney] of cases) {
    const f = await negotiationFixture();
    if (hold) await f.ingest("offered_date", datedOffer);
    if (priorMoney) await f.ingest("unknown", "The fee is $200.", later);
    const reply = await f.ingest("yes", body, later, received);
    assert.equal(reply.escalationReason, reason, body);
    assert.equal(f.tasks.at(-1).sourceKey, `booking_agent_reply:${reply.id}`);
    assert.equal(f.opportunity.stage, hold ? "hold" : "outreach");
    assert.equal(f.mailbox.messagesFor(f.pitch.targetEmail).length, hold ? 2 : 1);
    f.assertMockOnly();
  }
});

test("a clear decline releases a hold and an undated affirmative can confirm the sole hold", async () => {
  for (const [kind, body, event, stage, status] of [
    ["no", "No.", "cancelled", "closed", "hold_released"],
    ["yes", "Yes, let's book the show.", "confirmed", "confirmed", "confirmed"]
  ]) {
    const f = await negotiationFixture();
    await f.ingest("offered_date", datedOffer);
    assert.equal((await f.ingest(kind, body, later)).status, status);
    assert.equal(f.events[0].status, event);
    assert.equal(f.opportunity.stage, stage);
    assert.equal(f.calendarHolds.length, 1);
  }
});

test("blackouts and occupied dates get alternatives, and missing or low fees escalate acceptance", async () => {
  for (const [settings, fee, busy] of [
    [{ blackoutDates: [offeredDay] }, null], [{}, 50_000, true]
  ]) {
    const f = await negotiationFixture(settings, fee);
    if (busy) f.events.push({ artistId, startsAt: new Date(`${offeredDay}T00:00:00Z`), status: "confirmed" });
    await f.ingest("offered_date", datedOffer);
    const alternative = f.mailbox.messagesFor(f.pitch.targetEmail)[1].body;
    assert.match(alternative, /2031-06-16, 2031-06-17, 2031-06-18/);
    assert.doesNotMatch(alternative, new RegExp(offeredDay));
    assert.equal(f.calendarHolds.length, 0);
  }
  for (const [fee, reason] of [[null, "fee_unknown"], [500, "minimum_fee"]]) {
    const f = await negotiationFixture({}, fee);
    assert.equal((await f.ingest("offered_date", datedOffer)).escalationReason, reason);
    assert.equal(f.rows.length, 1);
    assert.equal(f.calendarHolds.length, 0);
  }
});

test("drafts and approval reviews reserve no hold, and the kill switch interrupts a planned negotiation", async () => {
  for (const [level, status] of [["draft_only", "answer_drafted"], ["approve_each", "approval_requested"]]) {
    const f = await negotiationFixture();
    f.settings.autonomyLevel = level;
    assert.equal((await f.ingest("offered_date", datedOffer)).status, status);
    assert.equal(f.calendarHolds.length, 0);
    if (level === "approve_each") assert.equal(approvalActionIsExecutable(f.approvals[0].actionType), false);
  }
  const f = await negotiationFixture();
  const createClaim = f.db.bookingAgentAction.create;
  f.db.bookingAgentAction.create = async (args) => {
    const claim = await createClaim(args);
    f.settings.killSwitchEngaged = true;
    return claim;
  };
  assert.equal((await f.ingest("offered_date", datedOffer)).status, "ignored");
  assert.equal(f.rows.at(-1).status, "blocked");
  assert.equal(f.mailbox.messagesFor(f.pitch.targetEmail).length, 1);
  assert.equal(f.calendarHolds.length, 0);
  assert.equal(f.events.length, 0);
  f.assertMockOnly();
});

test("the agent loses its authority between planning and accepting a date", async () => {
  const f = await negotiationFixture();
  const create = f.db.bookingAgentAction.create;
  f.db.bookingAgentAction.create = async args => {
    const claim = await create(args);
    f.settings.updatedByOperatorId = "former-owner";
    return claim;
  };
  const reply = await f.ingest("offered_date", datedOffer);
  assert.equal(reply.status, "escalated");
  assert.equal(reply.escalationReason, "booking_owner_review");
  assert.equal(f.rows.at(-1).status, "blocked");
  assert.equal(f.tasks.length, 1);
  assert.equal(f.mailbox.messagesFor(f.pitch.targetEmail).length, 1);
  assert.equal(f.events.length, 0);
  assert.equal(f.calendarHolds.length, 0);
  assert.equal(f.opportunity.stage, "outreach");
  f.assertMockOnly();
});

test("overlapping ingestion runs place at most one band hold for the same day", async () => {
  const targets = [prospect("first", { opportunityId: "first-opportunity" }), prospect("second", { opportunityId: "second-opportunity" })];
  const f = fixture({ autonomyLevel: "auto_within_limits" }, targets);
  f.opportunities.push(...targets.map(({ opportunityId, name }) => ({
    id: opportunityId, artistId, venueId: null, title: name, stage: "outreach", proposedFeeMinor: 50_000, deals: [], updatedAt: now
  })));
  const { actions } = await f.agent.tick(artistId, { now });
  for (const { providerThreadId } of actions) f.mailbox.scriptReply(providerThreadId, { kind: "offered_date", body: datedOffer });
  await Promise.all([f.agent.ingestReplies(artistId, { now }), f.agent.ingestReplies(artistId, { now })]);
  assert.equal(f.events.length, 1);
  assert.equal(f.calendarHolds.length, 1);
  assert.equal(f.rows.filter(({ body }) => body === `We can hold ${offeredDay}. Please confirm.`).length, 1);
});

test("date rules use local calendar days, inclusive ranges, and known limits", () => {
  for (const [overrides, dates, reasons] of [
    [{}, ["2031-06-15", "2031-06-16"], [["minimum_notice"], []]],
    [{ settings: { timeZone: "Asia/Tokyo" } }, ["2031-06-16", "2031-06-17"], [["minimum_notice"], []]],
    [{ feeMinor: null, distanceKm: null }, ["2031-06-16"], [[]]],
    [{ settings: { blackoutDates: ["2031-06-16..2031-06-18"] }, occupied: [{ start: "2031-06-18", end: "2031-06-19" }] },
      ["2031-06-16", "2031-06-18", "2031-06-19", "2031-06-20"], [["blackout_date"], ["blackout_date", "already_booked"], ["already_booked"], []]],
    [{ feeMinor: 99, distanceKm: 26 }, ["2031-06-20"], [["minimum_fee", "maximum_distance"]]],
    [{ feeMinor: 100, distanceKm: 25, window: { start: "2031-06-20", end: "2031-06-21" } },
      ["2031-06-19", "2031-06-20", "2031-06-21", "2031-06-22"], [["outside_window"], [], [], ["outside_window"]]]
  ]) {
    const { acceptable, rejected } = evaluateBookingAgentDates({
      now: dayAfterUtcMidnight, occupied: [], ...overrides, offeredDates: dates,
      settings: { ...defaults, minFeeMinor: 100, maxDistanceKm: 25, ...overrides.settings }
    });
    assert.deepEqual(dates.map((date) => acceptable.includes(date) ? [] : rejected.find((r) => r.date === date)?.reasons), reasons);
  }
  assert.deepEqual(evaluateBookingAgentDates({ now, occupied: [], settings: defaults,
    window: { start: "2031-06-19", end: "2031-06-20" } }).proposal, ["2031-06-19", "2031-06-20"]);
});

const afterDays = (days) => new Date(now.getTime() + days * 86_400_000);
const auto = { autonomyLevel: "auto_within_limits" };

test("follow-ups wait seven and fourteen elapsed days respectively, stay on thread and enforce the cap", async () => {
  const f = fixture(auto, [prospect("first")]);
  const { actions: [pitch] } = await f.agent.tick(artistId, { now });
  for (const [days, expected] of [[6, 0], [7, 1], [7, 0], [14, 0], [20, 0], [21, 1], [40, 0]]) {
    assert.equal((await f.agent.followUps(artistId, { now: afterDays(days) })).actions.length, expected);
  }
  assert.deepEqual(f.rows.slice(1).map(({ idempotencyKey, providerThreadId, status }) => [idempotencyKey, providerThreadId, status]),
    [1, 2].map((n) => [`follow_up:first:${n}`, pitch.providerThreadId, "sent"]));
  assert.match(f.rows[1].body, /following up on our booking inquiry/);
  assert.match(f.rows[1].body, /Open dates we can offer/);
  assert.equal(f.mailbox.realProviderCalls, 0);
});

test("a run reads availability once for both follow-ups and first pitches", async () => {
  const leads = [prospect("first")];
  const f = fixture({}, leads);
  await f.agent.tick(artistId, { now });
  leads.push(prospect("second"));
  let reads = 0;
  const readSettings = f.db.managerSettings.findUnique;
  f.db.managerSettings.findUnique = (query) => {
    reads++;
    return readSettings(query);
  };
  const { counts, failedSteps } = await f.agent.run(artistId, { now: afterDays(7) });
  assert.deepEqual(failedSteps, []);
  assert.equal(counts.followUps, 1);
  assert.equal(counts.pitches, 1);
  assert.equal(reads, 1);
});

test("due follow-ups respect draft mode, quiet hours, daily cap, the kill switch and permanent suppression", async () => {
  const f = fixture(auto, [prospect("first"), prospect("second")]);
  await f.agent.tick(artistId, { now });
  const due = afterDays(7);
  f.settings.killSwitchEngaged = true;
  assert.deepEqual((await f.agent.followUps(artistId, { now: due })).actions, []);
  Object.assign(f.settings, { killSwitchEngaged: false, dailySendCap: 1 });
  f.db.documentTemplate.findFirst = async () => ({ bodyTemplate: "Subject: Checking in\nHello {{prospectName}}" });
  const capped = (await f.agent.followUps(artistId, { now: due })).actions;
  assert.deepEqual(capped.map(({ status, reasons }) => [status, reasons]), [["sent", []], ["approval_requested", ["daily_cap"]]]);
  assert.equal(f.approvals[0].payload.campaign.deliveryMode, "draft_only");
  assert.equal(capped[0].subject, "Checking in");
  assert.equal((await f.agent.followUps(artistId, { now: afterDays(21) })).actions.length, 1);
  f.db.bookingCampaignDelivery.findFirst = async ({ where }) =>
    where.recipientId === capped[1].recipientId && where.artistId === artistId ? { updatedAt: afterDays(8) } : null;
  assert.equal((await f.agent.followUps(artistId, { now: afterDays(22) })).actions[0].idempotencyKey, "follow_up:second:2");

  const quiet = fixture(auto, [prospect("first")]);
  await quiet.agent.tick(artistId, { now });
  assert.deepEqual((await quiet.agent.followUps(artistId, { now: new Date("2031-06-10T01:00:00Z") })).actions[0].reasons, ["quiet_hours"]);
  assert.equal(quiet.mailbox.messagesFor("first@example.com").length, 1);

  const draft = fixture({}, [prospect("first"), prospect("second")]);
  await draft.agent.tick(artistId, { now });
  draft.optOuts.push({ kind: "email", value: "second@example.com" });
  const [first] = (await draft.agent.followUps(artistId, { now: due })).actions;
  assert.equal(first.status, "drafted");
  draft.optOuts.pop();
  draft.audit.push({ artistId, action: "opt_out_added", createdAt: due, metadata: { kind: "email", value: "second@example.com" } });
  assert.deepEqual((await draft.agent.followUps(artistId, { now: afterDays(8) })).actions, []);
});

test("discovery → human qualification → mock run → follow-up → replies, with band isolation", async () => {
  const f = fixture(auto, [], [new MockVenueDiscoverySource()]);
  f.venues.push(
    { artistId, id: "example-crm", name: "  example HALL ", city: profile.homeCity, notes: "Website: https://www.example.com/",
      contacts: [{ email: "private@example.com" }] },
    { artistId: "example-other-band", id: "example-foreign-venue", name: "Example Foreign Hall", city: profile.homeCity, contacts: [] });
  assert.deepEqual(await f.agent.discover(artistId, { now }), { created: 1, updated: 0, failedSources: 0, ambiguous: 0 });
  const [lead] = f.prospects;
  assert.equal(lead.venueId, "example-crm");
  assert.equal(lead.status, "discovered");
  assert.equal(lead.sourceMetadata.publicBookingEmail, "booking@example.com");
  assert.equal(lead.sourceMetadata.discoverySources.mock_venue_discovery.sourceUrl, "https://example.com/shows");
  assert.ok(!JSON.stringify(lead).includes("private@example.com"));
  assert.ok(lead.sourceMetadata.likelyOpenDates.includes("2031-06-09"));
  assert.equal((await f.agent.discover(artistId, { now })).created, 0);
  assert.equal((await f.agent.run(artistId, { now }, actor)).counts.pitches, 0);
  Object.assign(lead, { status: "qualified", contact: { artistId, id: "example-booker", email: "booking@example.com" } });
  const runs = await Promise.all([f.agent.run(artistId, { now }, actor), f.agent.run(artistId, { now }, actor)]);
  assert.equal(runs[0].counts.pitches, 1);
  assert.deepEqual(runs[1], { skipped: "already_running" });
  assert.equal((await f.agent.run(artistId, { now: afterDays(7) })).counts.followUps, 1);
  f.mailbox.scriptReply("booking@example.com", { kind: "opt_out" });
  f.agent.negotiate = async () => { throw new Error("Example negotiation failure"); };
  const result = await f.agent.run(artistId, { now: afterDays(21) });
  assert.equal(result.counts.ingested, 1);
  assert.equal(result.counts.followUps, 0);
  assert.deepEqual(result.failedSteps, ["negotiate"]);
  assert.equal(f.optOuts[0].source, "reply");
  assert.equal(f.audit.filter(({ action }) => action === "run_completed").length, 4);
  assert.equal(f.mailbox.realProviderCalls, 0);
  for (const method of ["run", "discover"]) {
    await assert.rejects(f.controller[method]({ ...actor, id: "example-viewer" }, {}, artistId), { status: 403 });
    await assert.rejects(f.controller[method](actor, {}, "example-other-band"), { status: 403 });
  }
});

test("an ordinary reply also stops follow-ups even when a foreign band has the same venue key", async () => {
  const f = fixture(auto, [prospect("first")]);
  await f.agent.tick(artistId, { now });
  f.replies.push({ artistId: "example-other-band", threadId: f.rows[0].providerThreadId, actionId: f.rows[0].id });
  assert.equal((await f.agent.followUps(artistId, { now: afterDays(7) })).actions.length, 1);
  f.mailbox.scriptReply("first@example.com", { kind: "unknown" });
  await f.agent.ingestReplies(artistId, { now: afterDays(8) });
  assert.equal((await f.agent.followUps(artistId, { now: afterDays(21) })).actions.length, 0);
});

test("the loop records opt-outs on readable threads when another thread fails", async () => {
  const f = fixture(auto);
  const { actions: [first] } = await f.agent.tick(artistId, { now });
  const getThread = f.mailbox.getTrackedThread;
  f.mailbox.getTrackedThread = async (thread) => {
    if (thread === first.providerThreadId) throw new Error("Example thread failure");
    return getThread(thread);
  };
  f.mailbox.scriptReply("second@example.com", { kind: "opt_out" });
  const { counts, inboxComplete } = await f.agent.run(artistId, { now: afterDays(7) });
  assert.equal(inboxComplete, false);
  assert.deepEqual([counts.failedThreads, counts.ingested, counts.followUps], [1, 1, 0]);
  assert.equal(f.optOuts[0].value, "second@example.com");
});

test("discovery merges website and booking email identities and infers only unlisted, non-blackout days", async () => {
  const dateWindow = { start: "2031-06-03", end: "2031-06-30" };
  const recentShows = ["2031-05-26", "2031-06-09", "2031-05-19", "invalid"];
  assert.deepEqual(inferLikelyOpenDates({ today: "2031-06-02", dateWindow, recentShows,
    blackoutDates: ["2031-06-16..2031-06-25"] }), ["2031-06-30"]);
  const mock = new MockVenueDiscoverySource();
  const [hall] = await mock.search({ market: { city: profile.homeCity }, today: "2031-06-02" });
  const tm = new TicketmasterVenueDiscoverySource({ mode: "mock", searchMarket: async () => ({
    venues: [{ id: "example-id", name: "example hall", city: profile.homeCity, url: "https://example.com/listing" }],
    events: [{ name: "Rad Dad w/ Bad Genes", venueName: "Example Hall", city: profile.homeCity, startAt: "2031-05-26T19:00:00Z" }]
  }) });
  const aliases = { id: "example_public_data", mode: "mock", search: async () => [
    { ...hall, ref: "domain", name: "Example Alias", website: "https://www.example.com/schedule", publicBookingEmail: null },
    { ...hall, ref: "email", name: "Example Second Alias", website: null }
  ] };
  const f = fixture({}, [], [mock, tm, aliases]);
  assert.equal((await f.agent.discover(artistId, { now })).created, 1);
  assert.equal(f.prospects.length, 1);
  assert.equal(f.prospects[0].sourceMetadata.discoverySources.ticketmaster.sourceUrl, "https://example.com/listing");
  assert.deepEqual(f.prospects[0].sourceMetadata.discoverySources.ticketmaster.recentShows, ["2031-05-26"]);
  assert.deepEqual(f.prospects[0].sourceMetadata.discoverySources.ticketmaster.recentActs, ["Rad Dad w/ Bad Genes"]);
  assert.deepEqual(f.prospects[0].sourceMetadata.discoverySources.mock_venue_discovery.recentActs, ["Bad Genes", "Low Fi"]);
});

test("periodic jobs are opt-in, unique per band, removed on changes, and recheck settings at start", async () => {
  const env = validateEnv({ DATABASE_URL: "example", REDIS_URL: "example", SESSION_SECRET: "example-fixture" });
  assert.equal(env.BOOKING_AGENT_SCHEDULER_ENABLED, false);
  const f = fixture();
  const queue = new StoryboardQueueService({ get: (key) => env[key] });
  const jobs = new Map();
  queue.queue = {
    upsertJobScheduler: async (key, interval, template) => jobs.set(key, { interval, template }),
    removeJobScheduler: async (key) => jobs.delete(key)
  };
  const scheduler = new BookingAgentScheduler(queue, f.prisma, f.agent);
  await scheduler.sync(artistId);
  assert.equal(jobs.size, 0);
  assert.equal(await queue.runScheduledBookingAgent(artistId), undefined);
  env.BOOKING_AGENT_SCHEDULER_ENABLED = true;
  await scheduler.sync(artistId);
  await scheduler.sync(artistId);
  assert.equal(jobs.size, 1);
  assert.equal([...jobs.values()][0].template.data.artistId, artistId);
  for (const [field, value, reason] of [["killSwitchEngaged", true, "kill_switch"], ["enabled", false, "disabled"]]) {
    const prior = f.settings[field];
    f.settings[field] = value;
    assert.deepEqual(await queue.runScheduledBookingAgent(artistId), { skipped: reason });
    await scheduler.sync(artistId);
    assert.equal(jobs.size, 0);
    f.settings[field] = prior;
    await scheduler.sync(artistId);
  }
  assert.equal(f.audit.length, 0);
});

test("startup clears a Dev login booking-agent schedule instead of re-arming it", async () => {
  const env = validateEnv({ DATABASE_URL: "example", REDIS_URL: "example", SESSION_SECRET: "example-fixture" });
  env.BOOKING_AGENT_SCHEDULER_ENABLED = true;
  const jobs = new Map();
  const devKey = "booking-agent-run-dev-band";
  const realKey = "booking-agent-run-real-band";
  jobs.set(devKey, { key: devKey, template: { data: { artistId: "dev-band", originatedFromDevLogin: true, jobPayloadVersion: 1 } } });
  jobs.set(realKey, { key: realKey, template: { data: { artistId: "real-band", originatedFromDevLogin: false, jobPayloadVersion: 1 } } });
  const queue = new StoryboardQueueService({ get: (key) => env[key] });
  queue.queue = {
    getJobSchedulers: async () => [...jobs.values()],
    upsertJobScheduler: async (key, interval, template) => jobs.set(key, { key, interval, template }),
    removeJobScheduler: async (key) => jobs.delete(key)
  };
  const prisma = {
    client: {
      bookingAgentSettings: { findMany: async () => [{ artistId: "dev-band" }, { artistId: "real-band" }] },
      $transaction: async (fn) => fn({ $queryRaw: async () => [] })
    }
  };
  const scheduler = new BookingAgentScheduler(queue, prisma, { settings: async () => ({ enabled: true, killSwitchEngaged: false }) });
  await scheduler.reconcile();
  assert.equal(jobs.has(devKey), false);
  assert.equal(jobs.get(realKey).template.data.artistId, "real-band");
  assert.equal(jobs.get(realKey).template.data.originatedFromDevLogin, false);
});

test("reply matching prefers one provider thread, then one RFC message ID", () => {
  const first = { providerThreadId: "example-thread", rfcMessageId: "<first@example.com>" };
  const second = { providerThreadId: "example-other-thread", rfcMessageId: "<second@example.com>" };
  assert.equal(matchReplyToAction({ threadId: first.providerThreadId, inReplyTo: second.rfcMessageId }, [first, second]), first);
  assert.equal(matchReplyToAction({ inReplyTo: " FIRST@example.com " }, [first, second]), first);
  assert.equal(matchReplyToAction({ references: "<old@example.com> <second@example.com>" }, [first, second]), second);
  assert.equal(matchReplyToAction({ references: [first.rfcMessageId, second.rfcMessageId] }, [first, second]), null);
  assert.equal(matchReplyToAction({ threadId: first.providerThreadId }, [first, { ...first }]), null);
  assert.equal(matchReplyToAction({}, [first]), null);
});

test("ingest finds a split thread by headers only within the resolved artist", async () => {
  const f = fixture(auto, [prospect("first")]);
  const { actions: [first] } = await f.agent.tick(artistId, { now });
  f.rows.push({ ...first, id: "foreign", artistId: "example-other-band",
    providerThreadId: "example-foreign-thread", rfcMessageId: "<foreign@example.com>" });
  f.mailbox.scriptReply(first.providerThreadId, { kind: "unknown", threadId: "example-split", inReplyTo: "<foreign@example.com>" });
  assert.equal((await f.agent.ingestReplies(artistId, { now })).created, 0);
  f.mailbox.scriptReply(first.providerThreadId, { kind: "unknown", threadId: "example-split", references: first.rfcMessageId });
  const { replies: [reply] } = await f.agent.ingestReplies(artistId, { now });
  assert.equal(reply.actionId, first.id);
  assert.equal(reply.threadId, "example-split");
});

test("a hard bounce suppresses only the matched target email and stops first pitches and follow-ups", async () => {
  const f = fixture(auto, [prospect("first")]);
  const { actions: [first] } = await f.agent.tick(artistId, { now });
  f.mailbox.scriptReply(first.providerThreadId, { kind: "unknown", fromEmail: "mailer-daemon@example.com",
    subject: "Undeliverable", body: "550 5.1.1 User unknown" });
  const { replies: [bounce] } = await f.agent.ingestReplies(artistId, { now });
  assert.equal(bounce.classification, "bounce_hard");
  assert.equal(f.rows[0].status, "bounced");
  assert.equal(f.audit.some(({ action }) => action === "hard_bounce"), true);
  assert.deepEqual(f.optOuts.map(({ kind, value, source }) => [kind, value, source]), [["email", "first@example.com", "bounce"]]);
  assert.equal((await f.agent.followUps(artistId, { now: afterDays(7) })).actions.length, 0);
  // Prove the suppression still blocks a pitch after its original action is gone.
  f.rows.length = 0;
  f.prospects.push(prospect("alias", { contact: { ...f.prospects[0].contact } }), prospect("other"));
  assert.deepEqual((await f.agent.tick(artistId, { now: afterDays(7) })).actions.map(({ targetEmail }) => targetEmail), ["other@example.com"]);
});

test("automated replies postpone but do not stop sequences, while soft bounces and empty replies preserve cadence", async () => {
  for (const [script, kind, due] of [
    [{ kind: "out_of_office" }, "out_of_office", 9],
    [{ kind: "needs_info", headers: { "auto-submitted": "auto-replied" } }, "auto_reply", 9],
    [{ kind: "unknown", subject: "Delivery Status Notification", body: "452 4.2.2 Mailbox full" }, "bounce_soft", 7],
    [{ kind: "unknown", body: "> old message" }, "unknown_empty", 7]
  ]) {
    const f = fixture(auto, [prospect("first")]);
    const { actions: [first] } = await f.agent.tick(artistId, { now });
    f.setReceivedAt(afterDays(6));
    f.mailbox.scriptReply(first.providerThreadId, script);
    const { replies: [reply] } = await f.agent.ingestReplies(artistId, { now: afterDays(6) });
    assert.equal(reply.classification, kind);
    assert.equal(reply.status, "ignored");
    assert.equal(f.optOuts.length + f.tasks.length, 0);
    assert.equal(f.rows.length, 1);
    assert.equal((await f.agent.followUps(artistId, { now: afterDays(due - 1) })).actions.length, 0);
    assert.equal((await f.agent.followUps(artistId, { now: afterDays(due) })).actions.length, 1);
  }
});

test("an uncertain send reserves the daily cap and a later tick never resends it", async () => {
  const f = fixture({ ...auto, dailySendCap: 1 }, [prospect("first")]);
  let calls = 0;
  f.mailbox.sendMessage = async () => {
    calls++;
    throw Object.assign(new Error("Example connection reset"), { code: "ECONNRESET" });
  };
  const { actions: [first] } = await f.agent.tick(artistId, { now });
  assert.equal(first.status, "send_uncertain");
  f.prospects.push(prospect("second"));
  assert.equal((await f.agent.tick(artistId, { now })).actions.length, 0);
  f.prospects.pop();
  assert.equal((await f.agent.tick(artistId, { now: afterDays(1) })).actions.length, 0);
  assert.equal(calls, 1);
});

test("definitive send failures release a pitch for at most three attempts", async () => {
  const f = fixture(auto, [prospect("first")]);
  let calls = 0;
  f.mailbox.sendMessage = async () => {
    calls++;
    throw Object.assign(new Error("Example connection refused"), { code: "ECONNREFUSED" });
  };
  for (const status of ["blocked", "blocked", "send_failed"]) {
    assert.equal((await f.agent.tick(artistId, { now })).actions[0].status, status);
  }
  assert.equal((await f.agent.tick(artistId, { now })).actions.length, 0);
  assert.equal(calls, 3);
});

test("an uncertain answer commits before the run stops on its inbox failure", async () => {
  const f = fixture(auto, [prospect("first")]);
  const { actions: [pitch] } = await f.agent.tick(artistId, { now });
  f.prospects.push(prospect("second"));
  f.mailbox.scriptReply(pitch.providerThreadId, { kind: "needs_info" });
  let calls = 0;
  f.mailbox.sendMessage = async () => {
    calls++;
    throw Object.assign(new Error("Example timeout"), { code: "ETIMEDOUT" });
  };
  const { counts, inboxComplete } = await f.agent.run(artistId, { now });
  assert.equal(inboxComplete, false);
  assert.deepEqual([counts.failedReplies, counts.pitches], [1, 0]);
  assert.equal(f.rows[1].status, "send_uncertain");
  assert.equal((await f.agent.ingestReplies(artistId, { now })).created, 0);
  assert.equal(calls, 1);
});

const { scoreAutomationCandidate, evaluateAutomationDecision, defaultBandAutomationSettings } = require("@storyboard/shared");

/** Band automation dial stub: the real shared evaluator, an in-memory daily count, no quiet window. */
function bandAutomation(patch = {}) {
  const runs = [];
  const state = { settings: { ...defaultBandAutomationSettings, quietHoursStart: 0, quietHoursEnd: 0, ...patch } };
  return {
    runs, state,
    async recordHeld() {},
    async decide(_artistId, channel, flags, at, [candidate]) {
      const score = scoreAutomationCandidate({ channel, ...candidate });
      const todayAutoCount = runs.filter((run) => run.channel === channel).length + (state.priorRuns ?? 0);
      return { score, ...evaluateAutomationDecision({ ...score, settings: state.settings, channel, todayAutoCount, now: at, flags }),
        settings: state.settings, todayAutoCount, ruleOwnerId: actor.id };
    },
    async recordAuto(_db, id, channel, metadata, ruleOwnerId) {
      runs.push({ artistId: id, channel, metadata, ruleOwnerId });
    }
  };
}

async function bookingReplyUnderDial(dial, { autonomyLevel = "approve_each", kind = "needs_info", body, setup } = {}) {
  const automation = bandAutomation(dial);
  setup?.(automation);
  const f = fixture({ autonomyLevel: "auto_within_limits" }, [prospect("first")], [], {}, automation);
  const { actions: [pitch] } = await f.agent.tick(artistId, { now });
  Object.assign(f.settings, { autonomyLevel });
  f.mailbox.scriptReply(pitch.providerThreadId, { kind, subject: `Re: ${pitch.subject}`, ...(body ? { body } : {}) });
  const { replies: [reply] } = await f.agent.ingestReplies(artistId, { now });
  const answers = f.mailbox.messagesFor(pitch.targetEmail).slice(1);
  return { f, automation, reply, sent: answers.filter((message) => message.kind === "send").length,
    drafted: answers.filter((message) => message.kind === "draft").length };
}

test("controlled automation: booking replies default to Approve first, even when the agent allows auto", async () => {
  const { reply, sent, automation, f } = await bookingReplyUnderDial({}, { autonomyLevel: "auto_within_limits" });
  assert.equal(reply.status, "approval_requested");
  assert.equal(sent, 0);
  assert.equal(automation.runs.length, 0);
  assert.equal(f.approvals.length, 1);
  assert.equal(f.mailbox.realProviderCalls, 0);
});

test("controlled automation: Auto within rules sends a routine booking reply and records the run", async () => {
  const { reply, sent, automation, f } = await bookingReplyUnderDial({ bookingEmailRepliesLevel: "AUTO_WITHIN_RULES" });
  assert.equal(reply.status, "auto_answered");
  assert.equal(sent, 1);
  assert.equal(f.approvals.length, 0);
  assert.deepEqual(automation.runs.map(({ channel, ruleOwnerId }) => [channel, ruleOwnerId]), [["booking_email_replies", actor.id]]);
  assert.equal(automation.runs[0].metadata.adapterMode, "mock");
  assert.match(automation.runs[0].metadata.summary, /^Auto replied to •••@example\.com/);
  assert.equal(f.rows.at(-1).reasons.includes("auto_within_rules"), true);
  assert.equal(f.mailbox.realProviderCalls, 0);
});

test("controlled automation: Pause all, the daily cap, and Draft only hold booking replies", async () => {
  const auto = { bookingEmailRepliesLevel: "AUTO_WITHIN_RULES" };
  for (const [dial, setup, status, reason] of [
    [{ ...auto, pausedAll: true }, undefined, "approval_requested", "automation_automation_paused"],
    [{ ...auto, bookingEmailDailyCap: 1 }, (automation) => { automation.state.priorRuns = 1; }, "approval_requested", "automation_daily_cap_reached"],
    [{ bookingEmailRepliesLevel: "DRAFT_ONLY" }, undefined, "answer_drafted", "draft_only"]
  ]) {
    const { reply, sent, drafted, automation, f } = await bookingReplyUnderDial(dial, { setup, autonomyLevel: "auto_within_limits" });
    assert.equal(reply.status, status, reason);
    assert.equal(sent, 0, reason);
    assert.equal(automation.runs.length, 0, reason);
    assert.ok(f.rows.at(-1).reasons.includes(reason), `${reason} in ${f.rows.at(-1).reasons}`);
    if (status === "answer_drafted") assert.equal(drafted, 1);
  }
});

test("controlled automation: money questions and opt-outs always hold under Auto within rules", async () => {
  const auto = { bookingEmailRepliesLevel: "AUTO_WITHIN_RULES" };
  const money = await bookingReplyUnderDial(auto, { body: "Could you share a live video? What is your fee?" });
  assert.equal(money.reply.status, "escalated");
  assert.equal(money.reply.escalationReason, "money_or_contract");
  assert.equal(money.sent, 0);
  assert.equal(money.automation.runs.length, 0);
  const optOut = await bookingReplyUnderDial(auto, { kind: "opt_out" });
  assert.equal(optOut.reply.status, "opted_out");
  assert.equal(optOut.sent, 0);
  assert.equal(optOut.automation.runs.length, 0);
});
