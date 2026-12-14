import test from "node:test";
import assert from "node:assert/strict";
import { Controller, ForbiddenException, Get, UnauthorizedException, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { google } from "googleapis";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};

const guardMod = await load("auth/dev-login-guard.js");
const { DevLoginGoogleBlockedException, runWithRequestAuthContext, installRequestAuthContext, currentRequestIsDevBypass } = guardMod;
const { IntegrationsGoogleLinkController } = await load("integrations/google-oauth.controller.js");
const { GoogleOAuthCallbackController } = await load("integrations/google-oauth-callback.controller.js");
const { AdapterRegistryResolver } = await load("integrations/adapter-registry.resolver.js");
const { SecretBox } = await load("integrations/crypto/secret-box.js");
const { signOAuthState } = await load("integrations/oauth-state.js");
const { signSessionPayload, verifySessionPayload } = await load("auth/session-cookie.js");
const { AuthService } = await load("auth/auth.service.js");
const { AuthController } = await load("auth/auth.controller.js");
const { SessionAuthGuard } = await load("auth/session-auth.guard.js");
const { MembershipService } = await load("auth/membership.service.js");
const { ApprovalsService } = await load("approvals/approvals.service.js");
const { IntegrationsStatusController } = await load("integrations/integrations-status.controller.js");
const { GMAIL_READONLY_SCOPE, GMAIL_SCOPE } = await load("integrations/google-oauth.constants.js");

const config = (values) => ({
  get: (key) => values[key],
  getOrThrow: (key) => {
    if (values[key] === undefined) throw new Error(`Missing config ${key}`);
    return values[key];
  }
});
const replyCapture = () => ({
  redirects: [], statusCode: null, cookies: [],
  code(statusCode) { this.statusCode = statusCode; return this; },
  redirect(url) { this.redirects.push(url); return this; },
  setCookie(name, value) { this.cookies.push({ name, value }); return this; }
});
const forbidden = (label) => async () => { throw new Error(`${label} must not run for a Dev login session`); };
const devOperator = { id: "dev-operator", email: "dev@localhost", name: "Local Dev", devBypass: true };
const owner = { id: "owner-a", email: "owner@example.test", name: "Owner" };
const oauthConfig = {
  GOOGLE_CLIENT_ID: "example-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "example-client-secret",
  GOOGLE_REDIRECT_URI: "https://api.example.test/auth/google/callback",
  SESSION_SECRET: "dev-login-test-session-secret",
  WEB_URL: "https://app.example.test"
};

function authorizeController(overrides = {}) {
  return new IntegrationsGoogleLinkController(
    config(oauthConfig),
    { client: { artist: { findUnique: overrides.findArtist ?? (async ({ where }) => ({ id: where.id, name: "Example Band" })) } } },
    { configured: () => true },
    { assertMembership: overrides.assertMembership ?? (async () => undefined) },
    { assertOwner: overrides.assertOwner ?? (async () => undefined) }
  );
}

test("Dev login can never start Google connect, default or inbox reading", async () => {
  for (const access of [undefined, "inbox_read"]) {
    const reply = replyCapture();
    const controller = authorizeController({ assertMembership: forbidden("membership"), assertOwner: forbidden("owner check"), findArtist: forbidden("artist lookup") });
    await assert.rejects(controller.authorize("band-a", devOperator, reply, access), (error) => {
      assert.ok(error instanceof DevLoginGoogleBlockedException);
      assert.equal(error.getStatus(), 403);
      assert.match(error.message, /Dev login/);
      assert.match(error.message, /Sign in with Google/);
      return true;
    });
    assert.deepEqual(reply.redirects, [], "no Google consent URL is ever built");
  }
});

