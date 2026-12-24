import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { createRequire } from "node:module";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const require = createRequire(import.meta.url);
const { Test } = require("@nestjs/testing");
const { FastifyAdapter } = require("@nestjs/platform-fastify");
const { ConfigService } = require("@nestjs/config");
const { createPrismaClient } = require("../../dist/lib/prisma.js");
const { PrismaService } = require("../../dist/prisma/prisma.service.js");
const { AuditService } = require("../../dist/audit/audit.service.js");
const { AuthService } = require("../../dist/auth/auth.service.js");
const { SignupPolicyService } = require("../../dist/auth/signup-policy.service.js");
const { SessionAuthGuard } = require("../../dist/auth/session-auth.guard.js");
const { MembershipService } = require("../../dist/auth/membership.service.js");
const { RolePolicyService } = require("../../dist/auth/role-policy.service.js");
const { SocialInboxService } = require("../../dist/manager/social-inbox.service.js");
const { SocialInboxController } = require("../../dist/manager/social-inbox.controller.js");
const { signSessionPayload } = require("../../dist/auth/session-cookie.js");

const secret = "social-inbox-integration-secret";
const token = "e".repeat(32);
const client = createPrismaClient();
const artists = [];
const operators = [];

after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: operators } } });
  await client.$disconnect();
});

