import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { SOCIAL_INBOX_APPROVAL_ACTION, SOCIAL_INBOX_FETCH_CAP } from "@storyboard/shared";

const require = createRequire(import.meta.url);
const { Test } = require("@nestjs/testing");
const { FastifyAdapter } = require("@nestjs/platform-fastify");
const { ConfigService } = require("@nestjs/config");
const { SocialInboxService } = require("../dist/manager/social-inbox.service.js");
const { SocialInboxController } = require("../dist/manager/social-inbox.controller.js");
const { AuditService } = require("../dist/audit/audit.service.js");
const { AuthService } = require("../dist/auth/auth.service.js");
const { SignupPolicyService } = require("../dist/auth/signup-policy.service.js");
const { SessionAuthGuard } = require("../dist/auth/session-auth.guard.js");
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { PrismaService } = require("../dist/prisma/prisma.service.js");
const { signSessionPayload } = require("../dist/auth/session-cookie.js");

const secret = "social-inbox-test-secret";
const token = "d".repeat(32);
const now = new Date("2026-12-17T18:00:00.000Z");

function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (value === null) return row[key] == null;
    if (Array.isArray(value?.in)) return value.in.includes(row[key]);
    return row[key] === value;
  });
}

function itemMatches(row, where, replies) {
  if (!where) return true;
  const { replies: replyWhere, OR, ...rest } = where;
  if (OR) {
    if (!matches(row, rest)) return false;
    return OR.some((clause) => itemMatches(row, clause, replies));
  }
  if (!matches(row, rest)) return false;
  if (replyWhere?.some) {
    return replies.some((reply) => reply.inboxItemId === row.id && matches(reply, replyWhere.some));
  }
  return true;
}

function memory() {
  const items = [];
  const replies = [];
  let nextReply = 0;
  const approvals = [];
  const audits = [];
  const forbidden = [];
  const memberships = [
    { operatorId: "member", artistId: "band-a", role: "member" },
    { operatorId: "viewer", artistId: "band-a", role: "viewer" },
    { operatorId: "outsider", artistId: "band-b", role: "owner" }
  ];
  const operators = {
    member: { id: "member", email: "member@example.test", name: "Member" },
    viewer: { id: "viewer", email: "viewer@example.test", name: "Viewer" },
    outsider: { id: "outsider", email: "outsider@example.test", name: "Outsider" }
  };
  const artists = {
    "band-a": { id: "band-a", name: "Stalemate" },
    "band-b": { id: "band-b", name: "Rad Dad" }
  };
  const voices = {
    "band-a": { voiceKey: "stalemate", confirmedFacts: ["Doors at seven.", `access_token=${token}`] },
    "band-b": { voiceKey: "rad_dad", confirmedFacts: ["We play Mr. Brightside."] }
  };
  function refuse(name) {
    return async () => {
      forbidden.push(name);
      throw new Error(name);
    };
  }
  function withReplies(row) {
    return { ...row, replies: replies.filter((reply) => reply.inboxItemId === row.id) };
  }
  const client = {
    $queryRaw: async () => [],
    operator: { findUnique: async ({ where }) => operators[where.id] ?? null },
    artistMembership: {
      findUnique: async ({ where }) => memberships.find((row) => row.operatorId === where.operatorId_artistId.operatorId && row.artistId === where.operatorId_artistId.artistId) ?? null,
      findFirst: async ({ where }) => memberships.find((row) => row.operatorId === where.operatorId) ?? null
    },
    artist: { findUnique: async ({ where }) => artists[where.id] ?? null },
    socialVoiceProfile: { findUnique: async ({ where }) => voices[where.artistId] ?? null },
    socialInboxItem: {
      findMany: async ({ where, include, take, orderBy, cursor, skip = 0 }) => {
        const direction = orderBy?.[0]?.receivedAt === "asc" ? 1 : -1;
        const rows = items.filter((row) => itemMatches(row, where, replies)).sort((a, b) =>
          direction * (new Date(a.receivedAt) - new Date(b.receivedAt)) || String(a.id).localeCompare(String(b.id)));
        const start = (cursor ? rows.findIndex(row => row.id === cursor.id) : 0) + skip;
        const page = take ? rows.slice(start, start + take) : rows;
        return include?.replies ? page.map(withReplies) : page;
      },
      findFirst: async ({ where, include }) => {
        const row = items.find((item) => itemMatches(item, where, replies));
        if (!row) return null;
        return include?.replies ? withReplies(row) : row;
      },
      findUnique: async ({ where, include }) => {
        const key = where.artistId_platform_kind_externalId;
        const row = key
          ? items.find((item) => item.artistId === key.artistId && item.platform === key.platform && item.kind === key.kind && item.externalId === key.externalId)
          : items.find((item) => item.id === where.id);
        if (!row) return null;
        return include?.replies ? withReplies(row) : row;
      },
      create: async ({ data }) => {
        const row = { id: `inbox-${items.length + 1}`, createdAt: now, ownerReviewOnly: false, ...data };
        items.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = items.find((item) => item.id === where.id);
        Object.assign(row, data);
        return row;
      }
    },
    socialReplyDraft: {
      findMany: async ({ where, include }) => replies.filter((row) => matches(row, where)).map((row) => include?.inboxItem ? { ...row, inboxItem: items.find((item) => item.id === row.inboxItemId) } : row),
      create: async ({ data }) => {
        const row = { id: `draft-${++nextReply}`, createdAt: now, updatedAt: now, approvalRequestId: null, approvedBy: null, approvedAt: null, sentExternalId: null, status: "drafted", ...data };
        replies.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = replies.find((reply) => reply.id === where.id);
        Object.assign(row, data, { updatedAt: now });
        return row;
      },
      deleteMany: async ({ where }) => {
        const before = replies.length;
        for (let index = replies.length - 1; index >= 0; index -= 1) {
          if (matches(replies[index], where)) replies.splice(index, 1);
        }
        return { count: before - replies.length };
      }
    },
    approvalRequest: {
      findMany: async ({ where }) => approvals.filter(row => matches(row, where)),
      findUnique: async ({ where }) => {
        const key = where.artistId_sourceKey;
        if (key) return approvals.find((row) => row.artistId === key.artistId && row.sourceKey === key.sourceKey) ?? null;
        return approvals.find((row) => row.id === where.id) ?? null;
      },
      create: async ({ data }) => {
        if (approvals.some((row) => row.artistId === data.artistId && data.sourceKey && row.sourceKey === data.sourceKey)) {
          const error = new Error("unique");
          error.code = "P2002";
          throw error;
        }
        const row = { id: `approval-${approvals.length + 1}`, createdAt: now, updatedAt: now, executionAttemptedAt: null, approvedAt: null, status: "proposed", payload: {}, ...data };
        approvals.push(row);
        return row;
      }
    },
    socialSendLog: { create: refuse("socialSendLog.create"), findMany: async () => [] },
    socialPost: { create: refuse("socialPost.create") },
    integrationConnection: { findMany: refuse("integrationConnection.findMany") },
    auditEvent: { create: async ({ data }) => { audits.push(data); return data; } },
    $transaction: async (fn) => fn(client)
  };
  return { client, items, replies, approvals, audits, forbidden, prisma: { client } };
}

function serviceFor(db) {
  return new SocialInboxService(db.prisma, new AuditService(db.prisma));
}

test("a recorded inbox stays in one band, drafts only confirmed facts, and does not send", async () => {
  const { approvalActionIsExecutable } = require("../dist/approvals/approval-lifecycle.js");
  const source = readFileSync(new URL("../src/manager/social-inbox.service.ts", import.meta.url), "utf8");
  const controller = readFileSync(new URL("../src/manager/social-inbox.controller.ts", import.meta.url), "utf8");
  assert.equal(approvalActionIsExecutable(SOCIAL_INBOX_APPROVAL_ACTION), false);
  assert.doesNotMatch(source, /https?:\/\/|\bfetch\s*\(|axios|googleapis|graph\.facebook|tiktok\.com|openai|socialSendLog/i);
  assert.doesNotMatch(controller, /\bfetch\s*\(|axios|googleapis/);
  assert.match(controller, /possibleEdit: recorded\.possibleEdit/);
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const booking = await service.recordItem("band-a", {
    platform: "instagram", kind: "dm", authorLabel: "Example Hall", body: "Can you play our venue on June 12?"
  }, actor, now);
  assert.equal(booking.artistId, "band-a");
  assert.equal(booking.voiceKey, "stalemate");
  assert.equal(booking.autoRulesEnabled, false);
  assert.equal(booking.sends, false);
  assert.equal(booking.publishes, false);
  assert.equal(booking.items[0].triage, "booking");
  assert.equal(booking.items[0].manualReminder, false);
  const thanks = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Fan", body: "Loved the set"
  }, actor, now);
  assert.deepEqual(thanks.items.map((item) => item.triage), ["booking", "thanks"]);
  const mixedRefund = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Loved the set, I want my money back."
  }, actor, now);
  assert.equal(mixedRefund.items.find((item) => item.id === mixedRefund.recordedId).triage, "unknown");
  const mixedDraft = await service.draftReply("band-a", mixedRefund.recordedId, actor, now);
  const mixedReply = mixedDraft.items.find((item) => item.id === mixedRefund.recordedId).draft;
  assert.match(mixedReply.body, /Thanks for telling us/);
  assert.doesNotMatch(mixedReply.body, /^Thanks for the note\.$|you will get/i);
  const again = await service.recordItem("band-a", {
    platform: "instagram", kind: "dm", authorLabel: "Example Hall", body: "Can you play our venue on June 12?"
  }, actor, now);
  assert.equal(again.recordedId, booking.recordedId);
  assert.equal(again.possibleEdit, false);
  assert.equal(db.items.length, 3);
  const edited = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Fan", body: "Loved the set. Encore?"
  }, actor, now);
  assert.equal(edited.possibleEdit, true);
  assert.notEqual(edited.recordedId, thanks.recordedId);
  assert.equal(db.items.find((item) => item.id === thanks.recordedId).body, "Loved the set");
  const drafted = await service.draftReply("band-a", booking.recordedId, actor, now);
  const reply = drafted.items.find((item) => item.id === booking.recordedId).draft;
  assert.match(reply.body, /Date, room, and the offer/);
  assert.doesNotMatch(reply.body, /We'll look/);
  assert.match(reply.body, /Needs Jeff:/);
  assert.match(reply.body, /June 12/);
  assert.doesNotMatch(reply.body, /Brightside|access_token|Glad you were in the room/);
  assert.equal(reply.body.includes(token), false);
  assert.equal(JSON.stringify(db.replies).includes(token), false);
  const question = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Fan", body: "What time are doors?"
  }, actor, now);
  const doors = await service.draftReply("band-a", question.recordedId, actor, now);
  assert.match(doors.items.find((item) => item.id === question.recordedId).draft.body, /Doors at seven/);
  assert.equal(doors.items.find((item) => item.id === question.recordedId).draft.needsJeff, false);
  const tiktok = await service.recordItem("band-a", {
    platform: "tiktok", kind: "comment", authorLabel: "Fan", body: "Loved the clip"
  }, actor, now);
  const reminder = await service.draftReply("band-a", tiktok.recordedId, actor, now);
  const tiktokItem = reminder.items.find((item) => item.id === tiktok.recordedId);
  assert.equal(tiktokItem.manualReminder, true);
  assert.match(tiktokItem.draft.body, /does not reply on TikTok/);
  await assert.rejects(() => service.recordItem("band-a", {
    platform: "instagram", kind: "dm", authorLabel: "Fan", body: `Bearer ${token}`
  }, actor, now), (error) => error.getStatus() === 400);
  assert.equal(db.items.some((item) => String(item.body).includes(token)), false);
  const other = await service.recordItem("band-b", {
    platform: "instagram", kind: "dm", authorLabel: "Private Room", body: "Can you play our venue?"
  }, actor, now);
  assert.equal(other.voiceKey, "rad_dad");
  const otherDraft = await service.draftReply("band-b", other.recordedId, actor, now);
  assert.match(otherDraft.items[0].draft.body, /Send the date and the room/);
  assert.equal(otherDraft.items.some((item) => item.authorLabel === "Example Hall"), false);
  assert.equal((await service.listInbox("band-a")).items.some((item) => item.authorLabel === "Private Room"), false);
  await assert.rejects(() => service.draftReply("band-a", other.recordedId, actor, now), (error) => error.getStatus() === 404);
  assert.equal((await service.listInbox("band-a", "booking")).items.every((item) => item.triage === "booking"), true);
  assert.equal((await service.listInbox("band-a", "unknown")).items.every((item) => item.triage === "unknown"), true);
  assert.equal((await service.listInbox("band-a", "unknown")).items.some((item) => item.body === "Loved the set, I want my money back."), true);
  await assert.rejects(() => service.listInbox("band-a", "posted"), (error) => error.getStatus() === 400);
  db.items[0].body = `secret ${token}`;
  const hidden = await service.listInbox("band-a");
  assert.equal(JSON.stringify(hidden).includes(token), false);
  assert.equal(hidden.items.find((item) => item.id === db.items[0].id).redacted, true);
  assert.deepEqual(db.forbidden, []);
  assert.equal(db.approvals.length, 0);
});