test("default connect never asks for Gmail read; Connect inbox reading asks for gmail.readonly only", async () => {
  const defaultReply = replyCapture();
  await authorizeController().authorize("band-a", owner, defaultReply);
  const defaultScopes = new URL(defaultReply.redirects[0]).searchParams.get("scope").split(" ");
  assert.ok(!defaultScopes.includes(GMAIL_READONLY_SCOPE));

  const readReply = replyCapture();
  await authorizeController().authorize("band-a", owner, readReply, "inbox_read");
  const url = new URL(readReply.redirects[0]);
  const readScopes = url.searchParams.get("scope").split(" ");
  assert.ok(readScopes.includes(GMAIL_READONLY_SCOPE));
  assert.deepEqual(readScopes.filter((scope) => !defaultScopes.includes(scope)), [GMAIL_READONLY_SCOPE]);
  assert.ok(!readScopes.some((scope) => /gmail\.(modify|send|labels)|mail\.google\.com/.test(scope)));
  const state = JSON.parse(Buffer.from(url.searchParams.get("state").split(".")[0], "base64url").toString("utf8"));
  assert.equal(state.access, "inbox_read");

  await assert.rejects(authorizeController().authorize("band-a", owner, replyCapture(), "gmail_modify"), /access must be inbox_read/);
});

test("a member who is not the owner cannot start Connect inbox reading", async () => {
  const controller = authorizeController({ assertOwner: async () => { throw new ForbiddenException("Owner only"); } });
  await assert.rejects(controller.authorize("band-a", { id: "member-a", email: "member@example.test", name: null }, replyCapture(), "inbox_read"), ForbiddenException);
});

