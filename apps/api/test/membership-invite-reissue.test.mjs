import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";

const require = createRequire(import.meta.url);
const { InvitesService } = require("../dist/memberships/invites.service.js");
const { MembershipsController } = require("../dist/memberships/memberships.controller.js");
const { RolePolicyService } = require("../dist/auth/role-policy.service.js");
const { hashOpaqueToken } = require("../dist/auth/opaque-token.js");

function fixture(role) {
  const previousExpires = new Date(Date.now() - 60_000);
  const invite = {
    id: "invite-1",
    artistId: "band-a",
    email: "player@example.test",
    role: "member",
    status: "pending",
    tokenHash: hashOpaqueToken("old-token"),
    expiresAt: previousExpires
  };
  const otherBand = {
    id: "invite-2",
    artistId: "band-b",
    email: "other@example.test",
    status: "pending",
    tokenHash: hashOpaqueToken("other-token"),
    expiresAt: previousExpires
  };
  const audits = [];
  const sends = [];
  const client = {
    artistMembership: {
      findUnique: async ({ where }) => {
        const ids = where.operatorId_artistId;
        if (ids.operatorId === "op-1" && ids.artistId === "band-a" && role) return { role };
        return null;
      }
    },
    artistMembershipInvite: {
      findFirst: async ({ where }) => (
        where.id === invite.id && where.artistId === invite.artistId ? invite : null
      ),
      findUnique: async ({ where }) => (where.tokenHash === invite.tokenHash ? invite : null),
      updateMany: async ({ where, data }) => {
        if (where.id !== invite.id || where.artistId !== invite.artistId || where.status !== "pending" || where.tokenHash !== invite.tokenHash) {
          return { count: 0 };
        }
        Object.assign(invite, data);
        return { count: 1 };
      }
    }
  };
  client.$transaction = async (work) => work(client);
  const service = new InvitesService(
    { client },
    { log: async (entry) => { audits.push(entry); } },
    new RolePolicyService({ client }),
    {},
    {
      getOrThrow: (key) => {
        if (key === "WEB_URL") return "https://web.example.test/";
        throw new Error(key);
      },
      get: () => 14
    },
    { enqueueInviteSend: async () => { sends.push("sent"); } }
  );
  return { service, invite, otherBand, audits, sends, previousExpires };
}

test("viewers and members cannot reissue a pending invite", async () => {
  for (const role of ["viewer", "member"]) {
    const f = fixture(role);
    const before = f.invite.tokenHash;
    await assert.rejects(
      () => f.service.reissue("invite-1", "band-a", "op-1", "op@example.test"),
      (error) => error instanceof ForbiddenException && error.message === "Owner only"
    );
    assert.equal(f.invite.tokenHash, before);
    assert.equal(f.sends.length, 0);
    assert.equal(f.audits.length, 0);
  }
});

test("an owner reissue rotates the token, refreshes expiry, and sends nothing", async () => {
  const f = fixture("owner");
  const previousHash = f.invite.tokenHash;
  const result = await f.service.reissue("invite-1", "band-a", "op-1", "op@example.test");
  const nextToken = new URL(result.acceptUrl).searchParams.get("invite");
  assert.equal(result.inviteId, "invite-1");
  assert.equal(result.acceptUrl, `https://web.example.test/onboarding?invite=${encodeURIComponent(nextToken)}`);
  assert.notEqual(f.invite.tokenHash, previousHash);
  assert.equal(f.invite.tokenHash, hashOpaqueToken(nextToken));
  assert.ok(f.invite.expiresAt.getTime() > Date.now() + 13 * 24 * 60 * 60 * 1000);
  assert.equal(f.audits[0].action, "membership_invite.reissued");
  assert.equal(f.sends.length, 0);

  await assert.rejects(
    () => f.service.accept("old-token", "player-op", "player@example.test", "player@example.test", {}),
    (error) => error instanceof NotFoundException && /Invalid or expired invite/.test(error.message)
  );
  assert.equal(f.invite.status, "pending");
});

test("reissue with an empty or missing body returns 400 and does not rotate the invite", async () => {
  let called = false;
  const controller = new MembershipsController(
    { reissue: async () => { called = true; } },
    {},
    {}
  );
  for (const body of [undefined, null, {}]) {
    await assert.rejects(
      () => controller.reissueInvite("invite-1", body, { id: "op-1", email: "op@example.test" }),
      (error) => error instanceof BadRequestException && error.getStatus() === 400 && /artistId required/.test(error.message)
    );
  }
  assert.equal(called, false);
});

test("reissue and revoke reject a non-string artistId with 400", async () => {
  let reissued = false;
  let revoked = false;
  const controller = new MembershipsController(
    {
      reissue: async () => { reissued = true; },
      revoke: async () => { revoked = true; }
    },
    {},
    {}
  );
  const operator = { id: "op-1", email: "op@example.test" };
  for (const body of [undefined, null, {}, { artistId: "" }, { artistId: "  " }, { artistId: 12 }, { artistId: ["band-a"] }, { artistId: { id: "band-a" } }, { artistId: null }]) {
    await assert.rejects(
      () => controller.reissueInvite("invite-1", body, operator),
      (error) => error instanceof BadRequestException && error.getStatus() === 400 && /artistId required/.test(error.message)
    );
    await assert.rejects(
      () => controller.revokeInvite("invite-1", body, operator),
      (error) => error instanceof BadRequestException && error.getStatus() === 400 && /artistId required/.test(error.message)
    );
  }
  assert.equal(reissued, false);
  assert.equal(revoked, false);
});

test("reissue cannot rotate an invite that belongs to another band", async () => {
  const f = fixture("owner");
  const before = f.otherBand.tokenHash;
  await assert.rejects(
    () => f.service.reissue("invite-2", "band-a", "op-1", "op@example.test"),
    (error) => error instanceof NotFoundException
  );
  assert.equal(f.otherBand.tokenHash, before);
  assert.equal(f.sends.length, 0);
});