test("a redacted DM draft cannot be bulk approved", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const recorded = await service.recordItem("band-a", {
    platform: "instagram", kind: "dm", authorLabel: "Hidden Guest", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  db.items.find((row) => row.id === recorded.recordedId).body = `secret ${token}`;
  const hidden = await service.listInbox("band-a");
  const item = hidden.items.find((row) => row.id === recorded.recordedId);
  assert.equal(item.redacted, true);
  assert.equal(JSON.stringify(hidden).includes(token), false);
  await assert.rejects(
    () => service.approveSelected("band-a", { draftIds: [drafted.draftId] }, actor, now),
    (error) => error.getStatus() === 409 && /could not be read/.test(error.message)
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.replies.find((row) => row.id === drafted.draftId).status, "drafted");
  assert.deepEqual(db.forbidden, []);
});

test("a TikTok DM draft cannot be bulk approved", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const recorded = await service.recordItem("band-a", {
    platform: "tiktok", kind: "dm", authorLabel: "Clip Guest", body: "Great show, thanks!"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const item = drafted.items.find((row) => row.id === recorded.recordedId);
  assert.equal(item.manualReminder, true);
  assert.match(item.draft.body, /does not reply on TikTok/);
  await assert.rejects(
    () => service.approveSelected("band-a", { draftIds: [drafted.draftId] }, actor, now),
    (error) => error.getStatus() === 409 && /does not reply on TikTok/.test(error.message)
  );
  const comment = await service.recordItem("band-a", {
    platform: "tiktok", kind: "comment", authorLabel: "Clip Fan", body: "Loved the clip"
  }, actor, now);
  const reminder = await service.draftReply("band-a", comment.recordedId, actor, now);
  await assert.rejects(
    () => service.approveSelected("band-a", { draftIds: [reminder.draftId] }, actor, now),
    (error) => error.getStatus() === 409 && /owner review/.test(error.message)
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.replies.find((row) => row.id === drafted.draftId).status, "drafted");
  assert.deepEqual(db.forbidden, []);
});

test("approving selected drafts writes one local approval each and a foreign id approves nothing", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const first = await service.recordItem("band-a", {
    platform: "instagram", kind: "dm", authorLabel: "Example Hall", body: "Can you play our venue?"
  }, actor, now);
  const second = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Fan", body: "Loved the set"
  }, actor, now);
  const other = await service.recordItem("band-b", {
    platform: "instagram", kind: "dm", authorLabel: "Private Room", body: "Can you play our venue?"
  }, actor, now);
  const draftA = await service.draftReply("band-a", first.recordedId, actor, now);
  const draftB = await service.draftReply("band-a", second.recordedId, actor, now);
  const draftOther = await service.draftReply("band-b", other.recordedId, actor, now);
  const ids = [draftA.draftId, draftOther.draftId];
  await assert.rejects(() => service.approveSelected("band-a", { draftIds: ids }, actor, now), (error) => error.getStatus() === 404);
  assert.equal(db.approvals.length, 0);
  assert.equal(db.replies.every((reply) => reply.status !== "approved"), true);
  const heldBooking = await service.recordItem("band-a", {
    platform: "instagram", kind: "dm", authorLabel: "June Hall", body: "Can you play our venue on June 12?"
  }, actor, now);
  const heldDraft = await service.draftReply("band-a", heldBooking.recordedId, actor, now);
  assert.match(heldDraft.items.find((item) => item.id === heldBooking.recordedId).draft.body, /Needs Jeff:/);
  await assert.rejects(
    () => service.approveSelected("band-a", { draftIds: [heldDraft.draftId] }, actor, now),
    (error) => error.getStatus() === 409 && /missing facts/.test(error.message)
  );
  assert.equal(db.approvals.length, 0);
  const approved = await service.approveSelected("band-a", { draftIds: [draftA.draftId, draftB.draftId] }, actor, now);
  assert.equal(approved.sends, false);
  assert.equal(approved.publishes, false);
  assert.equal(approved.externalWrites, false);
  assert.equal(approved.autoRulesEnabled, false);
  assert.equal(approved.createdCount, 2);
  assert.equal(approved.approvalCount, 2);
  assert.equal(db.approvals.length, 2);
  for (const approval of db.approvals) {
    assert.equal(approval.artistId, "band-a");
    assert.equal(approval.actionType, SOCIAL_INBOX_APPROVAL_ACTION);
    assert.equal(approval.status, "approved");
    assert.equal(approval.executionAttemptedAt, null);
    assert.equal(approval.payload.sends, false);
    assert.equal(approval.payload.publishes, false);
    assert.equal(approval.payload.externalWrites, false);
  }
  assert.equal(JSON.stringify(db.approvals).includes(token), false);
  assert.ok(db.replies.filter((reply) => reply.id === draftA.draftId || reply.id === draftB.draftId).every((reply) => reply.status === "approved" && reply.sentExternalId == null && reply.approvalRequestId));
  assert.equal(db.replies.find((reply) => reply.id === draftOther.draftId).status !== "approved", true);
  const replay = await service.approveSelected("band-a", { draftIds: [draftA.draftId, draftB.draftId] }, actor, now);
  assert.equal(replay.createdCount, 0);
  assert.equal(replay.approvalCount, 2);
  assert.equal(db.approvals.length, 2);
  await assert.rejects(() => service.draftReply("band-a", first.recordedId, actor, now), (error) => {
    assert.equal(error.getStatus(), 409);
    assert.match(error.message, /Nothing was sent/);
    return true;
  });
  assert.deepEqual(db.forbidden, []);
});

test("the session guard blocks anonymous, cross-band, and viewer inbox writes", async () => {
  const db = memory();
  const module = await Test.createTestingModule({
    controllers: [SocialInboxController],
    providers: [
      AuthService,
      SignupPolicyService,
      SessionAuthGuard,
      MembershipService,
      RolePolicyService,
      AuditService,
      SocialInboxService,
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: secret, SIGNUP_MODE: "invite" }) },
      { provide: PrismaService, useValue: db.prisma }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const cookie = (operatorId, artistId) => `sb_session=${signSessionPayload({
    v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 60_000
  }, secret)}`;
  const headers = (operatorId, artistId = "band-a") => ({
    cookie: cookie(operatorId, artistId),
    "x-artist-id": artistId,
    "content-type": "application/json"
  });
  try {
    assert.equal((await app.inject({ method: "GET", url: "/manager/social-inbox" })).statusCode, 401);
    assert.equal((await app.inject({
      method: "POST", url: "/manager/social-inbox", payload: { platform: "instagram", kind: "dm", authorLabel: "Hall", body: "Can you play our venue?" },
      headers: headers("member", "band-b")
    })).statusCode, 403);
    assert.equal((await app.inject({
      method: "POST", url: "/manager/social-inbox", payload: { platform: "instagram", kind: "dm", authorLabel: "Hall", body: "Can you play our venue?" },
      headers: headers("viewer")
    })).statusCode, 403);
    assert.equal(db.items.length, 0);
    const recorded = await app.inject({
      method: "POST", url: "/manager/social-inbox",
      payload: { platform: "instagram", kind: "dm", authorLabel: "Example Hall", body: "Can you play our venue?" },
      headers: headers("member")
    });
    assert.equal(recorded.statusCode, 200, recorded.body);
    assert.equal(recorded.json().voiceKey, "stalemate");
    assert.equal(recorded.json().sends, false);
    assert.equal(recorded.json().autoRulesEnabled, false);
    assert.doesNotMatch(recorded.body, new RegExp(token));
    const itemId = recorded.json().recordedId;
    const viewerRead = await app.inject({ method: "GET", url: "/manager/social-inbox?category=booking", headers: headers("viewer") });
    assert.equal(viewerRead.statusCode, 200, viewerRead.body);
    assert.equal(viewerRead.json().items.length, 1);
    assert.equal(viewerRead.json().items[0].triage, "booking");
    const badFilter = await app.inject({ method: "GET", url: "/manager/social-inbox?category=posted", headers: headers("viewer") });
    assert.equal(badFilter.statusCode, 400);
    const drafted = await app.inject({
      method: "POST", url: `/manager/social-inbox/${itemId}/draft-reply`, payload: {}, headers: headers("member")
    });
    assert.equal(drafted.statusCode, 200, drafted.body);
    assert.match(drafted.body, /Date, room, and the offer/);
    assert.doesNotMatch(drafted.body, /We'll look/);
    assert.doesNotMatch(drafted.body, /access_token|Brightside/);
    const draftId = drafted.json().draftId;
    assert.equal((await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected", payload: { draftIds: [draftId] }, headers: headers("viewer")
    })).statusCode, 403);
    assert.equal((await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected", payload: { draftIds: [draftId] }, headers: headers("member", "band-b")
    })).statusCode, 403);
    assert.equal(db.approvals.length, 0);
    const approved = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected", payload: { draftIds: [draftId] }, headers: headers("member")
    });
    assert.equal(approved.statusCode, 200, approved.body);
    assert.equal(approved.json().createdCount, 1);
    assert.equal(approved.json().sends, false);
    assert.equal(db.approvals.length, 1);
    assert.equal(db.approvals[0].actionType, SOCIAL_INBOX_APPROVAL_ACTION);
    assert.equal(db.replies[0].sentExternalId, null);
    const replay = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected", payload: { draftIds: [draftId] }, headers: headers("member")
    });
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(replay.json().createdCount, 0);
    assert.equal(db.approvals.length, 1);
    const hidden = await app.inject({
      method: "POST", url: "/manager/social-inbox/draft-other/draft-reply", payload: {}, headers: headers("member")
    });
    assert.equal(hidden.statusCode, 404);
    assert.doesNotMatch(approved.body, /social_post_batch|access_token|https:\/\//);
    assert.deepEqual(db.forbidden, []);
  } finally {
    await app.close();
  }
});