test("browser Dev login connect returns to StoryBoard with dev_login_blocked; API callers get the clear 403", async (t) => {
  const { RolePolicyService } = await load("auth/role-policy.service.js");
  const { PrismaService } = await load("prisma/prisma.service.js");
  const module = await Test.createTestingModule({
    controllers: [IntegrationsGoogleLinkController],
    providers: [
      { provide: ConfigService, useValue: config(oauthConfig) },
      { provide: PrismaService, useValue: { client: { artist: { findUnique: forbidden("artist lookup") } } } },
      { provide: SecretBox, useValue: { configured: () => true } },
      { provide: MembershipService, useValue: { assertMembership: forbidden("membership") } },
      { provide: RolePolicyService, useValue: { assertOwner: forbidden("owner check") } }
    ]
  }).overrideGuard(SessionAuthGuard).useValue({
    canActivate(context) {
      context.switchToHttp().getRequest().storyboardOperator = devOperator;
      return true;
    }
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  t.after(() => app.close());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  for (const url of ["/integrations/google/authorize?artistId=band-a", "/integrations/google/authorize?artistId=band-a&access=inbox_read"]) {
    const browser = await app.inject({ method: "GET", url, headers: { accept: "text/html" } });
    assert.equal(browser.statusCode, 302);
    assert.equal(browser.headers.location, "https://app.example.test/?googleError=dev_login_blocked");
    const api = await app.inject({ method: "GET", url, headers: { accept: "application/json" } });
    assert.equal(api.statusCode, 403);
    assert.equal(api.json().code, "dev_login_google_blocked");
    assert.match(api.json().message, /Dev login is a shared preview session/);
  }
});

function callbackController({ operator, upserts, membership = { assertMembership: async () => undefined }, roles = { assertOwner: async () => undefined } }) {
  return new GoogleOAuthCallbackController(
    config(oauthConfig),
    { client: { integrationConnection: { upsert: async (args) => { upserts.push(args); return { id: "connection-a" }; } } } },
    new SecretBox("dev-login-test-encryption-key"),
    { operatorFromRequestCookies: async () => operator },
    membership,
    roles,
    { enqueueIntegrationConnectionChanged: async () => undefined }
  );
}

test("the Google callback refuses a Dev login session before any token exchange", async (t) => {
  const exchange = t.mock.method(google.auth.OAuth2.prototype, "getToken", async () => { throw new Error("Unexpected token exchange"); });
  const upserts = [];
  const controller = callbackController({ operator: devOperator, upserts, membership: { assertMembership: forbidden("membership") } });
  for (const access of [undefined, "inbox_read"]) {
    const state = signOAuthState({ artistId: "band-a", issuedAt: Date.now(), operatorId: devOperator.id, ...(access ? { access } : {}) }, oauthConfig.SESSION_SECRET);
    const reply = replyCapture();
    await controller.callback("auth-code", state, undefined, {}, reply);
    assert.deepEqual(reply.redirects, ["https://app.example.test/?googleError=dev_login_blocked"]);
  }
  assert.equal(exchange.mock.callCount(), 0);
  assert.deepEqual(upserts, []);
});

test("Connect inbox reading returns to the booking inbox and says whether read access was granted", async (t) => {
  for (const [granted, expected] of [
    [`openid email ${GMAIL_SCOPE} ${GMAIL_READONLY_SCOPE}`, "on"],
    [`openid email ${GMAIL_SCOPE}`, "not_granted"]
  ]) {
    await t.test(expected, async (sub) => {
      sub.mock.method(google.auth.OAuth2.prototype, "getToken", async () => ({ tokens: { refresh_token: "example-refresh-token", scope: granted } }));
      const upserts = [];
      const controller = callbackController({ operator: owner, upserts });
      const state = signOAuthState({ artistId: "band-a", issuedAt: Date.now(), operatorId: owner.id, access: "inbox_read" }, oauthConfig.SESSION_SECRET);
      const reply = replyCapture();
      await controller.callback("auth-code", state, undefined, {}, reply);
      assert.deepEqual(reply.redirects, [`https://app.example.test/booking-inbox?googleConnected=1&inboxReading=${expected}`]);
      assert.deepEqual(upserts[0].create.scopes, granted.split(" "));
    });
  }
});

test("Dev login sessions carry a signed marker that survives switching bands", async () => {
  const secret = "session-marker-secret";
  const now = Date.now();
  const marked = verifySessionPayload(signSessionPayload({ v: 1, operatorId: "dev-operator", currentArtistId: null, devBypass: true, iat: now, exp: now + 60_000 }, secret), secret);
  assert.equal(marked.devBypass, true);
  const forged = signSessionPayload({ v: 1, operatorId: "dev-operator", currentArtistId: null, devBypass: "yes", iat: now, exp: now + 60_000 }, secret);
  assert.equal(verifySessionPayload(forged, secret), null);

  const values = { SESSION_SECRET: secret, NODE_ENV: "development", AUTH_DEV_BYPASS: true };
  const auth = new AuthService(config(values), {
    client: {
      operator: { findFirst: async () => ({ id: "dev-operator", email: "dev@localhost", name: "Local Dev" }) },
      artistMembership: {
        findFirst: async () => ({ artistId: "demo-band-id" }),
        findUniqueOrThrow: async () => ({ artistId: "demo-band-2" })
      }
    }
  }, null);
  const reply = replyCapture();
  const op = await auth.devBypassLogin(reply);
  assert.equal(op.devBypass, true);
  assert.equal(auth.verifySessionValue(reply.cookies[0].value).devBypass, true);
  const switched = replyCapture();
  await auth.setCurrentArtist("dev-operator", "demo-band-2", switched, { devBypass: true });
  assert.equal(auth.verifySessionValue(switched.cookies[0].value).devBypass, true);
});

test("the Dev login operator counts as Dev login while AUTH_DEV_BYPASS is on, even on an older cookie", () => {
  const on = new AuthService(config({ AUTH_DEV_BYPASS: true, SEED_OPERATOR_EMAIL: "Seed@Example.test" }), null, null);
  assert.equal(on.isDevBypassSession({ email: "seed@example.test" }, { devBypass: undefined }), true);
  assert.equal(on.isDevBypassSession({ email: "owner@example.test" }, {}), false);
  const off = new AuthService(config({}), null, null);
  assert.equal(off.isDevBypassSession({ email: "dev@localhost" }, {}), false);
  assert.equal(off.isDevBypassSession({ email: "owner@example.test" }, { devBypass: true }), true);
});

test("a Dev login session cannot switch to or read a band with a real Google connection it does not belong to", async () => {
  const memberships = [{ operatorId: "dev-operator", artistId: "demo-band-id" }];
  const prisma = {
    client: {
      artistMembership: {
        findUnique: async ({ where }) => memberships.find((row) => row.operatorId === where.operatorId_artistId.operatorId && row.artistId === where.operatorId_artistId.artistId) ?? null,
        findFirst: async () => memberships[0]
      }
    }
  };
  const membership = new MembershipService(prisma);
  const controller = new AuthController(
    { setCurrentArtist: forbidden("session switch") },
    config({}),
    membership,
    { assertCanRead: forbidden("read check") }
  );
  await assert.rejects(controller.setArtist(devOperator, { artistId: "real-band-id" }, replyCapture()), /Not a member/);
  await assert.rejects(membership.resolveArtistId("dev-operator", { currentArtistId: null }, "real-band-id"), /Not a member/);
  await assert.rejects(membership.resolveArtistId("dev-operator", { currentArtistId: "real-band-id" }), /Not a member/);
});

const encryptionKey = "dev-login-test-encryption-key";
function resolverFor({ values = {}, connection }) {
  let lookups = 0;
  const secretBox = new SecretBox(encryptionKey);
  const row = connection === undefined
    ? { status: "active", scopes: [GMAIL_SCOPE, GMAIL_READONLY_SCOPE], encryptedSecrets: { blob: secretBox.encryptJson({ v: 1, refreshToken: "band-refresh-token" }) } }
    : connection;
  const resolver = new AdapterRegistryResolver(
    config({ GOOGLE_CLIENT_ID: "example-client", GOOGLE_CLIENT_SECRET: "example-secret", ...values }),
    { client: { integrationConnection: { findUnique: async () => { lookups += 1; return row; }, updateMany: async () => ({ count: 0 }) } } },
    secretBox
  );
  return { resolver, lookups: () => lookups };
}

test("a Dev login request never gets a real Google adapter for a band with a real connection", async () => {
  const { resolver } = resolverFor({});
  assert.equal((await resolver.resolveForArtist("real-band-id")).gmail.mode, "real", "a real owner request still works");
  await runWithRequestAuthContext(async () => {
    await assert.rejects(resolver.resolveForArtist("real-band-id"), DevLoginGoogleBlockedException);
    await assert.rejects(resolver.assertRealGoogleAllowed("real-band-id"), DevLoginGoogleBlockedException);
    const display = await resolver.resolveForDisplay("real-band-id");
    assert.equal(display.googleBlocked, true);
    assert.equal(display.registry.gmail.mode, "mock");
  }, { devBypass: true });
});

test("a Dev login request never builds a real inbox reader, before touching stored tokens", async () => {
  const { resolver, lookups } = resolverFor({});
  await runWithRequestAuthContext(async () => {
    await assert.rejects(resolver.inboxReaderForArtist("real-band-id"), DevLoginGoogleBlockedException);
  }, { devBypass: true });
  assert.equal(lookups(), 0);
  const reader = await resolver.inboxReaderForArtist("real-band-id", () => ({ users: { messages: { list: async () => ({ data: {} }), get: async () => ({ data: {} }) } } }));
  assert.equal(reader.mode, "gmail", "the owner path still reads with a stored gmail.readonly grant");
});

test("the inbox reader needs gmail.readonly in the band's stored scopes and never uses the shared refresh token", async () => {
  const sendOnly = resolverFor({ connection: { status: "active", scopes: [GMAIL_SCOPE], encryptedSecrets: { blob: new SecretBox(encryptionKey).encryptJson({ v: 1, refreshToken: "band-refresh-token" }) } } });
  assert.equal(await sendOnly.resolver.inboxReaderForArtist("band-a"), null);
  const envOnly = resolverFor({ values: { GOOGLE_OAUTH_REFRESH_TOKEN: "shared-token" }, connection: null });
  assert.equal(await envOnly.resolver.inboxReaderForArtist("band-a"), null);
});

test("the shared GOOGLE_OAUTH_REFRESH_TOKEN fallback is off while AUTH_DEV_BYPASS is on", async () => {
  const withBypass = resolverFor({ values: { GOOGLE_OAUTH_REFRESH_TOKEN: "shared-token", AUTH_DEV_BYPASS: true }, connection: null });
  assert.equal((await withBypass.resolver.resolveForArtist("band-a")).gmail.mode, "mock");
  const withoutBypass = resolverFor({ values: { GOOGLE_OAUTH_REFRESH_TOKEN: "shared-token" }, connection: null });
  assert.equal((await withoutBypass.resolver.resolveForArtist("band-a")).gmail.mode, "real");
});

test("Dev login cannot execute an approval that would use a band's real Google connection", async () => {
  const { resolver } = resolverFor({});
  const writes = [];
  const prisma = {
    client: new Proxy({
      approvalRequest: {
        findFirst: async () => ({ id: "approval-a", artistId: "real-band-id", status: "approved", actionType: "outbound_email_batch", payload: { drafts: [{ message: { to: "talent@example.test", subject: "Re: Offer", body: "Thanks" } }] } })
      }
    }, { get: (target, key) => target[key] ?? (() => { writes.push(String(key)); throw new Error(`unexpected prisma ${String(key)}`); }) })
  };
  const approvals = new ApprovalsService(prisma, { log: forbidden("audit") }, resolver, { enqueue: forbidden("queue") });
  await runWithRequestAuthContext(async () => {
    await assert.rejects(approvals.executeApproved("real-band-id", "approval-a", "dev@localhost", { actorOperatorId: "dev-operator" }), DevLoginGoogleBlockedException);
  }, { devBypass: true });
  assert.deepEqual(writes, [], "the approval was not claimed, so it stays executable for a real owner");
});

test("integrations status shows the Preview block for a Dev login session without resolving real Google", async () => {
  const controller = new IntegrationsStatusController(
    config({}),
    { resolveForArtist: forbidden("real resolve"), resolveForDisplay: async () => ({ registry: { gmail: { mode: "mock" }, calendar: { mode: "mock" }, drive: { mode: "mock" }, bandsintown: { mode: "mock" }, ticketmaster: { mode: "mock" }, youtube: { mode: "mock" }, spotify: { mode: "mock" } }, googleBlocked: true }) },
    { resolveArtistId: async () => "demo-band-id" },
    { client: { integrationConnection: { findUnique: async () => null } } }
  );
  const result = await controller.status(devOperator, { storyboardSession: null }, undefined);
  assert.equal(result.googleConnectBlocked, "dev_login");
  assert.equal(result.providers.gmail, "mock");
});

test("every HTTP request gets its own auth context and the session guard marks Dev login requests", async (t) => {
  class ProbeController {
    whoami() {
      return new Promise((resolve) => setTimeout(() => resolve({ devBypass: currentRequestIsDevBypass() }), 5));
    }
  }
  Controller("probe")(ProbeController);
  const descriptor = Object.getOwnPropertyDescriptor(ProbeController.prototype, "whoami");
  Get()(ProbeController.prototype, "whoami", descriptor);
  UseGuards(SessionAuthGuard)(ProbeController);

  const operators = {
    "dev-operator": { id: "dev-operator", email: "dev@localhost", name: "Local Dev" },
    "owner-a": owner
  };
  const fakeAuth = {
    parseSessionFromRequest: (req) => {
      const id = req.headers["x-test-operator"];
      if (!id) return null;
      return { v: 1, operatorId: id, currentArtistId: null, ...(id === "dev-operator" ? { devBypass: true } : {}) };
    },
    loadOperatorOrThrow: async (id) => {
      if (!operators[id]) throw new UnauthorizedException("Session operator not found");
      return operators[id];
    },
    isDevBypassSession: (_operator, session) => session?.devBypass === true
  };
  const module = await Test.createTestingModule({
    controllers: [ProbeController],
    providers: [{ provide: AuthService, useValue: fakeAuth }, SessionAuthGuard]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  installRequestAuthContext(app.getHttpAdapter().getInstance());
  t.after(() => app.close());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const ask = (id) => app.inject({ method: "GET", url: "/probe", headers: { "x-test-operator": id } });
  const [dev, real, dev2, real2] = await Promise.all([ask("dev-operator"), ask("owner-a"), ask("dev-operator"), ask("owner-a")]);
  assert.deepEqual([dev, real, dev2, real2].map((response) => response.json().devBypass), [true, false, true, false]);
  assert.equal(currentRequestIsDevBypass(), false);
});
