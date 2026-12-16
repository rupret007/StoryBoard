import test from "node:test";
import assert from "node:assert/strict";
import resolverMod from "../dist/integrations/adapter-registry.resolver.js";
import oauthMod from "../dist/integrations/google-oauth.constants.js";
import stateMod from "../dist/integrations/oauth-state.js";

const { AdapterRegistryResolver } = resolverMod;
const { GMAIL_SCOPE, googleAuthorizeQuery } = oauthMod;

function fixture(rows) {
  const calls = [];
  const config = { get: (key) => ({ GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret" })[key] };
  const prisma = { client: { personalGoogleConnection: {
    findUnique: async ({ where }) => {
      const key = where.artistId_operatorId;
      calls.push(key);
      return rows.find((row) => row.artistId === key.artistId && row.operatorId === key.operatorId) ?? null;
    }
  } } };
  const box = { configured: () => true, decryptJson: () => ({ refreshToken: "test-token" }) };
  const resolver = new AdapterRegistryResolver(config, prisma, box);
  const band = { gmail: { mode: "band" }, calendar: { mode: "band" } };
  resolver.resolveForArtist = async () => band;
  return { resolver, band, calls };
}

test("personal Gmail is scoped to the acting operator and band", async () => {
  const { resolver, band, calls } = fixture([{
    artistId: "a", operatorId: "one", status: "active", useForSending: true,
    scopes: [GMAIL_SCOPE], encryptedSecrets: { blob: "encrypted" }, updatedAt: new Date()
  }]);
  const personal = await resolver.resolveForOperator("a", "one");
  assert.equal(personal.gmail.mode, "real");
  assert.deepEqual(personal.gmailReplyTracking, { kind: "manual" });
  assert.equal(personal.calendar, band.calendar);
  assert.equal(await resolver.resolveForOperator("a", "two"), band);
  assert.equal(await resolver.resolveForOperator("b", "one"), band);
  assert.equal(await resolver.resolveForOperator("a", null), band);
  assert.deepEqual(calls, [
    { artistId: "a", operatorId: "one" }, { artistId: "a", operatorId: "two" },
    { artistId: "b", operatorId: "one" }
  ]);
});

test("a selected expired personal grant never silently falls back to the band", async () => {
  const { resolver } = fixture([{
    artistId: "a", operatorId: "one", status: "reconnect_required", useForSending: true,
    scopes: [GMAIL_SCOPE], encryptedSecrets: { blob: "encrypted" }
  }]);
  await assert.rejects(resolver.resolveForOperator("a", "one"), /needs reconnecting/);
});

test("personal authorization requests Gmail compose only and signed purpose survives verification", () => {
  const query = googleAuthorizeQuery({
    clientId: "client", redirectUri: "https://example.test/callback", state: "state",
    inboxRead: false, personal: true, codeChallenge: "challenge"
  });
  assert.deepEqual(query.get("scope").split(" "), ["openid", "email", GMAIL_SCOPE]);
  const secret = "test-session-secret";
  const state = stateMod.signOAuthState({ artistId: "a", operatorId: "one", issuedAt: Date.now(), purpose: "personal" }, secret);
  assert.equal(stateMod.verifyOAuthState(state, secret, 60000).purpose, "personal");
});