test("a second device cannot approve a revised reply by its old selection", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const item = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Guest", body: "What time are doors?"
  }, actor, now);
  const a = await service.draftReply("band-a", item.recordedId, actor, now);
  const before = db.replies[0].body;
  db.client.socialVoiceProfile.findUnique = async () => ({
    voiceKey: "stalemate", confirmedFacts: ["Doors at nine."]
  });
  await assert.rejects(service.approveSelected("band-a", { draftIds: [a.draftId] }, actor, now),
    error => error.getStatus() === 409 && /out of date/.test(error.message));
  assert.equal(db.approvals.length, 0);
  assert.equal(db.replies[0].status, "drafted");
  const b = await service.draftReply("band-a", item.recordedId, actor, new Date(+now + 1000));
  const after = db.replies[0].body;
  assert.notEqual(before, after);
  assert.match(before, /Doors at seven/);
  assert.match(after, /Doors at nine/);
  assert.notEqual(a.draftId, b.draftId);
  const repeat = await service.draftReply("band-a", item.recordedId, actor, now);
  assert.equal(repeat.draftId, b.draftId);
  await assert.rejects(service.approveSelected("band-a", { draftIds: [a.draftId] }, actor, now),
    error => error.getStatus() === 404);
  assert.equal(db.approvals.length, 0);
  assert.equal(db.replies.length, 1);
  assert.equal(db.replies[0].status, "drafted");
  assert.equal(db.forbidden.length, 0);
});

test("duplicate legacy replies require one fresh review before approval", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const item = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Fan", body: "What time are doors?"
  }, actor, now);
  const first = await service.draftReply("band-a", item.recordedId, actor, now);
  const extra = await db.client.socialReplyDraft.create({
    data: { inboxItemId: item.recordedId, body: "Doors at nine.", status: "drafted" }
  });
  for (const draftIds of [[first.draftId], [extra.id], [first.draftId, extra.id]]) {
    await assert.rejects(service.approveSelected("band-a", { draftIds }, actor, now),
      error => error.getStatus() === 409);
  }
  assert.equal(db.approvals.length, 0);
  const fresh = await service.draftReply("band-a", item.recordedId, actor, now);
  assert.equal(db.replies.length, 1);
  assert.ok(![first.draftId, extra.id].includes(fresh.draftId));
  assert.equal((await service.approveSelected("band-a", { draftIds: [fresh.draftId] }, actor, now)).createdCount, 1);
  const delivery = await db.client.socialReplyDraft.create({
    data: { inboxItemId: item.recordedId, body: "Prior reply", status: "failed" }
  });
  for (const status of ["failed", "sent", "pending_approval"]) {
    delivery.status = status;
    await assert.rejects(service.approveSelected("band-a", { draftIds: [fresh.draftId] }, actor, now),
      error => error.getStatus() === 409 && /Check the (original )?conversation/.test(error.message));
    assert.equal(db.approvals.length, 1);
  }
  assert.equal(db.forbidden.length, 0);
});

test("an individual owner approval stays bound to the exact comment and reply", async () => {
  const db = memory();
  // The owner check reads the membership row through a locking raw query.
  const asOwner = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  db.client.$queryRaw = asOwner;
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const changed = (error) => error.getStatus() === 409 && /no longer matches/.test(error.message);
  const stale = (error) => error.getStatus() === 409 && /review changed|no longer matches/.test(error.message);
  const prepare = async (authorLabel, body = "Loved the set", kind = "comment") => {
    const { recordedId } = await service.recordItem("band-a", {
      platform: "facebook", kind, authorLabel, body
    }, actor, now);
    const { draftId } = await service.draftReply("band-a", recordedId, actor, now);
    const item = db.items.find((row) => row.id === recordedId);
    const reply = db.replies.find((row) => row.id === draftId);
    const reviewed = {
      artistId: "band-a", operatorId: "owner", itemId: recordedId, draftId,
      platform: "Facebook", author: item.authorLabel, comment: item.body, reply: reply.body
    };
    return {
      item, reply, reviewed,
      bulk: () => service.approveSelected("band-a", { draftIds: [draftId] }, actor, now),
      individual: (snapshot = reviewed) => service.approveSelected("band-a", { draftIds: [draftId] }, actor, now, { reviewed: snapshot })
    };
  };

  const owned = await prepare("First Guest");
  await assert.rejects(owned.bulk(), (error) => error.getStatus() === 409 && /owner review/.test(error.message));
  assert.equal((await owned.individual()).createdCount, 1);
  const [approval] = db.approvals;
  const binding = approval.payload.commentBinding;
  assert.equal(approval.payload.individualOwnerReview, true);
  assert.match(binding.sha256, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(approval.payload).includes(owned.reply.body), false);
  assert.doesNotMatch(JSON.stringify(approval.payload), /First Guest|Loved the set/);
  assert.equal((await owned.individual()).createdCount, 0);
  assert.equal(db.approvals.length, 1);
  const receipt = db.audits.find((row) => row.action === "social_inbox.approved");
  assert.equal(receipt.actorOperatorId, "owner");
  assert.deepEqual(receipt.metadata.approvals, [{ id: approval.id, draftId: owned.reply.id }]);
  assert.equal(receipt.metadata.sends, false);

  for (const [row, key] of [[owned.item, "body"], [owned.item, "authorLabel"], [owned.reply, "body"]]) {
    const original = row[key];
    row[key] = `${original} `;
    await assert.rejects(owned.individual(), stale, key);
    await assert.rejects(owned.individual({
      ...owned.reviewed, author: owned.item.authorLabel, comment: owned.item.body, reply: owned.reply.body
    }), changed, key);
    await assert.rejects(owned.bulk(), changed, key);
    row[key] = original;
    assert.equal((await owned.individual()).createdCount, 0);
  }
  for (const malformed of [null, "", {}, { ...binding, sha256: "0".repeat(64) }, { ...binding, version: "other" }]) {
    approval.payload.commentBinding = malformed;
    await assert.rejects(owned.individual(), changed);
    await assert.rejects(owned.bulk(), changed);
  }
  delete approval.payload.commentBinding;
  await assert.rejects(owned.individual(), changed);
  await assert.rejects(owned.bulk(), changed);
  approval.payload.commentBinding = binding;

  db.client.$queryRaw = async () => [{ role: "member", workflowNotifyPrefs: null }];
  await assert.rejects(owned.individual(), (error) => error.getStatus() === 403);
  db.client.$queryRaw = asOwner;
  await assert.rejects(
    () => service.approveSelected("band-b", { draftIds: [owned.reply.id] }, actor, now, { reviewed: owned.reviewed }),
    (error) => error.getStatus() === 404
  );

  const savedApprovalId = owned.reply.approvalRequestId;
  db.approvals.length = 0;
  await assert.rejects(owned.individual(), (error) => error.getStatus() === 409 && /approval record needs checking/.test(error.message));
  db.approvals.push(approval);
  owned.reply.approvalRequestId = savedApprovalId;
  const failed = await db.client.socialReplyDraft.create({
    data: { inboxItemId: owned.item.id, body: "Prior reply", status: "failed" }
  });
  await assert.rejects(owned.individual(), (error) => error.getStatus() === 409 && /conversation/.test(error.message));
  failed.status = "sent";
  await assert.rejects(owned.bulk(), (error) => error.getStatus() === 409 && /conversation/.test(error.message));
  db.replies.splice(db.replies.indexOf(failed), 1);

  const opted = await prepare("Quiet Guest", "Thanks, please stop messaging me");
  await assert.rejects(opted.individual(), stale);
  assert.equal(db.approvals.length, 1);

  const paid = await prepare("Paid Guest", "Thanks, please send payment");
  assert.match(paid.reply.body, /Needs Jeff: payment/);
  await assert.rejects(paid.bulk(), (error) => error.getStatus() === 409 && /owner review/.test(error.message));
  await assert.rejects(paid.individual(), (error) => error.getStatus() === 409 && /missing facts|edit the reply/.test(error.message));
  const heldComment = await prepare("Date Guest", "When do you play?");
  assert.match(heldComment.reply.body, /Needs Jeff: date/);
  await assert.rejects(heldComment.bulk(), (error) => error.getStatus() === 409 && /owner review/.test(error.message));
  assert.equal(db.approvals.length, 1);

  const upset = await prepare("Upset Guest", "This was terrible.");
  await assert.rejects(upset.bulk(), (error) => error.getStatus() === 409 && /owner review/.test(error.message));
  assert.equal((await upset.individual()).createdCount, 1);

  // Bulk DM approvals carry no binding. They still replay and are never backfilled.
  const plain = await prepare("Second Guest", "Loved the set", "dm");
  assert.equal((await plain.bulk()).createdCount, 1);
  const plainApproval = db.approvals.find((row) => row.id === plain.reply.approvalRequestId);
  assert.equal("commentBinding" in plainApproval.payload, false);
  assert.equal("individualOwnerReview" in plainApproval.payload, false);
  assert.equal((await plain.bulk()).createdCount, 0);
  assert.equal("commentBinding" in plainApproval.payload, false);
  // An unlinked comment draft cannot reuse a saved owner approval.
  const unbound = await prepare("Third Guest");
  assert.equal((await unbound.individual()).createdCount, 1);
  const unboundApproval = db.approvals.find((row) => row.id === unbound.reply.approvalRequestId);
  Object.assign(unbound.reply, { status: "drafted", approvalRequestId: null });
  await assert.rejects(unbound.individual(), (error) => error.getStatus() === 409 && /approval record needs checking/.test(error.message));
  await assert.rejects(
    service.commentReview("band-a", actor.operatorId, unbound.reply.id),
    (error) => error.getStatus() === 404
  );
  await assert.rejects(
    service.reviseComment("band-a", unbound.reply.id, { action: "skip", review: unbound.reviewed }, actor),
    (error) => error.getStatus() === 409
  );
  await assert.rejects(
    service.draftReply("band-a", unbound.item.id, actor, now),
    (error) => error.getStatus() === 409 && /approval record needs checking/.test(error.message)
  );
  assert.equal((await service.commentAlerts("band-a", actor.operatorId)).reviews.some((row) => row.draftId === unbound.reply.id), false);
  const unboundListed = (await service.listInbox("band-a")).items.find((row) => row.id === unbound.item.id);
  assert.equal(unboundListed.draft.approvalRequestId, null);
  assert.equal(unboundListed.draft.status, "needs_check");
  assert.equal(unbound.reply.status, "drafted");
  assert.equal(db.approvals.includes(unboundApproval), true);
  Object.assign(plain.reply, { status: "drafted", approvalRequestId: null });
  const plainListed = (await service.listInbox("band-a")).items.find((row) => row.id === plain.item.id);
  assert.equal(plainListed.draft.approvalRequestId, null);
  assert.equal(plainListed.draft.status, "needs_check");
  await assert.rejects(plain.bulk(), (error) => error.getStatus() === 409 && /approval record needs checking/.test(error.message));
  const bound = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Bound Guest", body: "Loved the set", externalId: "night-bound"
  }, actor, now);
  const boundDraft = await service.draftReply("band-a", bound.recordedId, actor, now);
  const boundReview = await service.commentReview("band-a", actor.operatorId, boundDraft.draftId);
  assert.equal((await service.approveSelected("band-a", { draftIds: [boundDraft.draftId] }, actor, now, { reviewed: boundReview })).createdCount, 1);
  const boundReply = db.replies.find((row) => row.id === boundDraft.draftId);
  Object.assign(boundReply, { status: "drafted", approvalRequestId: null });
  await assert.rejects(
    service.recordItem("band-a", {
      platform: "facebook", kind: "comment", authorLabel: "Bound Guest", body: "What time are doors?", externalId: "night-bound"
    }, actor, now),
    (error) => error.getStatus() === 409 && /new wording was not saved/.test(error.message)
  );
  assert.equal(db.items.find((row) => row.id === bound.recordedId).body, "Loved the set");
  assert.equal(boundReply.status, "drafted");
  assert.deepEqual(db.forbidden, []);
});

