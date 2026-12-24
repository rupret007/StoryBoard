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
const { classifySocialInbox, draftSocialInboxReply } = require("@storyboard/shared");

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
    const redactedDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/ctest9pm${suffix}/draft-reply`,
      payload: {}, headers: headers(member.id)
    });
    assert.equal(redactedDraft.statusCode, 200, redactedDraft.body);
    assert.equal(redactedDraft.json().items.find((item) => item.id === `ctest9pm${suffix}`).redacted, true);
    const redactedApprove = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [redactedDraft.json().draftId] }, headers: headers(member.id)
    });
    assert.equal(redactedApprove.statusCode, 409, redactedApprove.body);
    assert.match(redactedApprove.body, /could not be read/);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), 0);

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
      payload: { platform: "facebook", kind: "dm", authorLabel: "Fan", body: "What time are doors?" }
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
    assert.match(bookingDraft.body, /Date, room, and the offer/);
    assert.doesNotMatch(bookingDraft.body, /We'll look/);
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
    const tiktokDm = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "tiktok", kind: "dm", authorLabel: "Clip Guest", body: "Great show, thanks!" }
    });
    assert.equal(tiktokDm.statusCode, 200, tiktokDm.body);
    const tiktokDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/${tiktokDm.json().recordedId}/draft-reply`, payload: {}, headers: headers(member.id)
    });
    assert.equal(tiktokDraft.statusCode, 200, tiktokDraft.body);
    assert.equal(tiktokDraft.json().items.find((item) => item.id === tiktokDm.json().recordedId).manualReminder, true);
    const tiktokApprove = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [tiktokDraft.json().draftId] }, headers: headers(member.id)
    });
    assert.equal(tiktokApprove.statusCode, 409, tiktokApprove.body);
    assert.match(tiktokApprove.body, /does not reply on TikTok/);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), 0);

    const viewerDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/${bookingId}/draft-reply`, payload: {}, headers: headers(viewer.id)
    });
    assert.equal(viewerDraft.statusCode, 403);
    const foreignDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/${bookingId}/draft-reply`, payload: {},
      headers: headers(member.id, radDad.id)
    });
    assert.equal(foreignDraft.statusCode, 403);

    let bookingDraftId = bookingDraft.json().draftId;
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

    const heldBooking = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [bookingDraftId] }, headers: headers(member.id)
    });
    assert.equal(heldBooking.statusCode, 409, heldBooking.body);
    assert.match(heldBooking.body, /missing facts/);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), 0);
    await client.socialVoiceProfile.update({
      where: { artistId: stalemate.id }, data: { confirmedFacts: ["Doors at nine.", "June 12."] }
    });
    const bookingReady = await app.inject({
      method: "POST", url: `/manager/social-inbox/${bookingId}/draft-reply`, payload: {}, headers: headers(member.id)
    });
    assert.equal(bookingReady.statusCode, 200, bookingReady.body);
    assert.doesNotMatch(bookingReady.json().items.find((item) => item.id === bookingId).draft.body, /Needs Jeff:/);
    bookingDraftId = bookingReady.json().draftId;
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
    const laterGuest = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "facebook", kind: "dm", authorLabel: "Later Guest", body: "Loved the set" }
    });
    assert.equal(laterGuest.statusCode, 200, laterGuest.body);
    const laterDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/${laterGuest.json().recordedId}/draft-reply`, payload: {}, headers: headers(member.id)
    });
    assert.equal(laterDraft.statusCode, 200, laterDraft.body);
    const laterOptOut = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "facebook", kind: "dm", authorLabel: "later guest", body: "Please stop messaging me" }
    });
    assert.equal(laterOptOut.statusCode, 200, laterOptOut.body);
    const heldLater = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [laterDraft.json().draftId] }, headers: headers(member.id)
    });
    assert.equal(heldLater.statusCode, 409, heldLater.body);
    assert.match(heldLater.body, /no more replies/);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), 2);
    assert.equal((await client.socialReplyDraft.findUniqueOrThrow({ where: { id: laterDraft.json().draftId } })).status, "drafted");
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);
    const staleGuest = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "facebook", kind: "dm", authorLabel: "Stale Guest", body: "Can I get a refund?" }
    });
    assert.equal(staleGuest.statusCode, 200, staleGuest.body);
    const staleDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/${staleGuest.json().recordedId}/draft-reply`, payload: {}, headers: headers(member.id)
    });
    assert.equal(staleDraft.statusCode, 200, staleDraft.body);
    await client.socialReplyDraft.update({
      where: { id: staleDraft.json().draftId }, data: { body: "That is not on file." }
    });
    const heldStale = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [staleDraft.json().draftId] }, headers: headers(member.id)
    });
    assert.equal(heldStale.statusCode, 409, heldStale.body);
    assert.match(heldStale.body, /out of date/);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), 2);
    const staleSkip = await app.inject({
      method: "POST", url: "/manager/social-inbox", headers: headers(member.id),
      payload: { platform: "facebook", kind: "dm", authorLabel: "Stale Skip", body: "Loved the set" }
    });
    assert.equal(staleSkip.statusCode, 200, staleSkip.body);
    const staleSkipDraft = await app.inject({
      method: "POST", url: `/manager/social-inbox/${staleSkip.json().recordedId}/draft-reply`, payload: {}, headers: headers(member.id)
    });
    assert.equal(staleSkipDraft.statusCode, 200, staleSkipDraft.body);
    await client.socialReplyDraft.update({
      where: { id: staleSkipDraft.json().draftId },
      data: { body: "No reply. Marked as spam.", status: "skipped" }
    });
    const heldSkip = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [staleSkipDraft.json().draftId] }, headers: headers(member.id)
    });
    assert.equal(heldSkip.statusCode, 409, heldSkip.body);
    assert.match(heldSkip.body, /out of date/);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), 2);
    assert.equal((await client.socialReplyDraft.findUniqueOrThrow({ where: { id: staleSkipDraft.json().draftId } })).status, "skipped");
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

    // A bulk tap must stay refused. A redraft of the current matching draft may
    // return beside an owner approval, but those two phones must not create two
    // approvals or approve stale wording. An owner approval and a skip must not
    // both succeed.
    const raceOwner = await client.operator.create({ data: { email: `reply-race-${suffix}@example.test` } });
    operators.push(raceOwner.id);
    await client.artistMembership.create({
      data: { artistId: stalemate.id, operatorId: raceOwner.id, role: "owner" }
    });
    const raceDraft = draftSocialInboxReply({
      voice: "stalemate", triage: classifySocialInbox("What time are doors?"), platform: "facebook",
      message: "What time are doors?", confirmedFacts: ["Doors at nine."],
      excludeNames: ["Stalemate", "Jeff", "BandDuder"]
    });
    const comment = await client.socialInboxItem.create({
      data: {
        artistId: stalemate.id, platform: "facebook", kind: "comment", externalId: `race-${suffix}`,
        authorLabel: "Fan", body: "What time are doors?", triage: "question", needsReply: true
      }
    });
    const original = await client.socialReplyDraft.create({
      data: { inboxItemId: comment.id, body: raceDraft.body, status: raceDraft.status }
    });
    const bulkTap = await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [original.id] }, headers: headers(member.id)
    });
    assert.equal(bulkTap.statusCode, 409, bulkTap.body);
    const review = await app.inject({
      method: "GET", url: `/manager/social-inbox/comment-review/${original.id}`,
      headers: headers(raceOwner.id)
    });
    assert.equal(review.statusCode, 200, review.body);
    const beforeRace = await client.approvalRequest.count({ where: { artistId: stalemate.id } });
    const [tap, revision] = await Promise.all([
      app.inject({
        method: "POST", url: `/manager/social-inbox/comment-review/${original.id}/approve`,
        payload: review.json(), headers: headers(raceOwner.id)
      }),
      app.inject({
        method: "POST", url: `/manager/social-inbox/${comment.id}/draft-reply`,
        payload: {}, headers: headers(member.id)
      })
    ]);
    const remaining = await client.socialReplyDraft.findMany({ where: { inboxItemId: comment.id } });
    assert.equal(remaining.length, 1);
    const [reply] = remaining;
    assert.equal(tap.statusCode, 200, tap.body);
    assert.ok([200, 409].includes(revision.statusCode), revision.body);
    assert.equal(reply.id, original.id);
    assert.equal(reply.status, "approved");
    assert.match(reply.body, /Doors at nine/);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), beforeRace + 1);
    if (revision.statusCode === 200) assert.equal(revision.json().draftId, original.id);
    const skipRaceDraft = draftSocialInboxReply({
      voice: "stalemate", triage: classifySocialInbox("Loved the show!"), platform: "facebook",
      message: "Loved the show!", confirmedFacts: ["Doors at nine."],
      excludeNames: ["Stalemate", "Jeff", "BandDuder"]
    });
    const skipRaceItem = await client.socialInboxItem.create({
      data: {
        artistId: stalemate.id, platform: "facebook", kind: "comment", externalId: `skip-race-${suffix}`,
        authorLabel: "Skip Fan", body: "Loved the show!", triage: "thanks", needsReply: true
      }
    });
    const skipRaceOriginal = await client.socialReplyDraft.create({
      data: { inboxItemId: skipRaceItem.id, body: skipRaceDraft.body, status: skipRaceDraft.status }
    });
    const skipRaceReview = await app.inject({
      method: "GET", url: `/manager/social-inbox/comment-review/${skipRaceOriginal.id}`,
      headers: headers(raceOwner.id)
    });
    assert.equal(skipRaceReview.statusCode, 200, skipRaceReview.body);
    const beforeSkipRace = await client.approvalRequest.count({ where: { artistId: stalemate.id } });
    const [skipApprove, skipTap] = await Promise.all([
      app.inject({
        method: "POST", url: `/manager/social-inbox/comment-review/${skipRaceOriginal.id}/approve`,
        payload: skipRaceReview.json(), headers: headers(raceOwner.id)
      }),
      app.inject({
        method: "POST", url: `/manager/social-inbox/comment-review/${skipRaceOriginal.id}/revise`,
        payload: { action: "skip", review: skipRaceReview.json() }, headers: headers(raceOwner.id)
      })
    ]);
    const skipRemaining = await client.socialReplyDraft.findMany({ where: { inboxItemId: skipRaceItem.id } });
    assert.equal(skipRemaining.length, 1);
    const [skipReply] = skipRemaining;
    assert.equal([skipApprove.statusCode, skipTap.statusCode].filter((status) => status === 200).length, 1);
    if (skipApprove.statusCode === 200) {
      assert.equal(skipTap.statusCode, 409, skipTap.body);
      assert.equal(skipReply.id, skipRaceOriginal.id);
      assert.equal(skipReply.status, "approved");
      assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), beforeSkipRace + 1);
    } else {
      // Skip replaces the draft. The original id is now unavailable, as after an edit.
      assert.equal(skipApprove.statusCode, 404, skipApprove.body);
      assert.notEqual(skipReply.id, skipRaceOriginal.id);
      assert.equal(skipTap.statusCode, 200, skipTap.body);
      assert.equal(skipReply.status, "skipped");
      assert.equal(skipReply.approvalRequestId, null);
      assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), beforeSkipRace);
    }
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);

    // The Home alert contains just enough information to open one exact local decision.
    const owner = await client.operator.create({ data: { email: `reply-owner-${suffix}@example.test` } });
    const otherOwner = await client.operator.create({ data: { email: `reply-other-${suffix}@example.test` } });
    operators.push(owner.id, otherOwner.id);
    await client.artistMembership.createMany({ data: [
      { artistId: stalemate.id, operatorId: owner.id, role: "owner" },
      { artistId: radDad.id, operatorId: owner.id, role: "owner" },
      { artistId: stalemate.id, operatorId: otherOwner.id, role: "owner" }
    ] });
    const autoDraft = (body, platform = "instagram") => draftSocialInboxReply({
      voice: "stalemate", triage: classifySocialInbox(body), platform, message: body,
      confirmedFacts: ["Doors at nine."], excludeNames: ["Stalemate", "Jeff", "BandDuder"]
    });
    const fixture = async (externalId, overrides = {}) => {
      const body = typeof overrides.body === "string" ? overrides.body : "Loved the show!";
      const drafted = autoDraft(body, overrides.platform ?? "instagram");
      return client.socialInboxItem.create({
        data: {
          artistId: stalemate.id, platform: "instagram", kind: "comment", externalId,
          authorLabel: "Same Guest", body: "Loved the show!", triage: "thanks", needsReply: true,
          replies: { create: { body: drafted.body, status: drafted.status } }, ...overrides
        }, include: { replies: true }
      });
    };
    const firstBody = "Loved the show!  Thanks!";
    const firstDraft = autoDraft(firstBody);
    const first = await fixture("first", {
      authorLabel: "Same  Guest", body: firstBody,
      replies: { create: { body: firstDraft.body, status: firstDraft.status } }
    });
    const second = await fixture("second");
    const financial = await fixture("financial", { body: "Thanks, please send payment" });
    const id = first.replies[0].id;
    const nextId = second.replies[0].id;
    const unsure = await fixture("unsure", { body: "Do you have merch?" });
    const excluded = await Promise.all([
      fixture("private", { kind: "dm" }),
      fixture("foreign", { artistId: radDad.id }),
      fixture("sensitive", { authorLabel: "Stop Guest", body: "Please stop messaging me" }),
      fixture("phone-opt-out", { authorLabel: "Contact Guest", body: "Thanks, but don’t contact me" }),
      fixture("hidden-reply", { replies: { create: { status: "drafted", body: `Bearer ${token}` } } }),
      fixture("hidden", { body: `Bearer ${token}` }),
      fixture("skip", { body: "Buy followers", triage: "spam", needsReply: false }),
      fixture("failed", { replies: { create: { status: "failed", body: "Check this" } } })
    ]);
    const alertPath = "/manager/social-inbox/comment-alerts";
    const reviewPath = "/manager/social-inbox/comment-review/";
    const readReview = (path, who = owner.id, band = stalemate.id) => app.inject({
      method: "GET", url: path, headers: headers(who, band)
    });
    const decide = (payload, who = owner.id, draftId = id) => app.inject({
      method: "POST", url: reviewPath + draftId + "/approve", payload, headers: headers(who)
    });
    const alert = await readReview(alertPath);
    assert.equal(alert.statusCode, 200, alert.body);
    assert.doesNotMatch(alert.body, /Same Guest|Loved the show|Thanks for the note|Bearer/);
    const ids = alert.json().reviews.map(row => row.draftId);
    assert.ok(ids.includes(id) && ids.includes(nextId) && ids.includes(financial.replies[0].id) && ids.includes(unsure.replies[0].id));
    assert.equal((await readReview(reviewPath + financial.replies[0].id)).statusCode, 200);
    const unsureReview = await readReview(reviewPath + unsure.replies[0].id);
    assert.equal(unsureReview.statusCode, 200, unsureReview.body);
    assert.equal((await decide(unsureReview.json(), owner.id, unsure.replies[0].id)).statusCode, 409);
    assert.equal((await app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [financial.replies[0].id] }, headers: headers(member.id)
    })).statusCode, 409);
    assert.equal(new Set(ids).size, ids.length);
    for (const row of excluded) {
      assert.ok(!ids.includes(row.replies[0].id));
      assert.equal((await readReview(reviewPath + row.replies[0].id)).statusCode, 404);
    }
    const snapshot = (await readReview(reviewPath + id)).json();
    assert.equal(snapshot.itemId, first.id);
    assert.equal(snapshot.author, first.authorLabel);
    assert.equal(snapshot.comment, first.body);
    assert.equal((await decide({ ...snapshot, reply: `${snapshot.reply} ` })).statusCode, 409);
    assert.equal(snapshot.reply, first.replies[0].body);
    assert.equal((await readReview(reviewPath + id, owner.id, radDad.id)).statusCode, 404);
    const beforeCount = await client.approvalRequest.count({ where: { artistId: stalemate.id } });
    for (const person of [member, viewer]) {
      assert.equal((await readReview(alertPath, person.id)).statusCode, 403);
      assert.equal((await readReview(reviewPath + id, person.id)).statusCode, 403);
      assert.equal((await decide(snapshot, person.id)).statusCode, 403);
    }
    for (const forged of [{ draftId: id }, { ...snapshot, draftIds: [id, nextId] }, { ...snapshot, reply: "Different" },
      { ...snapshot, author: "Another guest" }, { ...snapshot, platform: "YouTube" }, { ...snapshot, artistId: radDad.id }]) {
      assert.equal((await decide(forged)).statusCode, 409);
    }
    assert.equal((await decide(snapshot, otherOwner.id)).statusCode, 409);
    assert.equal((await decide(snapshot, owner.id, nextId)).statusCode, 409);
    await client.socialInboxItem.update({ where: { id: first.id }, data: { body: "I changed my comment." } });
    assert.equal((await decide(snapshot)).statusCode, 409);
    await client.socialInboxItem.update({ where: { id: first.id }, data: { body: first.body } });
    const where = { operatorId_artistId: { operatorId: owner.id, artistId: stalemate.id } };
    await client.artistMembership.update({ where, data: { role: "member" } });
    assert.equal((await decide(snapshot)).statusCode, 403);
    // A demotion after controller authorization must still fail under the transaction lock.
    const service = app.get(SocialInboxService);
    await assert.rejects(service.approveSelected(stalemate.id, { draftIds: [id] },
      { label: owner.email, operatorId: owner.id }, new Date(), { reviewed: snapshot }),
      error => error.getStatus() === 403);
    const { defaultWorkflowNotifyPrefs } = require("@storyboard/shared");
    await client.artistMembership.update({ where, data: {
      role: "owner", workflowNotifyPrefs: { ...defaultWorkflowNotifyPrefs, approvals: { inApp: false, email: true } }
    } });
    assert.deepEqual((await readReview(alertPath)).json().reviews, []);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), beforeCount);
    const race = await Promise.all([decide(snapshot), decide(snapshot)]);
    for (const result of race) assert.equal(result.statusCode, 200, result.body);
    const receipts = race.map(result => result.json()).sort((a, b) => a.createdCount - b.createdCount);
    assert.deepEqual(receipts, [0, 1].map(createdCount => ({
      artistId: stalemate.id, draftId: id, createdCount, sends: false, externalWrites: false
    })));
    assert.equal((await readReview(reviewPath + id)).statusCode, 404);
    const remainingAlerts = (await readReview(alertPath, otherOwner.id)).json().reviews.map(row => row.draftId);
    assert.ok(!remainingAlerts.includes(id) && remainingAlerts.includes(nextId));
    assert.equal((await client.socialReplyDraft.findUniqueOrThrow({ where: { id: nextId } })).status, "drafted");
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), beforeCount + 1);
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);

    // The saved approval stays tied to the exact wording, even if a row is changed outside the inbox.
    const bound = await client.approvalRequest.findFirstOrThrow({
      where: { artistId: stalemate.id, sourceKey: `social_reply:${id}` }
    });
    assert.equal(bound.payload.commentBinding.version, "comment_review_binding_v1");
    assert.match(bound.payload.commentBinding.sha256, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(bound.payload), /Same\s+Guest|Loved the show|Thanks for the note/);
    const receipt = await client.auditEvent.findFirstOrThrow({
      where: { artistId: stalemate.id, action: "social_inbox.approved", aggregateId: first.id }
    });
    assert.equal(receipt.actorOperatorId, owner.id);
    assert.deepEqual(receipt.metadata.approvals, [{ id: bound.id, draftId: id }]);
    const replayOwner = (payload = snapshot) => decide(payload);
    const replayBulk = () => app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [id] }, headers: headers(member.id)
    });
    const setComment = (body) => client.socialInboxItem.update({ where: { id: first.id }, data: { body } });
    const setReply = (body) => client.socialReplyDraft.update({ where: { id }, data: { body } });
    const intactOwner = await replayOwner();
    assert.equal(intactOwner.statusCode, 200, intactOwner.body);
    assert.equal(intactOwner.json().createdCount, 0);
    assert.equal(intactOwner.json().sends, false);
    for (const [set, original] of [[setComment, first.body], [setReply, first.replies[0].body]]) {
      // Even a collapsed space is different wording.
      await set(`${original} `);
      assert.equal((await replayOwner()).statusCode, 409);
      assert.equal((await replayOwner({ ...snapshot, comment: `${first.body} `, reply: `${first.replies[0].body} ` })).statusCode, 409);
      assert.equal((await replayBulk()).statusCode, 409);
      await set(original);
      const intact = await replayOwner();
      assert.equal(intact.statusCode, 200, intact.body);
      assert.equal(intact.json().createdCount, 0);
    }
    const { commentBinding, ...unboundPayload } = bound.payload;
    assert.equal(commentBinding.version, "comment_review_binding_v1");
    await client.approvalRequest.update({
      where: { id: bound.id }, data: { payload: unboundPayload }
    });
    assert.equal((await replayOwner()).statusCode, 409);
    assert.equal((await replayBulk()).statusCode, 409);
    await client.approvalRequest.update({ where: { id: bound.id }, data: { payload: bound.payload } });
    await client.artistMembership.update({ where, data: { role: "member" } });
    assert.equal((await replayOwner()).statusCode, 403);
    await client.artistMembership.update({ where, data: { role: "owner" } });
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), beforeCount + 1);

    // A hand edit is a new, private decision. Neither the old button nor bulk approval can authorize it.
    const revise = (review, patch, who = owner.id) => app.inject({
      method: "POST", url: reviewPath + review.draftId + "/revise", headers: headers(who), payload: { review, ...patch }
    });
    const initialReview = (await readReview(reviewPath + nextId)).json();
    const edit = { action: "edit", reply: "Thanks, Casey!" };
    assert.equal((await revise(initialReview, edit, member.id)).statusCode, 403);
    assert.equal((await revise(initialReview, edit, otherOwner.id)).statusCode, 409);
    assert.equal((await revise({ ...initialReview, comment: "Something different" }, edit)).statusCode, 409);
    for (const invalid of [
      { ...edit, reply: "Not sure" }, { ...edit, reply: "Not  sure" }, { ...edit, reply: "Not\nsure" }, { ...edit, reply: "Possibly" }, { ...edit, reply: "ＴＢＤ" },
      { action: "skip", reply: "not allowed" }, { ...edit, approve: true },
      { action: "edit", reply: " " }, { action: "edit", reply: "x".repeat(1001) },
      { action: "edit", reply: `Bearer ${token}` }, { action: "edit", reply: "Pay us $500." },
      { action: "edit", reply: "Thanks, Casey! Glad you came out." }
    ]) {
      assert.equal((await revise(initialReview, invalid)).statusCode, 400);
    }
    assert.equal((await readReview(reviewPath + nextId)).statusCode, 200);
    const edits = await Promise.all([revise(initialReview, edit), revise(initialReview, edit)]);
    assert.deepEqual(edits.map(result => result.statusCode).sort(), [200, 409]);
    const changedId = edits.find(result => result.statusCode === 200).json().nextDraftId;
    assert.ok(changedId && changedId !== nextId);
    assert.equal((await decide(initialReview, owner.id, nextId)).statusCode, 404);
    assert.equal((await readReview(reviewPath + nextId)).statusCode, 404);
    const changed = (await readReview(reviewPath + changedId)).json();
    assert.equal(changed.reply, edit.reply);
    const bulk = (draftId) => app.inject({
      method: "POST", url: "/manager/social-inbox/approve-selected",
      payload: { draftIds: [draftId] }, headers: headers(member.id)
    });
    assert.equal((await bulk(changedId)).statusCode, 409);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), beforeCount + 1);
    assert.equal((await decide(changed, owner.id, changedId)).statusCode, 200);
    const finalDraft = await client.socialReplyDraft.findUniqueOrThrow({ where: { id: changedId } });
    assert.equal(finalDraft.body, edit.reply);
    assert.equal(finalDraft.status, "approved");
    const toSkip = await fixture("skip-this");
    const target = (await readReview(reviewPath + toSkip.replies[0].id)).json();
    const skip = await revise(target, { action: "skip" });
    assert.equal(skip.statusCode, 200, skip.body);
    assert.equal(skip.json().nextDraftId, null);
    assert.equal((await revise(target, edit)).statusCode, 409);
    assert.equal((await decide(target, owner.id, target.draftId)).statusCode, 404);
    const skipped = await client.socialInboxItem.findUniqueOrThrow({ where: { id: toSkip.id }, include: { replies: true } });
    assert.equal(skipped.needsReply, false);
    assert.equal(skipped.replies[0].status, "skipped");
    assert.equal((await bulk(skipped.replies[0].id)).statusCode, 409);
    assert.equal(await client.approvalRequest.count({ where: { artistId: stalemate.id } }), beforeCount + 2);
    assert.equal(await client.socialSendLog.count({ where: { artistId: { in: artists } } }), 0);
    const decisions = await client.auditEvent.findMany({
      where: { artistId: stalemate.id, actorOperatorId: owner.id, action: { in: ["social_inbox.owner_skipped", "social_inbox.owner_edited"] } }
    });
    assert.deepEqual(decisions.map(row => [row.action, row.aggregateId]).sort(), [
      ["social_inbox.owner_edited", changedId], ["social_inbox.owner_skipped", skipped.replies[0].id]
    ]);
    assert.doesNotMatch(JSON.stringify(decisions), /Casey|Same Guest|Loved the show/);
  } finally {
    await app.close();
  }
});
