import test from "node:test";
import assert from "node:assert/strict";
import health from "../dist/integrations/google-auth-health.js";
import resolverMod from "../dist/integrations/adapter-registry.resolver.js";

const { isGoogleGrantRevoked, withGoogleAuthHealth, GOOGLE_RECONNECT_REQUIRED_STATUS } = health;
const { AdapterRegistryResolver } = resolverMod;

const revoked = () => Object.assign(new Error("invalid_grant"), { response: { data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } } });

test("a revoked or expired refresh token is recognised; other failures are not", () => {
  assert.equal(isGoogleGrantRevoked(revoked()), true);
  assert.equal(isGoogleGrantRevoked(new Error("invalid_grant")), true);
  assert.equal(isGoogleGrantRevoked(new Error("Invalid To header")), false);
  assert.equal(isGoogleGrantRevoked(Object.assign(new Error("quota"), { response: { data: { error: "rateLimitExceeded" } } })), false);
  assert.equal(isGoogleGrantRevoked(null), false);
});

test("the wrapper reports a revoked grant once and rethrows the original error unchanged", async () => {
  let calls = 0;
  const original = revoked();
  const adapter = withGoogleAuthHealth(
    { mode: "real", id: "gmail", async draftMessage() { throw original; }, async ok() { return 7; } },
    async () => { calls += 1; }
  );
  assert.equal(adapter.mode, "real");
  assert.equal(await adapter.ok(), 7);
  await assert.rejects(adapter.draftMessage(), (err) => err === original);
  await assert.rejects(adapter.draftMessage(), (err) => err === original);
  assert.equal(calls, 1);
});

test("other errors pass through without marking, and a failing marker never hides the Google error", async () => {
  let calls = 0;
  const quiet = withGoogleAuthHealth({ async send() { throw new Error("quota"); } }, async () => { calls += 1; });
  await assert.rejects(quiet.send(), /quota/);
  assert.equal(calls, 0);
  const loud = withGoogleAuthHealth({ async send() { throw revoked(); } }, async () => { throw new Error("db down"); });
  await assert.rejects(loud.send(), /invalid_grant/);
});

test("markReconnectRequired only moves an active connection and deletes nothing", async () => {
  const seen = [];
  const prisma = { client: { integrationConnection: { updateMany: async (args) => { seen.push(args); return { count: 1 }; } } } };
  const resolver = new AdapterRegistryResolver({ get: () => undefined }, prisma, { configured: () => true });
  const observed = new Date("2026-12-16T12:00:00Z");
  assert.equal(await resolver.markReconnectRequired("band-1", observed), true);
  assert.deepEqual(seen[0], {
    where: { artistId: "band-1", provider: "google", status: "active", updatedAt: observed },
    data: { status: GOOGLE_RECONNECT_REQUIRED_STATUS }
  });
  assert.equal(GOOGLE_RECONNECT_REQUIRED_STATUS, "reconnect_required");
});

test("a selected personal sender must still have a usable grant", async () => {
  let row = { useForSending: true, status: "active", scopes: ["https://www.googleapis.com/auth/gmail.compose"], encryptedSecrets: { blob: "fixture" } };
  const prisma = { client: {
    personalGoogleConnection: { findUnique: async () => row },
    integrationConnection: { findUnique: async () => null }
  } };
  const config = { get: (key) => ({ GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret" })[key] };
  const box = { configured: () => true, decryptJson: () => ({ refreshToken: "token" }) };
  const resolver = new AdapterRegistryResolver(config, prisma, box);
  assert.equal(await resolver.artistHasGoogleConnection("band", "operator"), true);
  for (const invalid of [
    { status: "reconnect_required" }, { scopes: [] }, { encryptedSecrets: null }
  ]) {
    row = { ...row, ...invalid };
    assert.equal(await resolver.artistHasGoogleConnection("band", "operator"), false);
    await assert.rejects(resolver.resolveForOperator("band", "operator"), /needs reconnecting/);
    row = { useForSending: true, status: "active", scopes: ["https://www.googleapis.com/auth/gmail.compose"], encryptedSecrets: { blob: "fixture" } };
  }
  box.decryptJson = () => { throw new Error("bad ciphertext"); };
  assert.equal(await resolver.artistHasGoogleConnection("band", "operator"), false);
});

test("late failures from both band adapters retain the observed grant version", async () => {
  const { RealGmailAdapter } = (await import("../dist/integrations/adapters/gmail/real-gmail.adapter.js")).default;
  const observed = new Date("2026-12-16T12:00:00Z");
  const current = new Date("2026-12-16T12:01:00Z");
  let row = {
    status: "active", updatedAt: observed, encryptedSecrets: { blob: "fixture" },
    scopes: ["https://www.googleapis.com/auth/gmail.compose", "https://www.googleapis.com/auth/gmail.readonly"]
  };
  const updates = [];
  const prisma = { client: {
    integrationConnection: {
      findUnique: async () => ({ ...row }),
      updateMany: async (args) => {
        updates.push(args);
        return { count: args.where.updatedAt?.getTime() === row.updatedAt.getTime() ? 1 : 0 };
      }
    },
    personalGoogleConnection: { findUnique: async () => ({ useForSending: false }) }
  } };
  const config = { get: (key) => ({ GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret" })[key] };
  const box = { configured: () => true, decryptJson: () => ({ refreshToken: "token" }) };
  const resolver = new AdapterRegistryResolver(config, prisma, box);
  assert.equal(await resolver.artistHasGoogleConnection("band", "operator"), true, "unselected personal grant falls back to band");
  const registry = await resolver.resolveForArtist("band");
  const reader = await resolver.inboxReaderForArtist("band", () => ({
    users: { messages: { list: async () => { throw revoked(); } } }
  }));
  row = { ...row, updatedAt: current };
  const original = RealGmailAdapter.prototype.draftMessage;
  RealGmailAdapter.prototype.draftMessage = async () => { throw revoked(); };
  try {
    await assert.rejects(registry.gmail.draftMessage({}), /invalid_grant/);
    await assert.rejects(reader.listRecent({ windowDays: 7, limit: 1 }), /invalid_grant/);
  } finally {
    RealGmailAdapter.prototype.draftMessage = original;
  }
  assert.equal(updates.length, 2);
  assert.ok(updates.every(({ where }) => where.updatedAt.getTime() === observed.getTime()));
  assert.equal(await resolver.markReconnectRequired("band", undefined), false);
  assert.equal(updates.length, 2, "missing version never issues an unguarded update");
});