test("an owner can approve a reply after editing it", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const { recordedId } = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Loved the set"
  }, actor, now);
  const { draftId } = await service.draftReply("band-a", recordedId, actor, now);
  const opened = await service.commentReview("band-a", actor.operatorId, draftId);
  const edited = await service.reviseComment("band-a", draftId, {
    action: "edit", review: opened, reply: "Thanks, Casey!"
  }, actor);
  assert.ok(edited.nextDraftId && edited.nextDraftId !== draftId);
  assert.equal(edited.sends, false);
  const pending = db.replies.find((row) => row.id === edited.nextDraftId);
  assert.equal(pending.status, "pending_approval");
  assert.equal(db.items.find((row) => row.id === recordedId).ownerReviewOnly, true);
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [edited.nextDraftId] }, actor, now),
    (error) => error.getStatus() === 409 && /owner review/.test(error.message)
  );
  const reviewed = await service.commentReview("band-a", actor.operatorId, edited.nextDraftId);
  assert.equal(reviewed.reply, "Thanks, Casey!");
  const saved = await service.approveSelected(
    "band-a", { draftIds: [edited.nextDraftId] }, actor, now, { reviewed }
  );
  assert.equal(saved.createdCount, 1);
  assert.equal(saved.sends, false);
  assert.equal(pending.status, "approved");
  assert.equal(db.approvals.length, 1);
  assert.equal(db.approvals[0].payload.individualOwnerReview, true);
  assert.match(db.approvals[0].payload.commentBinding.sha256, /^[a-f0-9]{64}$/);
  const replay = await service.approveSelected(
    "band-a", { draftIds: [edited.nextDraftId] }, actor, now, { reviewed }
  );
  assert.equal(replay.createdCount, 0);
  const stray = await db.client.socialReplyDraft.create({
    data: { inboxItemId: recordedId, body: "Prior reply", status: "failed" }
  });
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [edited.nextDraftId] }, actor, now, { reviewed }),
    (error) => error.getStatus() === 409 && /conversation/.test(error.message)
  );
  stray.status = "sent";
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [edited.nextDraftId] }, actor, now, { reviewed }),
    (error) => error.getStatus() === 409 && /conversation/.test(error.message)
  );
  assert.equal(db.approvals.length, 1);
  assert.equal(db.forbidden.length, 0);
});

test("delivery history cannot be overwritten by a local approval or redraft", async () => {
  for (const status of ["sent", "pending_approval", "failed", "approved"]) {
    const db = memory();
    const service = serviceFor(db);
    const actor = { label: "member@example.test", operatorId: "member" };
    const item = await service.recordItem("band-a", {
      platform: "facebook", kind: "comment", authorLabel: "Guest", body: "Great show!"
    }, actor, now);
    const previous = await db.client.socialReplyDraft.create({
      data: { inboxItemId: item.recordedId, body: "Thanks!", status }
    });
    await assert.rejects(service.approveSelected("band-a", { draftIds: [previous.id] }, actor, now),
      error => error.getStatus() === 409, status);
    await assert.rejects(service.draftReply("band-a", item.recordedId, actor, now),
      error => {
        if (status === "sent" || status === "pending_approval") assert.doesNotMatch(error.message, /Nothing was sent/);
        return error.getStatus() === 409;
      }, status);
    assert.equal(db.replies.length, 1);
    assert.equal(previous.status, status);
    assert.equal(db.approvals.length, 0);
    assert.equal(db.forbidden.length, 0);
  }
});

test("a changed comment after an owner decision stays skip-only", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const first = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Casey", body: "Loved the set", externalId: "night-two"
  }, actor, now);
  const drafted = await service.draftReply("band-a", first.recordedId, actor, now);
  const opened = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(opened.skipOnly, undefined);
  const edited = await service.reviseComment("band-a", drafted.draftId, {
    action: "edit", review: opened, reply: "Thanks, Casey!"
  }, actor);
  const pending = await service.commentReview("band-a", actor.operatorId, edited.nextDraftId);
  assert.equal(pending.reply, "Thanks, Casey!");
  assert.equal(pending.skipOnly, undefined);
  await service.reviseComment("band-a", edited.nextDraftId, { action: "skip", review: pending }, actor);
  const changed = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Casey", body: "What time are doors?", externalId: "night-two"
  }, actor, now);
  assert.equal(changed.recordedId, first.recordedId);
  const fresh = await service.draftReply("band-a", first.recordedId, actor, now);
  const held = await service.commentReview("band-a", actor.operatorId, fresh.draftId);
  assert.equal(held.skipOnly, true);
  assert.equal(held.reply, "");
  assert.equal(held.comment, "What time are doors?");
  const heldAlerts = await service.commentAlerts("band-a", actor.operatorId);
  assert.equal(heldAlerts.reviews.some((row) => row.draftId === fresh.draftId), true);
  assert.equal(JSON.stringify(heldAlerts).includes("What time are doors?"), false);
  await assert.rejects(
    service.reviseComment("band-a", fresh.draftId, { action: "edit", review: held, reply: "Doors at seven." }, actor),
    (error) => error.getStatus() === 409
  );
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [fresh.draftId] }, actor, now, { reviewed: held }),
    (error) => error.getStatus() === 409
  );
  const skipped = await service.reviseComment("band-a", fresh.draftId, { action: "skip", review: held }, actor);
  assert.equal(skipped.nextDraftId, null);
  assert.equal(db.approvals.length, 0);
  const afterSkip = await service.commentAlerts("band-a", actor.operatorId);
  assert.equal(afterSkip.reviews.some((row) => row.draftId === fresh.draftId), false);
  const firstAsk = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Fan", body: "What time are doors?", externalId: "doors-one"
  }, actor, now);
  const firstDraft = await service.draftReply("band-a", firstAsk.recordedId, actor, now);
  const firstReview = await service.commentReview("band-a", actor.operatorId, firstDraft.draftId);
  assert.equal(firstReview.skipOnly, undefined);
  assert.match(firstReview.reply, /Doors at seven/);
  assert.equal(db.forbidden.length, 0);
});

test("a later comment from the same recorded author stays skipped after an opt-out", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Fan", body: "Please stop replying to my comments. Not interested."
  }, actor, now);
  const later = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Fan", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", later.recordedId, actor, now);
  const reply = drafted.items.find((item) => item.id === later.recordedId).draft;
  assert.equal(reply.status, "skipped");
  assert.equal(reply.willReply, false);
  assert.match(reply.body, /asked for no more replies/);
  assert.doesNotMatch(reply.body, /Thanks for the note/);
  const otherAuthor = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Other Fan", body: "Loved the set"
  }, actor, now);
  const otherDraft = await service.draftReply("band-a", otherAuthor.recordedId, actor, now);
  assert.equal(otherDraft.items.find((item) => item.id === otherAuthor.recordedId).draft.willReply, true);
  const otherBand = await service.recordItem("band-b", {
    platform: "instagram", kind: "comment", authorLabel: "Fan", body: "Loved the set"
  }, actor, now);
  const otherBandDraft = await service.draftReply("band-b", otherBand.recordedId, actor, now);
  assert.equal(otherBandDraft.items.find((item) => item.id === otherBand.recordedId).draft.willReply, true);
  assert.equal(db.approvals.length, 0);
});

test("an owner cannot save an ambiguous or payment-promise reply", async () => {
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const open = async (body = "Loved the set") => {
    const db = memory();
    db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
    const service = serviceFor(db);
    const recorded = await service.recordItem("band-a", {
      platform: "facebook", kind: "comment", authorLabel: "Casey", body
    }, actor, now);
    const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
    const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
    return { db, service, recorded, drafted, review };
  };

  for (const reply of ["Not sure", "Not  sure", "Possibly", "ＴＢＤ", "Pay us $500."]) {
    const { db, service, drafted, review } = await open();
    await assert.rejects(
      service.reviseComment("band-a", drafted.draftId, { action: "edit", review, reply }, actor),
      (error) => error.getStatus() === 400
    );
    assert.equal(db.approvals.length, 0);
  }

  const brief = await open();
  const saved = await brief.service.reviseComment("band-a", brief.drafted.draftId, {
    action: "edit", review: brief.review, reply: "Thanks!"
  }, actor);
  assert.ok(saved.nextDraftId);
  assert.equal((await brief.service.commentReview("band-a", actor.operatorId, saved.nextDraftId)).reply, "Thanks!");

  const paid = await open("Thanks, please send payment");
  assert.equal(paid.review.skipOnly, undefined);
  assert.match(paid.review.reply, /Needs Jeff: payment/);
  assert.doesNotMatch(paid.review.reply, /\$|we(?:'|’)ll pay|payment sent/i);
  await assert.rejects(
    paid.service.approveSelected("band-a", { draftIds: [paid.drafted.draftId] }, actor, now, { reviewed: paid.review }),
    (error) => error.getStatus() === 409 && /missing facts|edit the reply/.test(error.message)
  );
  const paidEdit = await paid.service.reviseComment("band-a", paid.drafted.draftId, {
    action: "edit", review: paid.review, reply: "A person needs to check that request."
  }, actor);
  assert.equal((await paid.service.commentReview("band-a", actor.operatorId, paidEdit.nextDraftId)).reply, "A person needs to check that request.");
  assert.equal(paid.db.approvals.length, 0);
  assert.equal(paid.db.forbidden.length, 0);

  const priced = memory();
  priced.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  priced.client.socialVoiceProfile.findUnique = async () => ({
    voiceKey: "stalemate", confirmedFacts: ["Tickets are $15."]
  });
  const pricedService = serviceFor(priced);
  const asked = await pricedService.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "How much are tickets?"
  }, actor, now);
  const pricedDraft = await pricedService.draftReply("band-a", asked.recordedId, actor, now);
  const pricedReview = await pricedService.commentReview("band-a", actor.operatorId, pricedDraft.draftId);
  assert.equal(pricedReview.skipOnly, undefined);
  assert.match(pricedReview.reply, /\$15/);
  const pricedEdit = await pricedService.reviseComment("band-a", pricedDraft.draftId, {
    action: "edit", review: pricedReview, reply: "Tickets are $15."
  }, actor);
  assert.equal((await pricedService.commentReview("band-a", actor.operatorId, pricedEdit.nextDraftId)).reply, "Tickets are $15.");
  assert.equal(priced.approvals.length, 0);
});

