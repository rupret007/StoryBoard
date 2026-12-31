import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { MarketPitchDeskService } = require("../dist/manager/market-pitch-desk.service.js");
const { AskStoryBoardService } = require("../dist/manager/ask-storyboard.service.js");

const WRITES = /create|update|delete|upsert|executeRaw|queryRaw/;

function client(fixtures) {
  const writes = [];
  const reads = [];
  const proxy = new Proxy({}, {
    get(_target, model) {
      if (model === "$transaction") return async (fn) => fn(proxy);
      return new Proxy({}, {
        get(_model, method) {
          return async (args) => {
            const name = `${String(model)}.${String(method)}`;
            if (WRITES.test(String(method))) {
              writes.push(name);
              throw new Error(`read path wrote ${name}`);
            }
            reads.push({ name, args });
            return fixtures(String(model), String(method), args);
          };
        }
      });
    }
  });
  return { client: proxy, writes, reads };
}

function prospect(patch = {}) {
  return {
    id: "room-1",
    artistId: "band-a",
    name: "Example Room",
    city: "Example City",
    region: "EX",
    status: "qualified",
    venueId: "venue-1",
    marketSprintId: "sprint-1",
    updatedAt: new Date("2026-06-01T12:00:00.000Z"),
    venue: { artistId: "band-a", doNotContact: false },
    contact: { artistId: "band-a", email: "booker@example.test" },
    opportunity: null,
    campaignRecipients: [],
    ...patch
  };
}

function sprint() {
  return {
    id: "sprint-1",
    name: "Example City push",
    city: "Example City",
    region: "EX",
    targetDateWindowStart: new Date("2026-06-01T00:00:00.000Z"),
    targetDateWindowEnd: new Date("2026-08-31T00:00:00.000Z")
  };
}

function fixturesFor(rows, { role = "member", memberId = "member-a", zone = "America/Chicago", gmail = null } = {}) {
  return (model, method) => {
    if (model === "artistMembership" && method === "findUnique") return { role };
    if (model === "bandMember" && method === "findFirst") return memberId ? { id: memberId } : null;
    if (model === "bookingAgentSettings" && method === "findUnique") return { timeZone: zone };
    if (model === "bookingMarketSprint" && method === "findFirst") return sprint();
    if (model === "artistBookingProfile" && method === "findUnique") return null;
    if (model === "integrationConnection" && method === "findUnique") return gmail;
    if (model === "personalGoogleConnection" && method === "findUnique") return null;
    if (model === "bookingProspect" && method === "findMany") return rows;
    if (method === "findMany") return [];
    return null;
  };
}

test("the read path does not write and drops another workspace", async () => {
  const { client: db, writes, reads } = client(fixturesFor([
    prospect(),
    prospect({ id: "secret-1", artistId: "band-b", name: "Secret Other Band Hall", contact: { artistId: "band-b", email: "secret@other.test" }, venueId: "venue-secret", marketSprintId: null })
  ], { gmail: { status: "active", accountLabel: "band@example.test" } }));
  const service = new MarketPitchDeskService({ client: db });
  const desk = await service.read("band-a", "operator-a", new Date("2026-06-15T16:00:00.000Z"));
  assert.deepEqual(writes, []);
  assert.equal(desk.externalWrites, false);
  assert.equal(desk.venues.length, 1);
  assert.equal(desk.venues[0].recordId, "room-1");
  assert.equal(desk.venues[0].bucket, "ready_for_review");
  assert.equal(desk.venues[0].href, "/booking?tab=venues#prospect-room-1");
  assert.doesNotMatch(desk.brief, /Secret Other Band Hall|band-b|secret@other/);
  const prospectRead = reads.find((row) => row.name === "bookingProspect.findMany");
  assert.equal(prospectRead.args.where.artistId, "band-a");
  assert.equal(reads.some((row) => row.name === "artistMembership.findMany"), false);
});

