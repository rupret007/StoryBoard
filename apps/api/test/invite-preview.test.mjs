import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { NotFoundException } from "@nestjs/common";
import invitesModule from "../dist/memberships/invites.service.js";
import membershipsModule from "../dist/memberships/memberships.controller.js";

const { InvitesService } = invitesModule;
const { MembershipsController } = membershipsModule;
const token = "test-invite-token";
const email = "bandmate@example.com";
const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
const pendingInvite = {
  tokenHash: "223f62cdba224529d381fa9e24a15aaf54d3220705c16df6446b2871aa940f1e",
  email,
  status: "pending",
  revokedAt: null,
  acceptedAt: null,
  acceptedOperatorId: null,
  expiresAt,
  role: "member",
  artist: { name: "Test Band" }
};

function fixture(invite) {
  const forbidden = () => assert.fail("Preview must not write, audit, change the session, or enqueue");
  const client = {
    artistMembershipInvite: {
      async findUnique({ where, select }) {
        assert.deepEqual(select, { artist: { select: { name: true } }, role: true, expiresAt: true });
        const { expiresAt: expiry, ...match } = where;
        assert.ok(expiry.gt instanceof Date);
        if (!invite || invite.expiresAt <= expiry.gt) return null;
        if (!Object.entries(match).every(([field, value]) => invite[field] === value)) return null;
        return { artist: invite.artist, role: invite.role, expiresAt: invite.expiresAt };
      },
      create: forbidden,
      update: forbidden,
      updateMany: forbidden
    },
    artistMembership: { upsert: forbidden },
    auditEvent: { create: forbidden },
    $transaction: forbidden
  };
  const service = new InvitesService(
    { client },
    { log: forbidden },
    {},
    { applySessionCookie: forbidden },
    {},
    { enqueueInviteSend: forbidden, enqueueMembershipInviteAccepted: forbidden }
  );
  const controller = new MembershipsController(service, {}, {});
  return (signedInEmail = email, body = { token }) =>
    controller.previewInvite(body, { email: signedInEmail });
}

test("preview returns only the band, role and expiration for the matching pending invite without writes", async () => {
  const preview = fixture(pendingInvite);
  assert.deepEqual(await preview(" Bandmate@EXAMPLE.COM ", { token: ` ${token} ` }), {
    artistName: "Test Band",
    role: "member",
    expiresAt: expiresAt.toISOString()
  });
});

for (const [label, invite, operatorEmail, body] of [
  ["another email", pendingInvite, "other@example.com"],
  ["expired timestamp", { ...pendingInvite, expiresAt: new Date(0) }],
  ["expired status", { ...pendingInvite, status: "expired" }],
  ["revoked", { ...pendingInvite, status: "revoked" }],
  ["revoked timestamp", { ...pendingInvite, revokedAt: new Date() }],
  ["accepted", { ...pendingInvite, status: "accepted" }],
  ["accepted timestamp", { ...pendingInvite, acceptedAt: new Date() }],
  ["used by an operator", { ...pendingInvite, acceptedOperatorId: "test-operator" }],
  ["unknown token", pendingInvite, email, { token: "unknown-test-token" }],
  ["missing token", pendingInvite, email, {}],
  ["malformed token", pendingInvite, email, { token: 42 }]
]) {
  test(`preview returns the same generic 404 for ${label} without writes`, async () => {
    const preview = fixture(invite);
    await assert.rejects(() => preview(operatorEmail, body), (error) => {
      assert.ok(error instanceof NotFoundException);
      assert.equal(error.getStatus(), 404);
      assert.equal(error.message, "This invitation link is not valid for this account.");
      return true;
    });
  });
}