test("a refund question stays on the holding draft instead of a normal question reply", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Can I get a refund?"
  }, actor, now);
  assert.equal(recorded.items.find((item) => item.id === recorded.recordedId).triage, "unknown");
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const reply = drafted.items.find((item) => item.id === recorded.recordedId).draft;
  assert.match(reply.body, /Thanks for telling us/);
  assert.doesNotMatch(reply.body, /^That is not on file\.$|you will get/i);
  const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(review.skipOnly, undefined);
  assert.match(review.reply, /Thanks for telling us/);
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("a local re-paste that only changes case keeps the recorded reply", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const first = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Fan", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", first.recordedId, actor, now);
  const opened = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  const edited = await service.reviseComment("band-a", drafted.draftId, {
    action: "edit", review: opened, reply: "Thanks, Casey!"
  }, actor);
  const again = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "fan", body: "loved the set"
  }, actor, now);
  assert.equal(again.recordedId, first.recordedId);
  assert.equal(again.possibleEdit, false);
  assert.equal(db.items.length, 1);
  assert.equal(db.items[0].body, "Loved the set");
  assert.equal(db.items[0].authorLabel, "Fan");
  assert.equal(db.replies.length, 1);
  assert.equal(db.replies[0].id, edited.nextDraftId);
  assert.equal(db.replies[0].status, "pending_approval");
  assert.equal(db.replies[0].body, "Thanks, Casey!");
  const later = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "FAN", body: "Loved the set. Encore?"
  }, actor, now);
  assert.equal(later.possibleEdit, true);
  assert.notEqual(later.recordedId, first.recordedId);
  db.items.find((item) => item.id === first.recordedId).needsReply = false;
  db.items.find((item) => item.id === first.recordedId).triage = "spam";
  const staleFlag = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Fan", body: "Loved the set. One more?"
  }, actor, now);
  assert.equal(staleFlag.possibleEdit, true);
  assert.notEqual(staleFlag.recordedId, first.recordedId);
  await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Casey", body: "Please stop replying to my comments. Not interested."
  }, actor, now);
  const afterOptOut = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "casey", body: "Loved the set"
  }, actor, now);
  const skipped = await service.draftReply("band-a", afterOptOut.recordedId, actor, now);
  assert.equal(skipped.items.find((item) => item.id === afterOptOut.recordedId).draft.status, "skipped");
  const provider = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Riley", body: "Loved the set", externalId: "case-one"
  }, actor, now);
  await service.draftReply("band-a", provider.recordedId, actor, now);
  const refreshed = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Riley", body: "loved the set", externalId: "case-one"
  }, actor, now);
  assert.equal(refreshed.recordedId, provider.recordedId);
  assert.equal(db.items.find((row) => row.id === provider.recordedId).body, "loved the set");
  assert.equal(db.replies.some((row) => row.inboxItemId === provider.recordedId), false);
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("a changed paste after approval keeps the approved wording", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Casey", body: "Loved the set", externalId: "night-approved"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  const saved = await service.approveSelected(
    "band-a", { draftIds: [drafted.draftId] }, actor, now, { reviewed: review }
  );
  assert.equal(saved.createdCount, 1);
  const replayed = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Casey", body: "Loved the set", externalId: "night-approved"
  }, actor, now);
  assert.equal(replayed.recordedId, recorded.recordedId);
  await assert.rejects(
    service.recordItem("band-a", {
      platform: "instagram", kind: "comment", authorLabel: "Casey", body: "What time are doors?", externalId: "night-approved"
    }, actor, now),
    (error) => error.getStatus() === 409 && /new wording was not saved/.test(error.message)
  );
  assert.equal(db.items.find((row) => row.id === recorded.recordedId).body, "Loved the set");
  assert.equal(db.replies.find((row) => row.id === drafted.draftId).status, "approved");
  assert.equal(db.approvals.length, 1);
  assert.equal(db.forbidden.length, 0);
});

test("a comment that only says stop stays on owner review", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Don't stop believing"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const reply = drafted.items.find((item) => item.id === recorded.recordedId).draft;
  assert.equal(reply.willReply, true);
  assert.doesNotMatch(reply.body, /asked for no more replies/);
  const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(review.skipOnly, undefined);
  assert.equal(review.comment, "Don't stop believing");
  const alerts = await service.commentAlerts("band-a", actor.operatorId);
  assert.equal(alerts.reviews.some((row) => row.draftId === drafted.draftId), true);
  assert.equal(JSON.stringify(alerts).includes("Don't stop believing"), false);
  const stopBy = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Morgan", body: "Please stop by the merch table"
  }, actor, now);
  const stopByDraft = await service.draftReply("band-a", stopBy.recordedId, actor, now);
  const stopByReply = stopByDraft.items.find((item) => item.id === stopBy.recordedId).draft;
  assert.equal(stopByReply.willReply, true);
  assert.doesNotMatch(stopByReply.body, /asked for no more replies/);
  const stopByReview = await service.commentReview("band-a", actor.operatorId, stopByDraft.draftId);
  assert.equal(stopByReview.comment, "Please stop by the merch table");
  const keepGoing = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Jordan", body: "Don't stop replying"
  }, actor, now);
  const keepGoingDraft = await service.draftReply("band-a", keepGoing.recordedId, actor, now);
  const keepGoingReply = keepGoingDraft.items.find((item) => item.id === keepGoing.recordedId).draft;
  assert.equal(keepGoingReply.willReply, true);
  assert.doesNotMatch(keepGoingReply.body, /asked for no more replies/);
  const keepGoingReview = await service.commentReview("band-a", actor.operatorId, keepGoingDraft.draftId);
  assert.equal(keepGoingReview.comment, "Don't stop replying");
  const spoilers = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Pat", body: "Don't reply with spoilers"
  }, actor, now);
  const spoilersDraft = await service.draftReply("band-a", spoilers.recordedId, actor, now);
  const spoilersReply = spoilersDraft.items.find((item) => item.id === spoilers.recordedId).draft;
  assert.equal(spoilersReply.willReply, true);
  assert.doesNotMatch(spoilersReply.body, /asked for no more replies/);
  const spoilersReview = await service.commentReview("band-a", actor.operatorId, spoilersDraft.draftId);
  assert.equal(spoilersReview.comment, "Don't reply with spoilers");
  const mix = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Sam", body: "Don't comment on the mix, it sounds great"
  }, actor, now);
  const mixDraft = await service.draftReply("band-a", mix.recordedId, actor, now);
  const mixReply = mixDraft.items.find((item) => item.id === mix.recordedId).draft;
  assert.equal(mixReply.willReply, true);
  assert.doesNotMatch(mixReply.body, /asked for no more replies/);
  const mixReview = await service.commentReview("band-a", actor.operatorId, mixDraft.draftId);
  assert.equal(mixReview.comment, "Don't comment on the mix, it sounds great");
  const stopCommenting = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Quinn", body: "Stop commenting"
  }, actor, now);
  const stopCommentingDraft = await service.draftReply("band-a", stopCommenting.recordedId, actor, now);
  assert.equal(stopCommentingDraft.items.find((item) => item.id === stopCommenting.recordedId).draft.status, "skipped");
  await assert.rejects(
    service.commentReview("band-a", actor.operatorId, stopCommentingDraft.draftId),
    (error) => error.getStatus() === 404
  );
  const stopDming = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Drew", body: "Please stop DMing me"
  }, actor, now);
  const stopDmingDraft = await service.draftReply("band-a", stopDming.recordedId, actor, now);
  assert.equal(stopDmingDraft.items.find((item) => item.id === stopDming.recordedId).draft.status, "skipped");
  const stopSending = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Avery", body: "Stop sending me messages"
  }, actor, now);
  const stopSendingDraft = await service.draftReply("band-a", stopSending.recordedId, actor, now);
  assert.equal(stopSendingDraft.items.find((item) => item.id === stopSending.recordedId).draft.status, "skipped");
  const spoilersSend = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Eden", body: "Don't send me spoilers"
  }, actor, now);
  const spoilersSendDraft = await service.draftReply("band-a", spoilersSend.recordedId, actor, now);
  const spoilersSendReply = spoilersSendDraft.items.find((item) => item.id === spoilersSend.recordedId).draft;
  assert.equal(spoilersSendReply.willReply, true);
  assert.doesNotMatch(spoilersSendReply.body, /asked for no more replies/);
  const stopResponding = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Blair", body: "Don't respond to me"
  }, actor, now);
  const stopRespondingDraft = await service.draftReply("band-a", stopResponding.recordedId, actor, now);
  assert.equal(stopRespondingDraft.items.find((item) => item.id === stopResponding.recordedId).draft.status, "skipped");
  const stopWriting = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Harper", body: "Stop writing me"
  }, actor, now);
  const stopWritingDraft = await service.draftReply("band-a", stopWriting.recordedId, actor, now);
  assert.equal(stopWritingDraft.items.find((item) => item.id === stopWriting.recordedId).draft.status, "skipped");
  await assert.rejects(
    service.commentReview("band-a", actor.operatorId, stopWritingDraft.draftId),
    (error) => error.getStatus() === 404
  );
  const writeOff = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Sky", body: "Don't write me off"
  }, actor, now);
  const writeOffDraft = await service.draftReply("band-a", writeOff.recordedId, actor, now);
  const writeOffReply = writeOffDraft.items.find((item) => item.id === writeOff.recordedId).draft;
  assert.equal(writeOffReply.willReply, true);
  assert.doesNotMatch(writeOffReply.body, /asked for no more replies/);
  const writeOffReview = await service.commentReview("band-a", actor.operatorId, writeOffDraft.draftId);
  assert.equal(writeOffReview.comment, "Don't write me off");
  const spoilersRespond = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Remy", body: "Don't respond with spoilers"
  }, actor, now);
  const spoilersRespondDraft = await service.draftReply("band-a", spoilersRespond.recordedId, actor, now);
  const spoilersRespondReply = spoilersRespondDraft.items.find((item) => item.id === spoilersRespond.recordedId).draft;
  assert.equal(spoilersRespondReply.willReply, true);
  assert.doesNotMatch(spoilersRespondReply.body, /asked for no more replies/);
  const opted = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Please stop replying to my comments. Not interested."
  }, actor, now);
  const skipped = await service.draftReply("band-a", opted.recordedId, actor, now);
  assert.equal(skipped.items.find((item) => item.id === opted.recordedId).draft.status, "skipped");
  await assert.rejects(
    service.commentReview("band-a", actor.operatorId, skipped.draftId),
    (error) => error.getStatus() === 404
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("an owner edit cannot claim attendance the comment did not record", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const opened = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  await assert.rejects(
    service.reviseComment("band-a", drafted.draftId, {
      action: "edit", review: opened, reply: "Thanks, Casey! Glad you came out."
    }, actor),
    (error) => error.getStatus() === 400
  );
  assert.equal(db.replies.find((row) => row.id === drafted.draftId).body, opened.reply);
  const saved = await service.reviseComment("band-a", drafted.draftId, {
    action: "edit", review: opened, reply: "Thanks, Casey!"
  }, actor);
  const pending = await service.commentReview("band-a", actor.operatorId, saved.nextDraftId);
  assert.equal(pending.reply, "Thanks, Casey!");
  db.replies.find((row) => row.id === saved.nextDraftId).body = "Thanks for coming out tonight!";
  const claimed = await service.commentReview("band-a", actor.operatorId, saved.nextDraftId);
  assert.equal(claimed.reply, "Thanks for coming out tonight!");
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [saved.nextDraftId] }, actor, now, { reviewed: claimed }),
    (error) => error.getStatus() === 409 && /attendance or watching/.test(error.message)
  );
  assert.equal(db.approvals.length, 0);
  const attended = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Loved the set. I was at the show Saturday."
  }, actor, now);
  const attendedDraft = await service.draftReply("band-a", attended.recordedId, actor, now);
  const attendedReview = await service.commentReview("band-a", actor.operatorId, attendedDraft.draftId);
  assert.match(attendedReview.reply, /Thanks for coming/);
  assert.equal((await service.approveSelected(
    "band-a", { draftIds: [attendedDraft.draftId] }, actor, now, { reviewed: attendedReview }
  )).createdCount, 1);
  assert.equal(db.forbidden.length, 0);
});