test("a band-local day before the follow-up calendar day is not due", async () => {
  const sent = prospect({
    campaignRecipients: [{
      id: "recipient-1",
      status: "sent",
      followUpDueAt: new Date("2026-06-15T12:00:00.000Z"),
      followUpCount: 0,
      manualSendReportedAt: null,
      updatedAt: new Date("2026-06-01T18:00:00.000Z"),
      contact: { artistId: "band-a", email: "booker@example.test" },
      opportunity: null,
      campaign: { id: "push", artistId: "band-a", status: "active", marketSprintId: "sprint-1" },
      replies: [],
      deliveries: [sentDelivery("recipient-1", new Date("2026-06-01T18:00:00.000Z"))]
    }]
  });
  const { client: db, writes } = client(fixturesFor([sent], { gmail: { status: "active", accountLabel: "band@example.test" } }));
  const desk = await new MarketPitchDeskService({ client: db }).read("band-a", "operator-a", new Date("2026-06-15T02:30:00.000Z"));
  assert.deepEqual(writes, []);
  assert.equal(desk.scope.bandLocalDay, "2026-06-14");
  assert.equal(desk.venues[0].bucket, "awaiting_reply");
  assert.notEqual(desk.venues[0].bucket, "follow_up_due");
});

test("a disconnected sender is not a green light, and an unlinked account lists no rooms", async () => {
  const { client: connectedDb, writes } = client(fixturesFor([prospect()], { gmail: null }));
  const blocked = await new MarketPitchDeskService({ client: connectedDb }).read("band-a", "operator-a", new Date("2026-06-15T16:00:00.000Z"));
  assert.equal(blocked.venues[0].bucket, "blocked");
  assert.match(blocked.venues[0].reason, /disconnected/i);
  assert.deepEqual(writes, []);

  const { client: unlinkedDb, reads } = client(fixturesFor([prospect()], { memberId: null }));
  const empty = await new MarketPitchDeskService({ client: unlinkedDb }).read("band-a", "operator-a", new Date("2026-06-15T16:00:00.000Z"));
  assert.equal(empty.state, "unlinked_member");
  assert.equal(empty.venues.length, 0);
  assert.equal(reads.some((row) => row.name === "bookingProspect.findMany"), false);
});

test("asking the market question does not call a model", async () => {
  let models = 0;
  const desk = {
    read: async () => ({
      version: "market_pitch_desk_v1",
      externalWrites: false,
      brief: "Example Room is qualified. This read did not call a model, send mail, or write a calendar event.",
      venues: [{
        recordId: "room-1", venueName: "Example Room", href: "/booking?tab=venues#prospect-room-1",
        action: "Prepare a pitch for human review.", bucket: "ready_for_review", evidenceKind: "qualified_prospect"
      }],
      state: "ready", stateDetail: "Example City", counts: {}, scope: { market: { city: "Example City" } }, incomplete: false
    })
  };
  const service = new AskStoryBoardService(
    { client: { artist: { findUniqueOrThrow: async () => ({ name: "Example Band" }) } } },
    { log: async () => undefined },
    { answerRecordedQuestion: async () => { models += 1; throw new Error("model"); } },
    {},
    {},
    desk
  );
  const result = await service.ask(
    "band-a",
    { id: "operator-a", email: "owner@example.test" },
    "Who can we pitch in this market today, who needs a follow-up, and what is blocking the rest?"
  );
  assert.equal(models, 0);
  assert.equal(result.mode, "deterministic");
  assert.equal(result.proposal, null);
  assert.equal(result.citations[0].href, "/booking?tab=venues#prospect-room-1");
  assert.match(result.answer, /did not call a model/);
  assert.equal(result.marketPitch.city, "Example City");
  assert.equal(result.marketPitch.venues[0].href, result.citations[0].href);
});

