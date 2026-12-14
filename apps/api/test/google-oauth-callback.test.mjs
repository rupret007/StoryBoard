import test from "node:test";
import assert from "node:assert/strict";
import { ForbiddenException } from "@nestjs/common";
import { google } from "googleapis";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};

const [callbackMod, oauthStateMod, secretBoxMod, pkceMod] = await Promise.all([
  load("integrations/google-oauth-callback.controller.js"),
  load("integrations/oauth-state.js"),
  load("integrations/crypto/secret-box.js"),
  load("integrations/oauth-pkce-store.js")
]);

function config(values) {
  return {
    get: (key) => values[key],
    getOrThrow: (key) => {
      const value = values[key];
      if (value === undefined) {
        throw new Error(`Missing config ${key}`);
      }
      return value;
    }
  };
}

function replyCapture() {
  return {
    redirects: [],
    statusCode: null,
    code(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    redirect(url) {
      this.redirects.push(url);
      return this;
    }
  };
}

const ownerAccess = {
  membership: { assertMembership: async () => undefined },
  roles: { assertOwner: async () => undefined }
};
const googleClientId = "example-integration-client";
const encryptionKey = "test-integration-secret";

function makeController({ membership, roles, upserts }) {
  const pkce = new pkceMod.OAuthPkceStore(config({})).useClient(pkceMod.memoryPkceRedis());
  const controller = new callbackMod.GoogleOAuthCallbackController(
    config({
      WEB_URL: "https://app.example.test",
      SESSION_SECRET: "callback-test-session-secret",
      GOOGLE_CLIENT_ID: googleClientId,
      GOOGLE_CLIENT_SECRET: "example-integration-client-secret",
      GOOGLE_REDIRECT_URI: "https://api.example.test/auth/google/callback"
    }),
    {
      client: {
        integrationConnection: {
          upsert: async (args) => {
            upserts.push(args);
            return { id: "connection-a" };
          }
        }
      }
    },
    new secretBoxMod.SecretBox(encryptionKey),
    {
      operatorFromRequestCookies: async () => ({
        id: "operator-a",
        email: "owner@example.test",
        name: "Owner"
      })
    },
    membership,
    roles,
    {
      enqueueIntegrationConnectionChanged: async () => undefined
    },
    pkce
  );
  return Object.assign(controller, { pkce });
}

test("Google integration callback re-checks current owner membership before storing tokens", async (t) => {
  const exchange = t.mock.method(google.auth.OAuth2.prototype, "getToken", async () => {
    throw new Error("Unexpected token exchange");
  });
  const upserts = [];
  const controller = makeController({
    membership: {
      assertMembership: async () => {
        throw new ForbiddenException("Not a member of this artist");
      }
    },
    roles: {
      assertOwner: async () => {
        throw new Error("owner check must not run after membership failure");
      }
    },
    upserts
  });
  const state = oauthStateMod.signOAuthState(
    { artistId: "artist-a", issuedAt: Date.now(), operatorId: "operator-a" },
    "callback-test-session-secret"
  );
  const reply = replyCapture();
  await controller.callback("auth-code", state, undefined, {}, reply);
  assert.equal(reply.statusCode, 302);
  assert.match(reply.redirects[0] ?? "", /googleError=not_authorized/);
  assert.deepEqual(upserts, []);
  assert.equal(exchange.mock.callCount(), 0);
});

test("Google integration callback refuses a demoted member before token exchange", async (t) => {
  const exchange = t.mock.method(google.auth.OAuth2.prototype, "getToken", async () => {
    throw new Error("Unexpected token exchange");
  });
  const upserts = [];
  const controller = makeController({
    membership: {
      assertMembership: async () => undefined
    },
    roles: {
      assertOwner: async () => {
        throw new ForbiddenException("Owner only");
      }
    },
    upserts
  });
  const state = oauthStateMod.signOAuthState(
    { artistId: "artist-a", issuedAt: Date.now(), operatorId: "operator-a" },
    "callback-test-session-secret"
  );
  const reply = replyCapture();
  await controller.callback("auth-code", state, undefined, {}, reply);
  assert.equal(reply.statusCode, 302);
  assert.match(reply.redirects[0] ?? "", /googleError=not_authorized/);
  assert.deepEqual(upserts, []);
  assert.equal(exchange.mock.callCount(), 0);
});

const grantedScopes = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.compose";
const pkceVerifier = "a".repeat(43);

async function connectAsOwner(t, { profile, idToken = "example-id-token", verificationError } = {}) {
  const oauth = google.auth.OAuth2.prototype;
  t.mock.method(oauth, "getToken", async (options) => {
    assert.equal(options.code, "auth-code");
    assert.equal(options.codeVerifier, pkceVerifier);
    return { tokens: { refresh_token: "example-refresh-token", id_token: idToken, scope: grantedScopes } };
  });
  const verify = t.mock.method(oauth, "verifyIdToken", async () => {
    if (verificationError) throw verificationError;
    return { getPayload: () => profile };
  });
  const upserts = [];
  const controller = makeController({ ...ownerAccess, upserts });
  const nonce = "n".repeat(43);
  await controller.pkce.put(nonce, pkceVerifier, 900);
  const state = oauthStateMod.signOAuthState(
    { artistId: "artist-a", issuedAt: Date.now(), operatorId: "operator-a", nonce },
    "callback-test-session-secret"
  );
  assert.equal(state.includes(pkceVerifier), false);
  const reply = replyCapture();
  await controller.callback("auth-code", state, undefined, {}, reply);
  assert.equal(reply.statusCode, 302);
  assert.deepEqual(reply.redirects, ["https://app.example.test/?googleConnected=1"]);
  assert.equal(upserts.length, 1);
  if (idToken) {
    assert.equal(verify.mock.callCount(), 1);
    assert.deepEqual(verify.mock.calls[0].arguments, [{ idToken, audience: googleClientId }]);
  } else {
    assert.equal(verify.mock.callCount(), 0);
  }
  return upserts[0];
}

test("the callback saves the authorized account label with the new connection or its replacement", async (t) => {
  const upsert = await connectAsOwner(t, {
    profile: { email: " booking@example.test ", email_verified: true }
  });
  assert.deepEqual(upsert.where.artistId_provider, { artistId: "artist-a", provider: "google" });
  for (const row of [upsert.create, upsert.update]) {
    assert.equal(row.accountLabel, "booking@example.test");
    assert.equal(row.status, "active");
    assert.deepEqual(row.scopes, grantedScopes.split(" "));
    const secrets = new secretBoxMod.SecretBox(encryptionKey).decryptJson(row.encryptedSecrets.blob);
    assert.deepEqual(secrets, { v: 1, refreshToken: "example-refresh-token" });
  }
});

test("the same Google connect state cannot be exchanged twice", async (t) => {
  const oauth = google.auth.OAuth2.prototype;
  let exchanges = 0;
  t.mock.method(oauth, "getToken", async () => {
    exchanges += 1;
    return { tokens: { refresh_token: "example-refresh-token", scope: grantedScopes } };
  });
  const upserts = [];
  const controller = makeController({ ...ownerAccess, upserts });
  const nonce = "r".repeat(43);
  await controller.pkce.put(nonce, pkceVerifier, 900);
  const state = oauthStateMod.signOAuthState(
    { artistId: "artist-a", issuedAt: Date.now(), operatorId: "operator-a", nonce },
    "callback-test-session-secret"
  );
  const first = replyCapture();
  await controller.callback("auth-code", state, undefined, {}, first);
  const second = replyCapture();
  await controller.callback("auth-code", state, undefined, {}, second);
  assert.match(first.redirects[0], /googleConnected=1/);
  assert.match(second.redirects[0], /googleError=state_replayed/);
  assert.equal(exchanges, 1);
  assert.equal(upserts.length, 1);
});

test("a state that carries the PKCE verifier is rejected", () => {
  const state = oauthStateMod.signOAuthState(
    { artistId: "artist-a", issuedAt: Date.now(), operatorId: "operator-a", codeVerifier: pkceVerifier },
    "callback-test-session-secret"
  );
  assert.equal(oauthStateMod.verifyOAuthState(state, "callback-test-session-secret", 15 * 60 * 1000), null);
});

test("the callback clears an old account label when the new account email cannot be verified", async (t) => {
  for (const [description, options] of [
    ["Google did not return an ID token", { idToken: null }],
    ["ID token verification failed", { verificationError: new Error("Verification unavailable") }],
    ["Google did not verify the email", { profile: { email: "booking@example.test", email_verified: false } }],
    ["Google returned no usable email", { profile: { email: " ", email_verified: true } }]
  ]) {
    await t.test(description, async (subtest) => {
      const upsert = await connectAsOwner(subtest, options);
      assert.equal(upsert.create.accountLabel, null);
      assert.equal(upsert.update.accountLabel, null);
    });
  }
});