test("a what-a compliment stays off the question path", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "What a show!"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const item = drafted.items.find((row) => row.id === recorded.recordedId);
  assert.equal(item.triage, "unknown");
  assert.equal(item.draft.willReply, true);
  assert.doesNotMatch(item.draft.body, /That is not on file/);
  const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(review.comment, "What a show!");
  assert.doesNotMatch(review.reply, /That is not on file/);
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("a greeting or how-compliment stays off the missing-fact question path", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  for (const body of ["How are you?", "How are you doing today?", "How cool is this song?", "Loved the set?"]) {
    const recorded = await service.recordItem("band-a", {
      platform: "facebook", kind: "comment", authorLabel: body, body
    }, actor, now);
    const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
    const item = drafted.items.find((row) => row.id === recorded.recordedId);
    assert.equal(item.draft.willReply, true);
    assert.doesNotMatch(item.draft.body, /That is not on file/);
    const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
    assert.equal(review.comment, body);
    assert.doesNotMatch(review.reply, /That is not on file/);
  }
  const doors = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "What time are doors?"
  }, actor, now);
  const doorsDraft = await service.draftReply("band-a", doors.recordedId, actor, now);
  assert.equal(doorsDraft.items.find((row) => row.id === doors.recordedId).triage, "question");
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("a thanks line with a later ask stays on the question path", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Loved the set. Encore?"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const item = drafted.items.find((row) => row.id === recorded.recordedId);
  assert.equal(item.triage, "question");
  assert.equal(item.draft.willReply, true);
  assert.match(item.draft.body, /That is not on file/);
  assert.doesNotMatch(item.draft.body, /^Thanks for the note\.$/);
  const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(review.comment, "Loved the set. Encore?");
  assert.match(review.reply, /That is not on file/);
  const thanksOnly = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Loved the set?"
  }, actor, now);
  const thanksDraft = await service.draftReply("band-a", thanksOnly.recordedId, actor, now);
  assert.equal(thanksDraft.items.find((row) => row.id === thanksOnly.recordedId).triage, "thanks");
  assert.doesNotMatch(thanksDraft.items.find((row) => row.id === thanksOnly.recordedId).draft.body, /That is not on file/);
  const commaAsk = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Morgan", body: "Loved the set, encore?"
  }, actor, now);
  const commaDraft = await service.draftReply("band-a", commaAsk.recordedId, actor, now);
  assert.equal(commaDraft.items.find((row) => row.id === commaAsk.recordedId).triage, "question");
  assert.match(commaDraft.items.find((row) => row.id === commaAsk.recordedId).draft.body, /That is not on file/);
  const setlistAsk = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Quinn", body: "Thanks, can you send the setlist?"
  }, actor, now);
  const setlistDraft = await service.draftReply("band-a", setlistAsk.recordedId, actor, now);
  const setlistItem = setlistDraft.items.find((row) => row.id === setlistAsk.recordedId);
  assert.equal(setlistItem.triage, "question");
  assert.match(setlistItem.draft.body, /Needs Jeff: setlist/);
  assert.doesNotMatch(setlistItem.draft.body, /^Thanks for the note\.$/);
  const praiseComma = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Avery", body: "Loved the set, so good?"
  }, actor, now);
  const praiseDraft = await service.draftReply("band-a", praiseComma.recordedId, actor, now);
  assert.equal(praiseDraft.items.find((row) => row.id === praiseComma.recordedId).triage, "thanks");
  assert.doesNotMatch(praiseDraft.items.find((row) => row.id === praiseComma.recordedId).draft.body, /That is not on file/);
  const namedPlay = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Play Free Bird"
  }, actor, now);
  const namedPlayDraft = await service.draftReply("band-a", namedPlay.recordedId, actor, now);
  assert.match(namedPlayDraft.items.find((row) => row.id === namedPlay.recordedId).draft.body, /Needs Jeff: Free Bird/);
  const venueThanks = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Morgan", body: "Great show at Harbor Light!"
  }, actor, now);
  const venueThanksDraft = await service.draftReply("band-a", venueThanks.recordedId, actor, now);
  const venueThanksItem = venueThanksDraft.items.find((row) => row.id === venueThanks.recordedId);
  assert.equal(venueThanksItem.triage, "thanks");
  assert.equal(venueThanksItem.draft.body, "Thanks for the note.");
  assert.doesNotMatch(venueThanksItem.draft.body, /Harbor Light|Needs Jeff/);
  const venueReview = await service.commentReview("band-a", actor.operatorId, venueThanksDraft.draftId);
  assert.equal(venueReview.comment, "Great show at Harbor Light!");
  assert.equal(venueReview.reply, "Thanks for the note.");
  const playDate = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "When do you play?"
  }, actor, now);
  const playDateDraft = await service.draftReply("band-a", playDate.recordedId, actor, now);
  const playDateItem = playDateDraft.items.find((row) => row.id === playDate.recordedId);
  assert.equal(playDateItem.triage, "question");
  assert.match(playDateItem.draft.body, /Needs Jeff: date/);
  const playDateReview = await service.commentReview("band-a", actor.operatorId, playDateDraft.draftId);
  assert.equal(playDateReview.comment, "When do you play?");
  assert.match(playDateReview.reply, /Needs Jeff: date/);
  db.client.socialVoiceProfile.findUnique = async () => ({
    voiceKey: "stalemate", confirmedFacts: ["Chicago, Friday."]
  });
  const comingOnFile = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Coming to Chicago?"
  }, actor, now);
  const comingOnFileDraft = await service.draftReply("band-a", comingOnFile.recordedId, actor, now);
  const comingOnFileItem = comingOnFileDraft.items.find((row) => row.id === comingOnFile.recordedId);
  assert.equal(comingOnFileItem.draft.needsJeff, false);
  assert.match(comingOnFileItem.draft.body, /Chicago, Friday/);
  assert.doesNotMatch(comingOnFileItem.draft.body, /Needs Jeff/);
  const comingReview = await service.commentReview("band-a", actor.operatorId, comingOnFileDraft.draftId);
  assert.equal(comingReview.comment, "Coming to Chicago?");
  assert.match(comingReview.reply, /Chicago, Friday/);
  db.client.socialVoiceProfile.findUnique = async ({ where }) => (
    where.artistId === "band-a" ? { voiceKey: "stalemate", confirmedFacts: ["Doors at seven.", `access_token=${token}`] } : null
  );
  const hiddenAsk = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Jamie", body: "Thanks, can you send the setlist"
  }, actor, now);
  const hiddenDraft = await service.draftReply("band-a", hiddenAsk.recordedId, actor, now);
  const hiddenItem = hiddenDraft.items.find((row) => row.id === hiddenAsk.recordedId);
  assert.equal(hiddenItem.triage, "thanks");
  assert.match(hiddenItem.draft.body, /Needs Jeff: setlist/);
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("a leftover reply stays skip-only when the comment now asks to stop", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const original = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(original.skipOnly, undefined);
  db.items[0].body = "Please stop messaging me";
  const held = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(held.skipOnly, true);
  assert.equal(held.reply, "");
  assert.equal(held.comment, "Please stop messaging me");
  const alerts = await service.commentAlerts("band-a", actor.operatorId);
  assert.equal(alerts.reviews.some((row) => row.draftId === drafted.draftId), true);
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [drafted.draftId] }, actor, now, { reviewed: original }),
    (error) => error.getStatus() === 409
  );
  const skipped = await service.reviseComment("band-a", drafted.draftId, { action: "skip", review: held }, actor);
  assert.equal(skipped.nextDraftId, null);
  const opted = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Please stop messaging me"
  }, actor, now);
  const skipDraft = await service.draftReply("band-a", opted.recordedId, actor, now);
  await assert.rejects(
    service.commentReview("band-a", actor.operatorId, skipDraft.draftId),
    (error) => error.getStatus() === 404
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("a leftover reply stays skip-only when the comment now reads as spam or a troll", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const original = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(original.skipOnly, undefined);
  db.items[0].body = "Buy followers";
  const held = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(held.skipOnly, true);
  assert.equal(held.reply, "");
  assert.equal(held.comment, "Buy followers");
  const alerts = await service.commentAlerts("band-a", actor.operatorId);
  assert.equal(alerts.reviews.some((row) => row.draftId === drafted.draftId), true);
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [drafted.draftId] }, actor, now, { reviewed: original }),
    (error) => error.getStatus() === 409
  );
  const skipped = await service.reviseComment("band-a", drafted.draftId, { action: "skip", review: held }, actor);
  assert.equal(skipped.nextDraftId, null);
  const troll = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Loved the set"
  }, actor, now);
  const trollDraft = await service.draftReply("band-a", troll.recordedId, actor, now);
  db.items.find((row) => row.id === troll.recordedId).body = "You guys are trash and you suck";
  const trollHeld = await service.commentReview("band-a", actor.operatorId, trollDraft.draftId);
  assert.equal(trollHeld.skipOnly, true);
  assert.equal(trollHeld.comment, "You guys are trash and you suck");
  const spam = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Promo", body: "Buy followers"
  }, actor, now);
  const skipDraft = await service.draftReply("band-a", spam.recordedId, actor, now);
  await assert.rejects(
    service.commentReview("band-a", actor.operatorId, skipDraft.draftId),
    (error) => error.getStatus() === 404
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("owner review follows the current comment wording, not a stale spam label", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Loved the show!"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  db.items[0].triage = "spam";
  db.items[0].needsReply = false;
  assert.equal((await service.listInbox("band-a")).items.find((row) => row.id === recorded.recordedId).triage, "thanks");
  const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(review.comment, "Loved the show!");
  assert.equal(review.skipOnly, undefined);
  const alerts = await service.commentAlerts("band-a", actor.operatorId);
  assert.equal(alerts.reviews.some((row) => row.draftId === drafted.draftId), true);
  assert.equal(JSON.stringify(alerts).includes("Loved the show!"), false);
  const spam = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Promo", body: "Buy followers"
  }, actor, now);
  const skipped = await service.draftReply("band-a", spam.recordedId, actor, now);
  await assert.rejects(
    service.commentReview("band-a", actor.operatorId, skipped.draftId),
    (error) => error.getStatus() === 404
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("a redraft uses the current comment wording, not a stale triage label", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Can I get a refund?"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const original = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  db.items[0].triage = "question";
  db.replies[0].body = "That is not on file.";
  assert.equal((await service.listInbox("band-a", "unknown")).items.some((row) => row.id === recorded.recordedId), true);
  assert.equal((await service.listInbox("band-a", "question")).items.some((row) => row.id === recorded.recordedId), false);
  const replayed = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Can I get a refund?"
  }, actor, now);
  assert.equal(replayed.recordedId, recorded.recordedId);
  assert.equal(replayed.items.find((row) => row.id === recorded.recordedId).triage, "unknown");
  assert.equal(db.replies[0].body, "That is not on file.");
  const stale = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(stale.skipOnly, true);
  assert.equal(stale.reply, "");
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [drafted.draftId] }, actor, now, { reviewed: original }),
    (error) => error.getStatus() === 409
  );
  const redrafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const item = redrafted.items.find((row) => row.id === recorded.recordedId);
  assert.equal(item.triage, "unknown");
  assert.match(item.draft.body, /Thanks for telling us/);
  assert.doesNotMatch(item.draft.body, /^That is not on file\.$/);
  assert.equal((await service.listInbox("band-a", "unknown")).items.some((row) => row.id === recorded.recordedId), true);
  const review = await service.commentReview("band-a", actor.operatorId, redrafted.draftId);
  assert.match(review.reply, /Thanks for telling us/);
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("phone-formatted opt-outs close the current reply and hold earlier comments and DMs", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const record = async (kind, body) => {
    const { recordedId } = await service.recordItem("band-a", {
      platform: "instagram", kind, authorLabel: "Casey", body
    }, actor, now);
    return service.draftReply("band-a", recordedId, actor, now);
  };
  const original = "Thanks, donʼt  stop believing";
  const comment = await record("comment", original);
  const reviewed = await service.commentReview("band-a", actor.operatorId, comment.draftId);
  assert.equal(reviewed.comment, original);
  assert.equal(reviewed.skipOnly, undefined);
  const dm = await record("dm", "Loved the set");

  const stop = await record("comment", "Thanks, donʼt\ncontact me");
  assert.equal(db.replies.find((row) => row.id === stop.draftId).status, "skipped");
  await assert.rejects(service.commentReview("band-a", actor.operatorId, stop.draftId),
    (error) => error.getStatus() === 404);
  const held = await service.commentReview("band-a", actor.operatorId, comment.draftId);
  assert.equal(held.skipOnly, true);
  assert.equal(held.reply, "");
  await assert.rejects(service.approveSelected("band-a", { draftIds: [comment.draftId] }, actor, now, { reviewed }),
    (error) => error.getStatus() === 409);
  await assert.rejects(service.approveSelected("band-a", { draftIds: [dm.draftId] }, actor, now),
    (error) => error.getStatus() === 409);
  assert.equal(db.approvals.length, 0);
  assert.deepEqual(db.forbidden, []);
});