test("a public reference distinguishes saved aliases without leaking a private link or calling it verified", async () => {
  const publicUrl = "https://musicbrainz.org/artist";
  for (const url of [publicUrl, publicUrl + "?key=private", "https://example.test/booking"]) {
    const prospects = [
      prospect({ id: "first", name: "A duplicate" }),
      prospect({ id: "last", name: "Z room", websiteUrl: url }),
      prospect({ id: "other", artistId: "band-b", name: "Another band", websiteUrl: "https://example.test/other" })
    ];
    for (const ordered of [prospects, [...prospects].reverse()]) {
      const { client: db, writes, reads } = client(fixturesFor(ordered, { gmail: { status: "active", accountLabel: "band@example.test" } }));
      const service = new MarketPitchDeskService({ client: db });
      const desk = await service.read("band-a", "operator-a", new Date("2026-06-15T16:00:00Z"));
      assert.equal(desk.venues.length, 1);
      const row = desk.venues[0];
      assert.equal(row.recordId, url === publicUrl ? "last" : "first");
      assert.equal(row.href, "/booking?tab=venues#prospect-" + row.recordId);
      assert.equal(row.evidenceDate, null);
      assert.doesNotMatch(JSON.stringify(desk), /https:|private|Another band|verified contact/i);
      assert.equal(reads.filter(read => read.name === "bookingProspect.findMany").length, 1);
      assert.deepEqual(writes, []);
    }
  }
});

test("two campaigns on a single prospect keep follow-up timing paired to the latest report", async () => {
  const row = (id, reported, due) => ({
    id, status: "sent", followUpDueAt: new Date(due), followUpCount: 0,
    manualSendReportedAt: new Date(reported), updatedAt: new Date(reported),
    contact: { artistId: "band-a", email: "booker@example.test" }, opportunity: null,
    campaign: { artistId: "band-a", status: "active", marketSprintId: "sprint-1" },
    replies: [], deliveries: []
  });
  const prior = row("old", "2026-06-10T14:00Z", "2026-06-12T14:00Z");
  const latest = row("new", "2026-06-14T21:00Z", "2026-06-21T14:00Z");
  for (const campaignRecipients of [[prior, latest], [latest, prior]]) {
    const { client: db, writes } = client(fixturesFor([prospect({ campaignRecipients })]));
    const desk = await new MarketPitchDeskService({ client: db }).read("band-a", "operator-a", new Date("2026-06-15T15:00Z"));
    assert.equal(desk.venues.length, 1);
    const [result] = desk.venues;
    assert.equal(result.bucket, "awaiting_reply");
    assert.equal(result.href, "/booking?tab=campaigns#campaign-recipient-new");
    assert.equal(result.evidenceDate, "2026-06-14");
    assert.match(result.reason, /2026-06-21/);
    assert.deepEqual(writes, []);
  }
});

test("two methods on one band day keep the time, recipient and evidence kind together", async () => {
  const at = time => new Date("2026-06-14T" + time + ":00Z");
  const recipient = {
    id: "manual", status: "sent", followUpDueAt: null, followUpCount: 0, updatedAt: at("14:00"),
    contact: { artistId: "band-a", email: "booker@example.test" }, opportunity: null,
    campaign: { artistId: "band-a", status: "active", marketSprintId: "sprint-1" },
    replies: [], deliveries: []
  };
  const provider = pitched("provider", "18");
  for (const [time, expected, label] of [["14:00", "provider", "provider_send"], ["20:00", "manual", "manual_report"]]) {
    const manual = { ...recipient, manualSendReportedAt: at(time) };
    for (const campaignRecipients of [[manual, provider], [provider, manual]]) {
      const { client: db } = client(fixturesFor([prospect({ campaignRecipients })], { gmail: bandGmail }));
      const desk = await new MarketPitchDeskService({ client: db }).read("band-a", "operator-a", new Date("2026-06-15T15:00Z"));
      const [action] = desk.venues;
      assert.equal(action.href, "/booking?tab=campaigns#campaign-recipient-" + expected);
      assert.equal(action.evidenceKind, label);
      assert.doesNotMatch(JSON.stringify(action), /T(?:14|18|20):00|lastSentAt/);
      assert.ok(action.states.includes("manual_report") && action.states.includes("provider_send"));
      assert.equal(action.bucket, "awaiting_reply");
    }
  }
});

