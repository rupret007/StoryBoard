import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";

const require = createRequire(import.meta.url);
const { SocialBandController } = require("../dist/social/social-band.controller.js");
const { SocialBandService } = require("../dist/social/social-band.service.js");
const { AuthService } = require("../dist/auth/auth.service.js");
const { SignupPolicyService } = require("../dist/auth/signup-policy.service.js");
const { SessionAuthGuard } = require("../dist/auth/session-auth.guard.js");
const { MembershipService } = require("../dist/auth/membership.service.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { signSessionPayload } = require("../dist/auth/session-cookie.js");
const { PrismaService } = require("../dist/prisma/prisma.service.js");
const { parseCsv } = require("../dist/common/csv.js");

function post(id, { artistId = "band-a", status = "approved", at = "2026-03-12T17:00:00Z", photo = false, captions = {} } = {}) {
  const targets = [
    { targetId: id + "-fb", platform: "facebook", enabled: true, caption: captions.facebook ?? id, tags: [] },
    { targetId: id + "-ig", platform: "instagram", enabled: photo, caption: captions.instagram ?? '=1+2, "Encore"\nTonight', tags: [] }
  ];
  const mediaAsset = photo ? {
    artistId, id: "photo", filename: "show, live.jpg", kind: "photo", storageKey: "private/path", updatedAt: new Date(at)
  } : null;
  const payload = {
    postId: id, voiceKey: "unknown", adapterMode: "mock", targets,
    ...(photo && { mediaKind: "photo", mediaBinding: {
      id: "photo", version: mediaAsset.updatedAt.getTime(), storageKey: mediaAsset.storageKey,
      mediaType: "image/jpeg", byteSize: 123
    } })
  };
  return {
    id, artistId, voiceKey: payload.voiceKey, mediaAsset, event: null, approvalRequestId: "approval-" + id,
    status: "pending_approval", targets: targets.map(({ targetId, ...row }) => ({ ...row, id: targetId, account: null })),
    approval: {
      id: "approval-" + id, artistId, status, actionType: "social_post_batch", sourceKey: "social_post:" + id,
      approvedAt: new Date(at), approvedSnapshot: { actionType: "social_post_batch", payload }
    }
  };
}

test("download the open band's approved month in local time without social accounts", async (t) => {
  const changed = post("edited after approval");
  changed.targets[0].caption = "Unapproved edit";
  const foreignPhoto = post("wrong photo", { photo: true });
  foreignPhoto.mediaAsset.artistId = "band-b";
  // Pasting a public URL saves its last slash-delimited segment as the filename.
  const linked = post("Linked image", { photo: true });
  const mediaUrl = "https://example.test/spring.jpg?size=large&signature=private";
  Object.assign(linked.mediaAsset, { filename: mediaUrl.split("/").pop(), publicUrl: mediaUrl, storageKey: null });
  const reviewed = linked.approval.approvedSnapshot.payload;
  reviewed.mediaUrl = mediaUrl;
  reviewed.mediaBinding.storageKey = null;
  const captions = {
    facebook: '"One more song," you said.\n\nChicago, see you Friday!',
    instagram: 'Doors at 7, show at 8.\r\nBring a friend for "Last Call"'
  };
  const posts = [
    post("Previous month", { at: "2026-03-01T07:59:59Z" }),
    post("First day", { at: "2026-03-01T08:00:00Z", status: "executed" }),
    linked, post("Pending", { status: "pending" }), post("Rejected", { status: "rejected" }),
    post("Other band", { artistId: "band-b" }), changed, foreignPhoto,
    post("Encore", { at: "2026-03-20T17:00:00Z", photo: true, captions }),
    post("Last night", { at: "2026-04-01T06:59:59Z", photo: true }),
    post("Next month", { at: "2026-04-01T07:00:00Z" })
  ];
  const prisma = { client: {
    operator: { findUnique: async () => ({ id: "member", email: "member@example.test" }) },
    artistMembership: { findUnique: async ({ where }) =>
      where.operatorId_artistId.artistId === "band-a" ? { role: "member" } : null },
    managerSettings: { findUnique: async ({ where }) => {
      assert.equal(where.artistId, "band-a");
      return { timezone: "America/Los_Angeles" };
    } },
    socialPost: { findMany: async ({ where, take }) => {
      assert.equal(take, undefined, "the recent-post limit must not truncate a month");
      const { approval } = where;
      return posts.filter(p => p.artistId === where.artistId && p.approval.artistId === approval.artistId &&
        p.approval.actionType === approval.actionType && approval.status.in.includes(p.approval.status) &&
        p.approval.approvedAt >= approval.approvedAt.gte && p.approval.approvedAt < approval.approvedAt.lt);
    } }
  } };
  const secret = "month-export-test-session";
  const module = await Test.createTestingModule({
    controllers: [SocialBandController],
    providers: [AuthService, SignupPolicyService, SessionAuthGuard, MembershipService, RolePolicyService,
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: secret }) },
      { provide: PrismaService, useValue: prisma },
      { provide: SocialBandService, useValue: new SocialBandService(prisma) }]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  t.after(() => app.close());
  await app.init();
  const session = signSessionPayload({
    v: 1, operatorId: "member", currentArtistId: "another-tab", iat: Date.now(), exp: Date.now() + 60_000
  }, secret);
  const headers = { cookie: "sb_session=" + session };
  const url = "/social/export.csv?artistId=band-a&month=2026-03";
  const response = await app.inject({ method: "GET", url, headers });
  assert.equal(response.statusCode, 200, response.body);
  assert.match(response.headers["content-type"], /^text\/csv/);
  assert.match(response.headers["content-disposition"], /attachment; filename="[^"]*2026-03\.csv"/);
  assert.match(response.headers["cache-control"], /no-store/);
  assert.deepEqual(parseCsv(response.body), [
    ["Date", "Platform", "Caption", "Image name"],
    ["2026-03-01", "facebook", "First day", ""],
    ["2026-03-12", "facebook", "Linked image", "spring.jpg"],
    ["2026-03-12", "instagram", '\'=1+2, "Encore"\nTonight', "spring.jpg"],
    ["2026-03-20", "facebook", captions.facebook, "show, live.jpg"],
    ["2026-03-20", "instagram", captions.instagram, "show, live.jpg"],
    ["2026-03-31", "facebook", "Last night", "show, live.jpg"],
    ["2026-03-31", "instagram", '\'=1+2, "Encore"\nTonight', "show, live.jpg"]
  ]);
  assert.equal((await app.inject({ url })).statusCode, 401);
  assert.equal((await app.inject({ url: url.replace("band-a", "band-b"), headers })).statusCode, 403);
  assert.equal((await app.inject({ url: url.replace("2026-03", "2026-13"), headers })).statusCode, 400);
});