test("a later opt-out keeps an earlier reply from that author skip-only", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const original = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(original.skipOnly, undefined);
  const edited = await service.reviseComment("band-a", drafted.draftId, {
    action: "edit", review: original, reply: "Thanks, Riley!"
  }, actor);
  const pending = await service.commentReview("band-a", actor.operatorId, edited.nextDraftId);
  assert.equal(pending.reply, "Thanks, Riley!");
  await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "riley", body: "Please stop messaging me"
  }, actor, now);
  const held = await service.commentReview("band-a", actor.operatorId, edited.nextDraftId);
  assert.equal(held.skipOnly, true);
  assert.equal(held.reply, "");
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [edited.nextDraftId] }, actor, now, { reviewed: pending }),
    (error) => error.getStatus() === 409
  );
  await assert.rejects(
    service.reviseComment("band-a", edited.nextDraftId, { action: "edit", review: pending, reply: "Thanks again!" }, actor),
    (error) => error.getStatus() === 409
  );
  const skipped = await service.reviseComment("band-a", edited.nextDraftId, { action: "skip", review: held }, actor);
  assert.equal(skipped.nextDraftId, null);
  const open = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Casey", body: "Loved the set"
  }, actor, now);
  const openDraft = await service.draftReply("band-a", open.recordedId, actor, now);
  const openReview = await service.commentReview("band-a", actor.operatorId, openDraft.draftId);
  await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Casey", body: "Please stop messaging me"
  }, actor, now);
  const stale = await service.commentReview("band-a", actor.operatorId, openDraft.draftId);
  assert.equal(stale.skipOnly, true);
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [openDraft.draftId] }, actor, now, { reviewed: openReview }),
    (error) => error.getStatus() === 409
  );
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [openDraft.draftId] }, actor, now),
    (error) => error.getStatus() === 409 && /owner review/.test(error.message)
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

test("a later opt-out keeps an earlier DM reply from that author from being approved", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Riley", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const reply = drafted.items.find((item) => item.id === recorded.recordedId).draft;
  assert.equal(reply.willReply, true);
  await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "riley", body: "Please stop messaging me"
  }, actor, now);
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [drafted.draftId] }, actor, now),
    (error) => error.getStatus() === 409 && /no more replies/.test(error.message)
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.replies.find((row) => row.id === drafted.draftId).status, "drafted");
  const redrafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const skipped = redrafted.items.find((item) => item.id === recorded.recordedId).draft;
  assert.equal(skipped.status, "skipped");
  assert.match(skipped.body, /asked for no more replies/);
  assert.equal((await service.approveSelected("band-a", { draftIds: [redrafted.draftId] }, actor, now)).createdCount, 1);
  const otherAuthor = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Other Riley", body: "Loved the set"
  }, actor, now);
  const otherDraft = await service.draftReply("band-a", otherAuthor.recordedId, actor, now);
  assert.equal((await service.approveSelected("band-a", { draftIds: [otherDraft.draftId] }, actor, now)).createdCount, 1);
  const otherBand = await service.recordItem("band-b", {
    platform: "facebook", kind: "dm", authorLabel: "Riley", body: "Loved the set"
  }, actor, now);
  const otherBandDraft = await service.draftReply("band-b", otherBand.recordedId, actor, now);
  assert.equal((await service.approveSelected("band-b", { draftIds: [otherBandDraft.draftId] }, actor, now)).createdCount, 1);
  assert.equal(db.forbidden.length, 0);
});

test("a DM draft that current rules would not write stays unapproved", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Riley", body: "Can I get a refund?"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  db.replies[0].body = "That is not on file.";
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [drafted.draftId] }, actor, now),
    (error) => error.getStatus() === 409 && /out of date/.test(error.message)
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.replies[0].status, "drafted");
  const redrafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const reply = redrafted.items.find((item) => item.id === recorded.recordedId).draft;
  assert.match(reply.body, /Thanks for telling us/);
  assert.doesNotMatch(reply.body, /^That is not on file\.$/);
  assert.equal((await service.approveSelected("band-a", { draftIds: [redrafted.draftId] }, actor, now)).createdCount, 1);
  assert.equal(db.forbidden.length, 0);
});

test("a skip DM draft that current rules would not write stays unapproved", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Riley", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  db.replies[0].body = "No reply. Marked as spam.";
  db.replies[0].status = "skipped";
  await assert.rejects(
    service.approveSelected("band-a", { draftIds: [drafted.draftId] }, actor, now),
    (error) => error.getStatus() === 409 && /out of date/.test(error.message)
  );
  assert.equal(db.approvals.length, 0);
  assert.equal(db.replies[0].status, "skipped");
  const redrafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const reply = redrafted.items.find((item) => item.id === recorded.recordedId).draft;
  assert.equal(reply.willReply, true);
  assert.doesNotMatch(reply.body, /^No reply\./);
  assert.equal((await service.approveSelected("band-a", { draftIds: [redrafted.draftId] }, actor, now)).createdCount, 1);
  const spam = await service.recordItem("band-a", {
    platform: "facebook", kind: "dm", authorLabel: "Spam Guest", body: "Buy followers now"
  }, actor, now);
  const spamDraft = await service.draftReply("band-a", spam.recordedId, actor, now);
  const skipped = spamDraft.items.find((item) => item.id === spam.recordedId).draft;
  assert.equal(skipped.status, "skipped");
  assert.match(skipped.body, /Marked as spam/);
  assert.equal((await service.approveSelected("band-a", { draftIds: [spamDraft.draftId] }, actor, now)).createdCount, 1);
  assert.equal(db.forbidden.length, 0);
});

test("a redraft of the current comment draft keeps owner review open", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Riley", body: "What time are doors?"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.match(review.reply, /Doors at seven/);
  const redrafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  assert.equal(redrafted.draftId, drafted.draftId);
  const again = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  assert.equal(again.reply, review.reply);
  assert.equal(again.skipOnly, undefined);
  assert.equal((await service.approveSelected("band-a", { draftIds: [drafted.draftId] }, actor, now, { reviewed: again })).createdCount, 1);
  assert.equal(db.replies[0].status, "approved");
  assert.equal(db.forbidden.length, 0);
});

test("a same-text re-paste after an owner skip keeps the comment closed", async () => {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const recorded = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Loved the set"
  }, actor, now);
  const drafted = await service.draftReply("band-a", recorded.recordedId, actor, now);
  const review = await service.commentReview("band-a", actor.operatorId, drafted.draftId);
  await service.reviseComment("band-a", drafted.draftId, { action: "skip", review }, actor);
  assert.equal(db.items[0].needsReply, false);
  const replayed = await service.recordItem("band-a", {
    platform: "facebook", kind: "comment", authorLabel: "Casey", body: "Loved the set"
  }, actor, now);
  assert.equal(replayed.recordedId, recorded.recordedId);
  assert.equal(db.items[0].needsReply, false);
  assert.equal(db.replies[0].status, "skipped");
  await assert.rejects(
    service.draftReply("band-a", recorded.recordedId, actor, now),
    (error) => error.getStatus() === 409
  );
  const alerts = await service.commentAlerts("band-a", actor.operatorId);
  assert.equal(alerts.reviews.length, 0);
  assert.equal(db.approvals.length, 0);
  assert.equal(db.forbidden.length, 0);
});