for (const uncertain of [false, true]) {
  test("the latest " + (uncertain ? "uncertain" : "failed") + " attempt stays paired with its campaign", async () => {
    const attempt = (id, iso, unknown) => {
      const createdAt = new Date(iso);
      return {
        id, status: "ready", followUpDueAt: null, followUpCount: 0, manualSendReportedAt: null, updatedAt: createdAt,
        contact: { artistId: "band-a", email: "booker@example.test" }, opportunity: null,
        campaign: { artistId: "band-a", status: "active", marketSprintId: "sprint-1" },
        replies: [], deliveries: [{ status: unknown ? "pending" : "failed", sentAt: null, createdAt,
          approval: { id: "ap-" + id, artistId: "band-a", status: unknown ? "approved" : "executed",
            payload: {}, executionAttemptedAt: createdAt } }]
      };
    };
    const latest = attempt("current", "2026-06-14T22:00Z", uncertain);
    const old = attempt("prior", "2026-06-10T22:00Z", uncertain);
    old.updatedAt = new Date("2026-06-15T00:00Z");
    // The newest attempt was queued first. Provider attempt time wins over approval and queue order.
    latest.deliveries[0].attemptedAt = latest.deliveries[0].createdAt;
    latest.deliveries[0].createdAt = new Date("2026-06-09T22:00Z");
    latest.deliveries[0].approval.executionAttemptedAt = latest.deliveries[0].createdAt;
    const other = attempt("older-today", "2026-06-14T17:00Z", uncertain);
    const extra = uncertain ? [attempt("known", "2026-06-15T06:00Z", false)] : [];
    const alias = prospect({ id: "alias", name: "A duplicate", campaignRecipients: [other], websiteUrl: "https://musicbrainz.org/artist" });
    for (const campaignRecipients of [[old, latest, ...extra], [...extra, latest, old]]) {
      const venue = prospect({ campaignRecipients });
      for (const rows of [[venue], [venue, alias], [alias, venue]]) {
        const { client: db, writes } = client(fixturesFor(rows));
        const desk = await new MarketPitchDeskService({ client: db }).read("band-a", "operator-a", new Date("2026-06-15T15:00Z"));
        const [action] = desk.venues;
        assert.equal(action.bucket, "blocked");
        assert.equal(action.href, "/booking?tab=campaigns#campaign-recipient-current");
        assert.equal(action.venueName, venue.name);
        assert.equal(action.evidenceDate, "2026-06-14");
        assert.match(action.reason, uncertain ? /unconfirmed/ : /failed/);
        assert.doesNotMatch(JSON.stringify(desk), /T22:00|blockedAttemptAt/);
        assert.deepEqual(writes, []);
      }
    }
  });
}

const bandGmail = { status: "active", accountLabel: "band@example.test" };
const { googleMailboxId } = require("../dist/integrations/google-mailbox-identity.js");

function sentDelivery(id, time, mode = "real") {
  const providerMessageId = "secret-message-" + id;
  return {
    status: "sent", sentAt: time, attemptedAt: time, createdAt: time, providerMessageId,
    approval: {
      id: "ap-" + id, artistId: "band-a", status: "executed", actionType: "outbound_email_send_batch",
      executionAttemptedAt: time,
      payload: {
        campaign: { campaignId: "push", deliveryMode: "send_on_execution", recipients: [{ recipientId: id }] },
        drafts: [{ message: { to: "booker@example.test", subject: "secret-title", body: "secret-copy" } }],
        executionResult: {
          gmailMode: mode, gmailReplyTracking: mode === "real"
            ? { kind: "band", mailboxId: googleMailboxId(bandGmail.accountLabel) } : { kind: "untracked" },
          sent: [{ recipientId: id, status: "sent", messageId: providerMessageId }]
        }
      }
    }
  };
}

