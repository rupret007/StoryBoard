import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};

const { IntegrationsGoogleLinkController } = await load(
  "integrations/google-oauth.controller.js"
);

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

function makeController() {
  return new IntegrationsGoogleLinkController(
    config({
      GOOGLE_CLIENT_ID: "example-client-id.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "example-client-secret",
      GOOGLE_REDIRECT_URI: "https://app.example.test/auth/google/callback",
      SESSION_SECRET: "authorize-test-session-secret",
      GMAIL_REPLY_SYNC_ENABLED: false
    }),
    {
      client: {
        artist: {
          findUnique: async ({ where }) => ({ id: where.id, name: "Example Artist" })
        }
      }
    },
    { configured: () => true },
    { assertMembership: async () => undefined },
    { assertOwner: async () => undefined }
  );
}

test("Google authorize redirect uses HTTP 302 to the Google consent URL", async () => {
  const controller = makeController();
  const reply = replyCapture();
  await controller.authorize("artist-a", { id: "operator-a" }, reply);
  assert.equal(reply.statusCode, 302);
  const location = reply.redirects[0] ?? "";
  const url = new URL(location);
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.pathname, "/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("client_id"), "example-client-id.apps.googleusercontent.com");
  assert.equal(url.searchParams.get("redirect_uri"), "https://app.example.test/auth/google/callback");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  const scopes = (url.searchParams.get("scope") ?? "").split(" ");
  assert.equal(scopes[0], "openid");
  assert.ok(scopes.includes("email"));
  assert.ok(!scopes.includes("profile"));
  assert.ok(!scopes.includes("https://www.googleapis.com/auth/gmail.readonly"));
  assert.ok((url.searchParams.get("state") ?? "").length > 0);
  assert.match(url.searchParams.get("scope") ?? "", /gmail\.compose/);
});
