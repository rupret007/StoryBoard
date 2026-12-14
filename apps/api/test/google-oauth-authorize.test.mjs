import test from "node:test";
import assert from "node:assert/strict";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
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
const { OAuthPkceStore, memoryPkceRedis } = await load("integrations/oauth-pkce-store.js");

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
    { assertOwner: async () => undefined },
    new OAuthPkceStore(config({})).useClient(memoryPkceRedis())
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

test("browser Gmail connect failures return to StoryBoard and API callers keep their status", async (t) => {
  const { SessionAuthGuard } = await load("auth/session-auth.guard.js");
  const { MembershipService } = await load("auth/membership.service.js");
  const { RolePolicyService } = await load("auth/role-policy.service.js");
  const { PrismaService } = await load("prisma/prisma.service.js");
  const { SecretBox } = await load("integrations/crypto/secret-box.js");
  const configValues = { WEB_URL: "https://app.example.test" };
  const module = await Test.createTestingModule({
    controllers: [IntegrationsGoogleLinkController],
    providers: [
      { provide: ConfigService, useValue: config(configValues) },
      { provide: PrismaService, useValue: { client: { artist: { findUnique: async () => ({ id: "band-a" }) } } } },
      { provide: SecretBox, useValue: { configured: () => false } },
      { provide: MembershipService, useValue: { assertMembership: async () => {} } },
      { provide: RolePolicyService, useValue: { assertOwner: async (id) => {
        if (id !== "owner") throw new ForbiddenException("Owner only");
      } } },
      { provide: OAuthPkceStore, useValue: new OAuthPkceStore(config(configValues)).useClient(memoryPkceRedis()) }
    ]
  }).overrideGuard(SessionAuthGuard).useValue({
    canActivate(context) {
      const request = context.switchToHttp().getRequest();
      const id = request.headers["x-test-operator"];
      if (!id) throw new UnauthorizedException("Sign in required");
      request.storyboardOperator = { id };
      return true;
    }
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  t.after(() => app.close());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const url = "/integrations/google/authorize?artistId=band-a";
  const navigate = (id, path = url) => app.inject({
    method: "GET", url: path, headers: { accept: "text/html", ...(id ? { "x-test-operator": id } : {}) }
  });
  for (const [id, path, code] of [
    [null, url, "session_mismatch"],
    ["member", url, "not_authorized"],
    ["owner", "/integrations/google/authorize", "band_unavailable"],
    ["owner", url, "oauth_not_configured"]
  ]) {
    const response = await navigate(id, path);
    assert.equal(response.statusCode, 302, code);
    assert.equal(response.headers.location, `https://app.example.test/?googleError=${code}`);
  }
  const json = await app.inject({ method: "GET", url, headers: { accept: "application/json", "x-test-operator": "owner" } });
  assert.equal(json.statusCode, 503);
});
