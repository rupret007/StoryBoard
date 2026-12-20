import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { InvitesService } = require("../dist/memberships/invites.service.js");
const { AuditService } = require("../dist/audit/audit.service.js");

function fixture({ systemMail } = {}) {
  const state = { invites: [], audits: [], queued: [] };
  const client = {
    artistMembershipInvite: {
      findFirst: async () => null,
      create: async ({ data }) => { const row = { id: "invite-1", ...data }; state.invites.push(row); return row; },
      update: async ({ where, data }) => Object.assign(state.invites.find((i) => i.id === where.id), data)
    },
    artist: { findUnique: async () => ({ name: "Test Band" }) },
    auditEvent: { create: async ({ data }) => { state.audits.push(data); return data; } }
  };
  const service = new InvitesService(
    { client }, new AuditService({ client }),
    { assertOwner: async () => {} }, {},
    { get: () => 14, getOrThrow: () => "https://app.example.test" },
    { enqueueInviteSend: async (entry) => state.queued.push(entry) },
    systemMail
  );
  const input = { artistId: "band", email: " Player@Example.Test ", role: "member", actorOperatorId: "owner", actorLabel: "owner@example.test" };
  return { state, service, input };
}

test("without the flag the invite uses the existing draft queue and never system mail", async () => {
  let sends = 0;
  const f = fixture({ systemMail: { send: async () => { sends += 1; return { status: "sent" }; } } });
  const created = await f.service.createInvite(f.input);
  assert.equal(sends, 0);
  assert.equal(f.state.queued.length, 1);
  assert.equal(created.deliveryChannel, undefined);
  assert.deepEqual(Object.keys(created).sort(), ["expiresAt", "inviteId", "token"]);
});

test("a requested invite is sent through system mail and skips the Gmail draft queue", async () => {
  const sent = [];
  const f = fixture({ systemMail: { send: async (message) => { sent.push(message); return { status: "sent", adapter: "http" }; } } });
  const created = await f.service.createInvite({ ...f.input, sendViaSystemMail: true });
  assert.equal(created.deliveryChannel, "system_mail");
  assert.equal(f.state.queued.length, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "player@example.test");
  assert.equal(sent[0].category, "invite");
  assert.ok(sent[0].text.includes(`https://app.example.test/onboarding?invite=${encodeURIComponent(created.token)}`));
  assert.equal(f.state.invites[0].deliveryChannel, "system_mail");
  assert.ok(f.state.invites[0].deliveredAt instanceof Date);
  assert.ok(f.state.audits.some((a) => a.action === "membership_invite.system_mail_sent"));
  // Only the hash is stored.
  assert.ok(!JSON.stringify(f.state.invites).includes(created.token));
});

test("mock, disabled and failed system invites stay separate from band Gmail and preserve manual sharing", async () => {
  for (const [result, expected] of [
    [{ status: "sent", adapter: "mock" }, "mock"],
    [{ status: "failed", adapter: "http", reason: "Provider returned 500" }, "failed"],
    [{ status: "disabled", reason: "not_configured" }, "skipped"]
  ]) {
    const f = fixture({ systemMail: { send: async () => result } });
    const created = await f.service.createInvite({ ...f.input, sendViaSystemMail: true });
    assert.ok(created.token);
    assert.equal(created.deliveryChannel, expected);
    assert.equal(f.state.invites[0].deliveredAt, null);
    assert.equal(f.state.invites[0].deliveryChannel, expected);
    assert.equal(f.state.queued.length, 0);
    assert.ok(!f.state.audits.some((a) => a.action === "membership_invite.system_mail_sent"));
  }
});