function pitched(id = "spring", hour = "14", mode = "real") {
  const time = new Date("2026-06-14T" + hour + ":00Z");
  return {
    id, status: "sent", updatedAt: time, followUpDueAt: null, followUpCount: 0, manualSendReportedAt: null,
    contact: { artistId: "band-a", email: "booker@example.test" }, opportunity: null, replies: [],
    campaign: { id: "push", artistId: "band-a", status: "active", marketSprintId: "sprint-1" },
    deliveries: [sentDelivery(id, time, mode)]
  };
}

async function reviewHistory(campaignRecipients, gmail = bandGmail) {
  const { client: db, writes } = client(fixturesFor([prospect({ campaignRecipients })], { gmail }));
  const desk = await new MarketPitchDeskService({ client: db }).read("band-a", "operator-a", new Date("2026-06-15T15:00Z"));
  assert.deepEqual(writes, []);
  assert.doesNotMatch(JSON.stringify(desk), /secret-|booker@|another@|executionResult|mailboxId/);
  assert.equal(desk.venues.length, 1);
  return desk.venues[0];
}

test("a simulation alone never claims a send or replaces another show's actual receipt", async () => {
  const spring = pitched();
  const summer = pitched("summer", "18", "mock");
  const simulation = await reviewHistory([summer]);
  assert.equal(simulation.bucket, "blocked");
  assert.equal(simulation.evidenceKind, "simulation");
  assert.match(simulation.reason, /simulation/i);
  assert.ok(!simulation.states.includes("provider_send"));
  for (const rows of [[spring, summer], [summer, spring]]) {
    const actual = await reviewHistory(rows);
    assert.equal(actual.evidenceKind, "provider_send");
    assert.equal(actual.bucket, "awaiting_reply");
    assert.match(actual.href, /-spring$/);
  }
});

test("missing or conflicting receipts require a mailbox check with no send claim", async () => {
  for (const change of [
    d => { d.approval.payload = {}; },
    d => { d.sentAt = null; },
    d => { d.approval.artistId = "band-b"; },
    d => { d.approval.actionType = "outbound_email_batch"; },
    d => { d.approval.status = "pending"; },
    d => { d.approval.payload.campaign.campaignId = "different"; },
    d => { d.providerMessageId = "other"; },
    d => { d.providerMessageId = null; },
    (_, res) => { res.gmailMode = "unknown"; },
    (_, res) => { res.sent = []; },
    (_, res) => { res.sent[0].recipientId = "another"; },
    (_, res) => { res.sent[0].status = "failed"; },
    (_, res) => { res.sent.push(res.sent[0]); },
    (_, res) => { res.sent.push({ ...res.sent[0], recipientId: "another" }); }
  ]) {
    const row = pitched();
    const [delivery] = row.deliveries;
    change(delivery, delivery.approval.payload.executionResult);
    const action = await reviewHistory([row]);
    assert.equal(action.bucket, "blocked", String(change));
    assert.equal(action.evidenceKind, "unconfirmed_send", String(change));
    assert.match(action.href, /-spring$/);
    assert.ok(!action.states.includes("provider_send"));
    assert.match(action.action, /check/i);
  }
});

test("a partially failed batch keeps the correct receipt and ignores other recipients' addresses", async () => {
  for (const followUp of [false, true]) {
    const spring = pitched();
    const { approval } = spring.deliveries[0];
    const p = approval.payload;
    approval.status = "failed";
    p.campaign.recipients.unshift({ recipientId: "elsewhere" });
    p.drafts.unshift({ message: { to: "another@example.test" } });
    p.executionResult.sent.unshift({ recipientId: "elsewhere", status: "unknown" });
    if (followUp) {
      p.followUp = { ...p.campaign, step: 1 };
      delete p.campaign;
    }
    const actual = await reviewHistory([spring]);
    assert.equal(actual.bucket, "awaiting_reply");
    assert.equal(actual.evidenceKind, "provider_send");
    p.drafts[1].message.to = "changed@example.test";
    assert.match((await reviewHistory([spring])).action, /review the contact/);
  }
});