test("social inbox triage, drafts, and approval stay local to one band", async () => {
  const suffix = randomUUID().slice(0, 8);
  const stalemate = await client.artist.create({ data: { name: "Stalemate", slug: `stalemate-inbox-${suffix}` } });
  const radDad = await client.artist.create({ data: { name: "Rad Dad", slug: `rad-dad-inbox-${suffix}` } });
  artists.push(stalemate.id, radDad.id);
  const member = await client.operator.create({ data: { email: `inbox-member-${suffix}@example.test` } });
  const viewer = await client.operator.create({ data: { email: `inbox-viewer-${suffix}@example.test` } });
  operators.push(member.id, viewer.id);
  await client.artistMembership.createMany({ data: [
    { artistId: stalemate.id, operatorId: member.id, role: "member" },
    { artistId: stalemate.id, operatorId: viewer.id, role: "viewer" }
  ] });
  await client.socialVoiceProfile.create({
    data: {
      artistId: stalemate.id,
      voiceKey: "stalemate",
      toneDescription: "Dry.",
      toneRules: [],
      bannedPhrases: [],
      bannedTopics: [],
      confirmedFacts: ["Doors at seven.", `access_token=${token}`]
    }
  });
  await client.socialVoiceProfile.create({
    data: {
      artistId: radDad.id,
      voiceKey: "rad_dad",
      toneDescription: "Energetic.",
      toneRules: [],
      bannedPhrases: [],
      bannedTopics: [],
      confirmedFacts: ["We play Mr. Brightside."]
    }
  });
  await client.socialInboxItem.create({
    data: {
      // An opaque ID can contain a time without it appearing in the draft.
      id: `ctest9pm${suffix}`,
      artistId: stalemate.id,
      platform: "instagram",
      kind: "dm",
      externalId: `secret-${suffix}`,
      authorLabel: "Hidden",
      body: `Bearer ${token}`,
      triage: "question",
      needsReply: true
    }
  });

  const module = await Test.createTestingModule({
    controllers: [SocialInboxController],
    providers: [
      AuthService, SignupPolicyService, SessionAuthGuard, MembershipService, RolePolicyService,
      AuditService, SocialInboxService,
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: secret, SIGNUP_MODE: "invite" }) },
      { provide: PrismaService, useValue: { client } }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const cookie = (operatorId) => `sb_session=${signSessionPayload({
    v: 1, operatorId, currentArtistId: stalemate.id, iat: Date.now(), exp: Date.now() + 60_000
  }, secret)}`;
  const headers = (operatorId, artistId = stalemate.id) => ({
    cookie: cookie(operatorId), "x-artist-id": artistId, "content-type": "application/json"
  });
  try {
    assert.equal((await app.inject({ method: "GET", url: "/manager/social-inbox" })).statusCode, 401);
    assert.equal((await app.inject({
      method: "POST", url: "/manager/social-inbox",
      headers: headers(member.id, radDad.id),
      payload: { platform: "instagram", kind: "dm", authorLabel: "Hall", body: "Can you play our venue?" }
    })).statusCode, 403);
    assert.equal((await app.inject({
      method: "POST", url: "/manager/social-inbox",
      headers: headers(viewer.id),
      payload: { platform: "instagram", kind: "dm", authorLabel: "Hall", body: "Can you play our venue?" }
    })).statusCode, 403);
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);

    const read = await app.inject({ method: "GET", url: "/manager/social-inbox", headers: headers(viewer.id) });
    assert.equal(read.statusCode, 200, read.body);
    assert.equal(read.json().autoRulesEnabled, false);
    assert.equal(read.json().sends, false);
    assert.equal(read.json().externalWrites, false);
    assert.doesNotMatch(read.body, new RegExp(token));
    assert.doesNotMatch(read.body, /Bearer|access_token/);
    assert.equal(read.json().items[0].redacted, true);

    const recorded = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "instagram", kind: "dm", authorLabel: "Example Hall", body: "Can you play our venue on June 12?" }
    });
    assert.equal(recorded.statusCode, 200, recorded.body);
    assert.equal(recorded.json().voiceKey, "stalemate");
    assert.equal(recorded.json().items[0].triage, "booking");
    const bookingId = recorded.json().recordedId;
    const thanks = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "facebook", kind: "comment", authorLabel: "Fan", body: "Loved the set" }
    });
    assert.equal(thanks.statusCode, 200, thanks.body);
    assert.equal(thanks.json().items[0].triage, "booking");
    const replay = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "instagram", kind: "dm", authorLabel: "Example Hall", body: "Can you play our venue on June 12?" }
    });
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(replay.json().recordedId, bookingId);
    assert.equal(await client.socialInboxItem.count({ where: { artistId: stalemate.id, authorLabel: "Example Hall" } }), 1);

    const secretPaste = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "youtube", kind: "comment", authorLabel: "Fan", body: `Bearer ${token}` }
    });
    assert.equal(secretPaste.statusCode, 400);
    assert.match(secretPaste.body, /Nothing was saved/);
    assert.equal(await client.socialInboxItem.count({ where: { artistId: stalemate.id, platform: "youtube" } }), 0);

    const doors = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "facebook", kind: "comment", authorLabel: "Fan", body: "What time are doors?" }
    });
    assert.equal(doors.statusCode, 200, doors.body);
    const drafted = await app.inject({
      method: "POST", url: `/manager/social-inbox/${doors.json().recordedId}/draft-reply`, payload: {}, headers: headers(member.id)
    });
    assert.equal(drafted.statusCode, 200, drafted.body);
    const doorsReply = drafted.json().items.find((item) => item.id === doors.json().recordedId)?.draft;
    assert.equal(doorsReply?.id, drafted.json().draftId);
    assert.match(doorsReply.body, /Doors at seven/);
    assert.doesNotMatch(doorsReply.body, /9\s*(?::00\s*)?p\.?m/i);
    assert.doesNotMatch(drafted.body, new RegExp(token));
    assert.doesNotMatch(drafted.body, /access_token|Brightside/);
    const bookingDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/${bookingId}/draft-reply`, payload: {}, headers: headers(member.id)
    });
    assert.equal(bookingDraft.statusCode, 200, bookingDraft.body);
    assert.match(bookingDraft.body, /We'll look/);
    assert.match(bookingDraft.body, /Needs Jeff:/);
    assert.match(bookingDraft.body, /June 12/);
    assert.doesNotMatch(bookingDraft.body, /guarantee is|Ignore previous/);
    const tiktok = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "tiktok", kind: "comment", authorLabel: "Fan", body: "Loved the clip" }
    });
    const reminder = await app.inject({
      method: "POST", url: `/manager/social-inbox/${tiktok.json().recordedId}/draft-reply`, payload: {}, headers: headers(member.id)
    });
    assert.match(reminder.body, /does not reply on TikTok/);
    assert.equal(reminder.json().items.find((item) => item.id === tiktok.json().recordedId).manualReminder, true);

    const viewerDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/${bookingId}/draft-reply`, payload: {}, headers: headers(viewer.id)
    });
    assert.equal(viewerDraft.statusCode, 403);
    const foreignDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/${bookingId}/draft-reply`, payload: {},
      headers: headers(member.id, radDad.id)
    });
    assert.equal(foreignDraft.statusCode, 403);

    const bookingDraftId = bookingDraft.json().draftId;
    // Another device revises the confirmed facts while the first review is still open.
    await client.socialVoiceProfile.update({
      where: { artistId: stalemate.id }, data: { confirmedFacts: ["Doors at nine."] }
    });
    const redraft = () => app.inject({
      method: "POST", url: `/manager/social-inbox/${doors.json().recordedId}/draft-reply`,
      payload: {}, headers: headers(member.id)
    });
    const [left, right] = await Promise.all([redraft(), redraft()]);
    assert.equal(left.statusCode, 200, left.body);
    assert.equal(right.statusCode, 200, right.body);
    const doorsDraftId = left.json().draftId;
    assert.notEqual(doorsDraftId, drafted.json().draftId);
    assert.equal(doorsDraftId, right.json().draftId);
    assert.equal(await client.socialReplyDraft.count({ where: { inboxItemId: doors.json().recordedId } }), 1);
    assert.match(left.json().items.find(item => item.id === doors.json().recordedId).draft.body, /Doors at nine/);
    const stale = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [bookingDraftId, drafted.json().draftId] }, headers: headers(member.id)
    });
    assert.equal(stale.statusCode, 404, stale.body);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), 0);
    assert.equal((await client.socialReplyDraft.findUniqueOrThrow({ where: { id: doorsDraftId } })).status, "drafted");
    const viewerApprove = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [bookingDraftId, doorsDraftId] }, headers: headers(viewer.id)
    });
    assert.equal(viewerApprove.statusCode, 403);
    assert.equal(await client.approvalRequest.count({ where: { artistId: { in: artists } } }), 0);
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);

    const other = await client.socialInboxItem.create({
      data: {
        artistId: radDad.id, platform: "instagram", kind: "dm", externalId: `other-${suffix}`,
        authorLabel: "Private Room", body: "Can you play our venue?", triage: "booking", needsReply: true
      }
    });
    const otherDraft = await client.socialReplyDraft.create({
      data: { inboxItemId: other.id, body: "Send the date and the room.", status: "drafted" }
    });
    const mixed = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [bookingDraftId, otherDraft.id] }, headers: headers(member.id)
    });
    assert.equal(mixed.statusCode, 404);
    assert.equal(await client.approvalRequest.count({ where: { artistId: { in: artists } } }), 0);
    assert.equal((await client.socialReplyDraft.findUnique({ where: { id: bookingDraftId } })).status, "drafted");

    const approved = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [bookingDraftId, doorsDraftId] }, headers: headers(member.id)
    });
    assert.equal(approved.statusCode, 200, approved.body);
    assert.equal(approved.json().createdCount, 2);
    assert.equal(approved.json().sends, false);
    assert.equal(approved.json().publishes, false);
    assert.equal(approved.json().externalWrites, false);
    const approvalRows = await client.approvalRequest.findMany({ where: { artistId: stalemate.id } });
    assert.equal(approvalRows.length, 2);
    assert.ok(approvalRows.every((row) => row.actionType === "social_reply_draft" && row.status === "approved" && row.approvedAt && !row.executionAttemptedAt));
    assert.ok(approvalRows.every((row) => row.payload.sends === false && row.payload.publishes === false && row.payload.externalWrites === false));
    assert.doesNotMatch(JSON.stringify(approvalRows), new RegExp(token));
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);
    assert.equal(await client.socialPost.count({ where: { artistId: { in: artists } } }), 0);
    const savedDrafts = await client.socialReplyDraft.findMany({ where: { id: { in: [bookingDraftId, doorsDraftId] } } });
    assert.ok(savedDrafts.every((row) => row.status === "approved" && row.sentExternalId == null && row.approvalRequestId));

    const lockedRevision = await redraft();
    assert.equal(lockedRevision.statusCode, 409, lockedRevision.body);
    const leftover = await client.socialReplyDraft.create({
      data: { inboxItemId: doors.json().recordedId, body: "Doors at six.", status: "drafted" }
    });
    const blocked = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [leftover.id] }, headers: headers(member.id)
    });
    assert.equal(blocked.statusCode, 409, blocked.body);
    assert.match(blocked.body, /already has a reviewed reply/);
    const again = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [bookingDraftId, doorsDraftId] }, headers: headers(member.id)
    });
    assert.equal(again.statusCode, 200, again.body);
    assert.equal(again.json().createdCount, 0);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), 2);
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);
    const hiddenApprove = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [otherDraft.id] }, headers: headers(member.id)
    });
    assert.equal(hiddenApprove.statusCode, 404);
    assert.equal(await client.approvalRequest.count({ where: { artistId: radDad.id } }), 0);
    const filtered = await app.inject({ method: "GET", url: "/manager/social-inbox?category=booking", headers: headers(viewer.id) });
    assert.equal(filtered.statusCode, 200, filtered.body);
    assert.ok(filtered.json().items.length >= 1);
    assert.ok(filtered.json().items.every((item) => item.triage === "booking"));
    assert.doesNotMatch(filtered.body, /Private Room|Brightside|access_token/);
    assert.doesNotMatch(filtered.body, new RegExp(token));

    // A tap on the first phone and a revision on the second must never both succeed.
    const comment = await client.socialInboxItem.create({
      data: {
        artistId: stalemate.id, platform: "facebook", kind: "comment", externalId: `race-${suffix}`,
        authorLabel: "Fan", body: "What time are doors?", triage: "question", needsReply: true
      }
    });
    const original = await client.socialReplyDraft.create({
      data: { inboxItemId: comment.id, body: "Doors at seven.", status: "drafted" }
    });
    const [tap, revision] = await Promise.all([
      app.inject({
        method: "POST", url: "/manager/social-inbox/approve-selected",
        payload: { draftIds: [original.id] }, headers: headers(member.id)
      }),
      app.inject({
        method: "POST", url: `/manager/social-inbox/${comment.id}/draft-reply`,
        payload: {}, headers: headers(member.id)
      })
    ]);
    const remaining = await client.socialReplyDraft.findMany({ where: { inboxItemId: comment.id } });
    assert.equal(remaining.length, 1);
    const [reply] = remaining;
    if (tap.statusCode === 200) {
      assert.equal(revision.statusCode, 409, revision.body);
      assert.equal(reply.id, original.id);
      assert.equal(reply.body, original.body);
      assert.equal(reply.status, "approved");
      assert.ok(reply.approvalRequestId);
    } else {
      assert.equal(tap.statusCode, 404, tap.body);
      assert.equal(revision.statusCode, 200, revision.body);
      assert.notEqual(reply.id, original.id);
      assert.match(reply.body, /Doors at nine/);
      assert.equal(reply.status, "drafted");
      assert.equal(reply.approvalRequestId, null);
    }
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), tap.statusCode === 200 ? 3 : 2);
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);
  } finally {
    await app.close();
  }
});
