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
  assert.equal(await resolver.markReconnectRequired("band-1"), true);
  assert.deepEqual(seen[0], {
    where: { artistId: "band-1", provider: "google", status: "active" },
    data: { status: GOOGLE_RECONNECT_REQUIRED_STATUS }
  });
  assert.equal(GOOGLE_RECONNECT_REQUIRED_STATUS, "reconnect_required");
});