test("an old or private sender cannot authorize a follow-up from today's band mailbox", async () => {
  for (const tracking of [{ kind: "manual" }, { kind: "band", mailboxId: "previous" }, null]) {
    const row = pitched();
    row.followUpDueAt = new Date("2026-06-14T12:00Z");
    row.deliveries[0].approval.payload.executionResult.gmailReplyTracking = tracking;
    const action = await reviewHistory([row]);
    assert.equal(action.bucket, "blocked");
    assert.equal(action.evidenceKind, "provider_send");
    assert.match(action.action, /original mailbox/i);
    assert.equal(action.sender, null);
  }
});

test("a newer draft with a message ID is not a send and a real reply takes priority", async () => {
  const spring = pitched();
  const draft = pitched("summer", "18");
  draft.status = draft.deliveries[0].status = "drafted";
  draft.deliveries[0].sentAt = null;
  draft.deliveries[0].approval.actionType = "outbound_email_batch";
  assert.equal((await reviewHistory([draft])).evidenceKind, "gmail_draft");
  assert.match((await reviewHistory([spring, draft])).href, /-spring$/);
  draft.replies.push({ id: "reply-a", receivedAt: new Date("2026-06-15T14:00Z") });
  assert.equal((await reviewHistory([spring, draft])).evidenceKind, "reply");
});

test("missing delivery timestamps stay undated instead of borrowing another pitch's date", async () => {
  const missing = pitched("no-receipt");
  missing.deliveries = [];
  const action = await reviewHistory([missing, pitched()]);
  assert.equal(action.evidenceDate, null);
  assert.equal(action.evidenceKind, "unconfirmed_send");
  assert.equal(action.bucket, "blocked");
  assert.match(action.href, /-no-receipt$/);
  const confirmed = await reviewHistory([pitched()]);
  assert.equal(confirmed.evidenceDate, "2026-06-14");
});

test("campaign list and detail return the same receipt label without exposing delivery data", async () => {
  const { BookingCampaignsService } = require("../dist/booking/booking-campaigns.service.js");
  const rows = [pitched(), pitched("test", "15", "mock"), pitched("unknown"), pitched("foreign")];
  for (const row of rows) row.deliveries[0].artistId = "band-a";
  rows[2].deliveries[0].providerMessageId = "mismatch";
  rows[3].deliveries[0].approval.artistId = "band-b";
  const campaign = { id: "push", artistId: "band-a", recipients: rows, approvalRequest: null };
  const { client: db, writes, reads } = client((model, method, args) => {
    assert.equal(model, "bookingCampaign");
    assert.equal(args.where.artistId, "band-a");
    return method === "findMany" ? [campaign] : campaign;
  });
  const service = new BookingCampaignsService({ client: db });
  for (const result of [...await service.list("band-a"), await service.get("band-a", "push")]) {
    assert.deepEqual(result.recipients.map(r => r.sendEvidence), ["verified", "simulation", "unconfirmed", "unconfirmed"]);
    assert.doesNotMatch(JSON.stringify(result), /deliveries|approvalRequest|executionResult|secret-|mailboxId/);
  }
  assert.equal(reads.length, 2);
  for (const { args } of reads) {
    const deliveries = args.include.recipients.include.deliveries;
    assert.equal(deliveries.where.artistId, "band-a");
    assert.ok(deliveries.take > 0 && deliveries.take <= 8);
  }
  assert.deepEqual(writes, []);
});

test("a new pitch prepared for review outranks a previous simulation for the same buyer", async () => {
  const simulation = pitched("test", "11", "mock");
  const ready = { ...pitched("fall", "17"), status: "ready", deliveries: [] };
  for (const rows of [[simulation, ready], [ready, simulation]]) {
    const action = await reviewHistory(rows);
    assert.equal(action.bucket, "ready_for_review");
    assert.equal(action.evidenceKind, "prepared_pitch");
    assert.match(action.href, /-fall$/);
    assert.ok(action.states.includes("simulation"));
    assert.ok(!action.states.includes("provider_send"));
  }
});