async function ownerFixture(body = "Loved the set") {
  const db = memory();
  db.client.$queryRaw = async () => [{ role: "owner", workflowNotifyPrefs: null }];
  const service = serviceFor(db);
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const { recordedId } = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Casey", body
  }, actor, now);
  const { draftId } = await service.draftReply("band-a", recordedId, actor, now);
  const read = id => service.commentReview("band-a", actor.operatorId, id);
  const review = await read(draftId);
  const revise = (snapshot, patch) =>
    service.reviseComment("band-a", snapshot.draftId, { review: snapshot, ...patch }, actor);
  const approve = reviewed => service.approveSelected("band-a", { draftIds: [reviewed.draftId] }, actor, now, { reviewed });
  return { db, service, actor, read, review, revise, approve };
}

test("a stale doors reply cannot be turned into a fresh owner edit", async () => {
  const { db, service, actor, read, review, revise, approve } = await ownerFixture("What time are doors?");
  assert.match(review.reply, /Doors at seven/);
  db.client.socialVoiceProfile.findUnique = async () => ({ voiceKey: "stalemate", confirmedFacts: ["Doors at eight."] });
  const stale = error => error.getStatus() === 409 && /out of date/.test(error.message);
  await assert.rejects(approve(review), stale);
  await assert.rejects(revise(review, { action: "edit", reply: review.reply + " Thanks!" }), stale);
  assert.equal(db.replies[0].id, review.draftId);
  assert.equal(db.items[0].ownerReviewOnly, false);
  assert.equal(db.audits.some(event => event.action === "social_inbox.owner_edited"), false);
  const held = await read(review.draftId);
  assert.equal(held.skipOnly, true);
  assert.equal(held.reply, "");
  await assert.rejects(revise(held, { action: "edit", reply: "Thanks!" }), stale);
  const fresh = await service.draftReply("band-a", review.itemId, actor, now);
  const current = await read(fresh.draftId);
  assert.match(current.reply, /Doors at eight/);
  assert.notEqual(current.draftId, review.draftId);
  const edit = await revise(current, { action: "edit", reply: current.reply + " Thanks!" });
  assert.equal((await approve(await read(edit.nextDraftId))).createdCount, 1);
  assert.equal(db.approvals.length, 1);
  assert.deepEqual(db.forbidden, []);
});

test("indented internal notes block an owner approval until removed", async () => {
  const { db, review, read, revise, approve } = await ownerFixture();
  const edit = await revise(review, { action: "edit", reply: "Check back.\n  Needs Jeff: doors" });
  const held = await read(edit.nextDraftId);
  await assert.rejects(approve(held), error => error.getStatus() === 409 && /missing facts/.test(error.message));
  assert.equal(db.approvals.length, 0);
  const clean = await revise(held, { action: "edit", reply: "Check back." });
  assert.equal((await approve(await read(clean.nextDraftId))).createdCount, 1);
  assert.deepEqual(db.forbidden, []);
});

test("a same-line internal note blocks an owner approval until removed", async () => {
  const { db, service, review, read, revise, approve } = await ownerFixture("What time are doors?");
  const edit = await revise(review, { action: "edit", reply: "That is not on file. Needs Jeff: doors" });
  const held = await read(edit.nextDraftId);
  const listed = (await service.listInbox("band-a")).items[0].draft;
  assert.equal(held.reply, "That is not on file. Needs Jeff: doors");
  assert.equal(held.skipOnly, undefined);
  assert.equal(listed.needsJeff, true);
  await assert.rejects(approve(held), error => error.getStatus() === 409 && /missing facts/.test(error.message));
  assert.equal(db.approvals.length, 0);
  const clean = await revise(held, { action: "edit", reply: "Doors at seven." });
  assert.equal((await approve(await read(clean.nextDraftId))).createdCount, 1);
  assert.deepEqual(db.forbidden, []);
});

test("a source key alone cannot replace delivery evidence or certify changed wording", async () => {
  const { db, service, review, approve } = await ownerFixture();
  const [raw] = db.replies;
  const listed = async () => (await service.listInbox("band-a")).items[0].draft;
  await approve(review);
  assert.equal((await listed()).status, "approved");
  const [saved] = db.approvals;
  raw.body += " Changed.";
  assert.equal((await listed()).status, "needs_check");
  raw.body = review.reply;
  saved.executionAttemptedAt = now;
  assert.equal((await listed()).status, "needs_check");
  saved.executionAttemptedAt = null;
  raw.approvalRequestId = null;
  raw.body += " Different.";
  for (const status of ["failed", "sent", "pending_approval", "drafted", "approved"]) {
    raw.status = status;
    const shown = await listed();
    assert.equal(shown.status, ["drafted", "approved"].includes(status) ? "needs_check" : status);
    assert.notEqual(shown.statusLabel, "Approved");
    assert.equal(shown.approvalRequestId, null);
    assert.equal(raw.status, status);
  }
  assert.equal(db.approvals.length, 1);
  assert.deepEqual(db.forbidden, []);
});

test("both serialized orders of owner approval and skip have exactly one winner", async () => {
  for (const skipFirst of [true, false]) {
    const { db, review, revise, approve } = await ownerFixture();
    const skip = () => revise(review, { action: "skip" });
    if (skipFirst) {
      await skip();
      await assert.rejects(approve(review), { status: 404 });
    } else {
      assert.equal((await approve(review)).createdCount, 1);
      await assert.rejects(skip(), { status: 409 });
      assert.equal((await approve(review)).createdCount, 0);
    }
    assert.equal(db.replies.length, 1);
    assert.equal(db.replies[0].status, skipFirst ? "skipped" : "approved");
    assert.equal(db.approvals.length, skipFirst ? 0 : 1);
    assert.equal(db.audits.filter(row => row.action === "social_inbox.owner_skipped").length, skipFirst ? 1 : 0);
    assert.equal(db.audits.filter(row => row.action === "social_inbox.approved").length, skipFirst ? 0 : 1);
    assert.deepEqual(db.forbidden, []);
  }
});

test("the DM sweep advances past full spam pages and still stops at the decision limit or a global hold", async () => {
  const db = memory();
  const actor = { label: "owner@example.test", operatorId: "owner" };
  const settings = { socialRepliesLevel: "AUTO_WITHIN_RULES", pausedAll: false };
  const service = new SocialInboxService(db.prisma, new AuditService(db.prisma), { settings: async () => ({ settings }) });
  const row = { artistId: "band-a", kind: "dm", ownerReviewOnly: false, receivedAt: now, needsReply: false, triage: "spam" };
  for (let i = 0; i < SOCIAL_INBOX_FETCH_CAP; i++) {
    db.items.push({ ...row, id: `a-${i}`, body: i % 2 ? "Buy followers" : "You suck" });
  }
  db.items.push({ ...row, id: "b-comment", kind: "comment", body: "Thanks!" },
    { ...row, id: "b-foreign", artistId: "band-b", body: "Thanks!" },
    { ...row, id: "b-owner", ownerReviewOnly: true, body: "Thanks!" });
  const add = i => db.items.push({ ...row, id: `c-${i}`, body: "Loved the set!" });
  add(100);
  let reason = "held";
  service.autoReplyIfAllowed = async (artistId, itemId) => {
    assert.equal(artistId, "band-a");
    return { itemId, executed: false, reason };
  };
  const sweep = () => service.processAutoReplies("band-a", actor, now);
  assert.deepEqual((await sweep()).results.map(r => r.itemId), ["c-100"]);
  for (let i = 101; i <= 152; i++) add(i);
  const batch = await sweep();
  assert.equal(batch.checked, 50);
  assert.equal(batch.results.at(-1).itemId, "c-149");
  reason = "daily_cap_reached";
  assert.equal((await sweep()).checked, 1);
  settings.pausedAll = true;
  assert.equal((await sweep()).checked, 0);
  assert.equal(db.approvals.length, 0);
  assert.deepEqual(db.forbidden, []);
});

test("Home and the inbox each batch approval evidence once, scoped to the band", async () => {
  const { db, service, actor, review } = await ownerFixture();
  const { recordedId } = await service.recordItem("band-a", {
    platform: "instagram", kind: "comment", authorLabel: "Taylor", body: "Great show!"
  }, actor, now);
  const { draftId } = await service.draftReply("band-a", recordedId, actor, now);
  const keys = [review.draftId, draftId].map(id => "social_reply:" + id).sort();
  db.approvals.push({ artistId: "band-b", sourceKey: keys[0] }, { artistId: "band-a", sourceKey: keys[1] });
  let reads = 0;
  const many = db.client.approvalRequest.findMany;
  db.client.approvalRequest.findUnique = async () => assert.fail("unexpected per-draft lookup");
  db.client.approvalRequest.findMany = async query => {
    reads++;
    assert.equal(query.where.artistId, "band-a");
    assert.deepEqual([...query.where.sourceKey.in].sort(), keys);
    return many(query);
  };
  const alerts = await service.commentAlerts("band-a", actor.operatorId);
  assert.equal(reads, 1);
  assert.deepEqual(alerts.reviews, [{ draftId: review.draftId, platform: "Instagram" }]);
  const list = await service.listInbox("band-a");
  assert.equal(reads, 2);
  assert.equal(list.items.find(item => item.draft.id === draftId).draft.status, "needs_check");
  assert.equal(list.items.find(item => item.draft.id === review.draftId).draft.status, "drafted");
});

test("bulk DMs share reads across platforms and a simulated receipt cannot replay as a manual approval", async () => {
  const db = memory();
  const service = serviceFor(db);
  const actor = { label: "member@example.test", operatorId: "member" };
  const draftIds = [];
  for (const platform of ["instagram", "facebook"]) {
    const { recordedId } = await service.recordItem("band-a", {
      platform, kind: "dm", authorLabel: "Casey", body: "Great show!"
    }, actor, now);
    draftIds.push((await service.draftReply("band-a", recordedId, actor, now)).draftId);
  }
  const reads = [];
  for (const [model, method] of [["artist", "findUnique"], ["socialVoiceProfile", "findUnique"],
    ["socialInboxItem", "findMany"], ["approvalRequest", "findMany"], ["approvalRequest", "findUnique"]]) {
    const original = db.client[model][method];
    db.client[model][method] = async query => {
      reads.push(model + "." + method);
      return original(query);
    };
  }
  const result = await service.approveSelected("band-a", { draftIds }, actor, now);
  assert.equal(result.createdCount, 2);
  assert.ok(result.list.items.every(row => row.draft.status === "approved"));
  assert.deepEqual(reads.sort(), ["approvalRequest.findMany", "approvalRequest.findMany", "artist.findUnique",
    "socialInboxItem.findMany", "socialInboxItem.findMany", "socialVoiceProfile.findUnique"]);
  const [approval] = db.approvals;
  const draft = db.replies.find(row => row.approvalRequestId === approval.id);
  approval.executionAttemptedAt = now;
  Object.assign(approval.payload, { automated: true, delivery: "simulated" });
  draft.sentExternalId = "simulated:" + draft.id;
  const listed = async () => (await service.listInbox("band-a")).items.find(item => item.draft.id === draft.id).draft;
  assert.equal((await listed()).statusLabel, "Simulated reply");
  await assert.rejects(service.approveSelected("band-a", { draftIds }, actor, now), { status: 409 });
  draft.sentExternalId = "other";
  assert.equal((await listed()).status, "needs_check");
  assert.equal(db.approvals.length, 2);
  assert.deepEqual(db.forbidden, []);
});