test("both scheduled drafts leave all eight sent receipts available for campaign verification", async () => {
  const { BookingCampaignsService } = require("../dist/booking/booking-campaigns.service.js");
  const row = pitched();
  const artistId = "band-a";
  const sent = Array.from({ length: 8 }, () => ({ ...sentDelivery(row.id, row.updatedAt), artistId }));
  sent[7].providerMessageId = "mismatch";
  const history = [2, 1].map(step => ({
    createdAt: new Date(`2026-06-${step === 1 ? "21" : "28"}T14:00Z`),
    approval: { sourceKey: `campaign_follow_up_schedule:${row.id}:${step}`, status: step === 1 ? "executed" : "pending" }
  }));
  const { client: db, reads } = client((model, method, args) => {
    if (model === "bookingCampaign") {
      const { deliveries } = args.include.recipients.include;
      assert.deepEqual(deliveries.where, { artistId, status: "sent" });
      assert.equal(deliveries.take, 8);
      const campaign = { artistId, id: "push", approvalRequest: null,
        recipients: [{ ...row, deliveries: sent, _count: { deliveries: 2 } }] };
      return method === "findMany" ? [campaign] : campaign;
    }
    assert.equal(model, "bookingCampaignRecipient");
    assert.equal(args.where.campaign.artistId, artistId);
    const { deliveries } = args.select;
    assert.equal(deliveries.take, 2);
    assert.equal(deliveries.where.artistId, artistId);
    assert.equal(deliveries.where.approval.artistId, artistId);
    assert.deepEqual(deliveries.select.approval.select, { sourceKey: true, status: true });
    return [{ id: row.id, deliveries: history }];
  });
  const service = new BookingCampaignsService({ client: db });
  for (const result of [...await service.list(artistId), await service.get(artistId, "push")]) {
    assert.equal(result.recipients[0].sendEvidence, "unconfirmed");
    assert.deepEqual(result.recipients[0].followUpHistory, [
      { step: 1, preparedAt: history[1].createdAt, status: "executed" },
      { step: 2, preparedAt: history[0].createdAt, status: "pending" }
    ]);
    assert.doesNotMatch(JSON.stringify(result), /_count|deliveries|sourceKey|secret-|executionResult/);
  }
  assert.equal(reads.length, 4);
});

test("a named pitch city never gets another market’s venue list, even on repeat", async (t) => {
  const desk = {
    scope: { market: { city: "Madison", region: "WI", sprintId: "push" } },
    state: "ready", stateDetail: "Madison weekend", brief: "Call Blue Sparrow.",
    venues: [{ recordId: "blue", venueName: "Blue Sparrow", href: "/booking#blue" }]
  };
  const service = new AskStoryBoardService(
    { client: { artist: { findUniqueOrThrow: async () => ({ name: "River Crossing" }) } } },
    { log: async () => {} }, {}, {}, {}, { read: async () => desk }
  );
  const ask = question => service.ask("band", { id: "member" }, question);
  for (const question of [
    "Who should we pitch in Madison?", "Who should we pitch in MADISON, WI today?",
    "Who should we pitch in this market?", "In Madison, WI, who should we pitch?",
    "Who should we pitch tomorrow in Madison?"
  ]) {
    assert.equal((await ask(question)).marketPitch.venues[0].venueName, "Blue Sparrow");
  }
  async function checkMismatch(question, city) {
    const result = await ask(question);
    assert.equal(result.marketPitch, undefined);
    assert.doesNotMatch(JSON.stringify(result), /Blue Sparrow|#blue/);
    assert.match(result.answer, /active booking push.*Madison/i);
    assert.ok(result.answer.includes(city));
    assert.match(result.answer, /start.*active.*ask again/i);
    assert.equal(result.citations[0].href, "/booking?tab=venues#market-sprints");
  }
  for (const city of ["Milwaukee", "Milwaukee", "Green Bay"]) {
    await checkMismatch("Who should we pitch in " + city + "?", city);
  }
  for (const question of ["In Milwaukee, who should we pitch?", "Who should we pitch tomorrow in Milwaukee?"]) {
    await t.test(question, () => checkMismatch(question, "Milwaukee"));
  }
});
