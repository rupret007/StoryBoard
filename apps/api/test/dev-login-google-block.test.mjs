import { isolatedGuardrails } from "./guardrail-store.mjs";
import { boundFixture, reviewed } from "./helpers/approval-review.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { Controller, ForbiddenException, Get, UnauthorizedException, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { createHash } from "node:crypto";
import { google } from "googleapis";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};

const guardMod = await load("auth/dev-login-guard.js");
const { DevLoginGoogleBlockedException, runWithRequestAuthContext, installRequestAuthContext, currentRequestIsDevBypass, markDevBypassRequest } = guardMod;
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
const { GMAIL_READONLY_SCOPE, GMAIL_SCOPE, CALENDAR_EVENTS_SCOPE, DRIVE_FILE_SCOPE } = await load("integrations/google-oauth.constants.js");
const { stampJobDevOrigin, assertJobDevMarker, runAsJob, JOB_PAYLOAD_VERSION } = await load("queue/job-dev-origin.js");
const { evaluateInboxReader } = await load("manager/manager-inbox-evaluation.js");
const { OAuthPkceStore, memoryPkceRedis } = await load("integrations/oauth-pkce-store.js");
const { StoryboardQueueService } = await load("queue/storyboard-queue.service.js");
const { WorkflowJobProcessorService } = await load("workflow-automation/workflow-job-processor.service.js");
const { WorkflowEmailService } = await load("workflow-automation/workflow-email.service.js");
const PKCE_VERIFIER = "a".repeat(43);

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
  const pkce = overrides.pkce ?? new OAuthPkceStore(config({})).useClient(memoryPkceRedis());
  const controller = new IntegrationsGoogleLinkController(
    config(oauthConfig),
    { client: { artist: { findUnique: overrides.findArtist ?? (async ({ where }) => ({ id: where.id, name: "Example Band" })) } } },
    { configured: () => true },
    { resolveArtistId: overrides.resolveArtistId ?? (async () => undefined) },
    { assertOwner: overrides.assertOwner ?? (async () => undefined) },
    pkce
  );
  return Object.assign(controller, { pkce });
}

test("Dev login can never start Google connect, default or inbox reading", async () => {
  for (const access of [undefined, "inbox_read"]) {
    const reply = replyCapture();
    const controller = authorizeController({ resolveArtistId: forbidden("membership"), assertOwner: forbidden("owner check"), findArtist: forbidden("artist lookup") });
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
  const defaultUrl = new URL(defaultReply.redirects[0]);
  assert.deepEqual(defaultUrl.searchParams.get("scope").split(" "), ["openid", "email", GMAIL_SCOPE, CALENDAR_EVENTS_SCOPE, DRIVE_FILE_SCOPE]);
  assert.equal(defaultUrl.searchParams.get("include_granted_scopes"), null);
  assert.equal(defaultUrl.searchParams.get("code_challenge_method"), "S256");

  const readReply = replyCapture();
  const readController = authorizeController();
  await readController.authorize("band-a", owner, readReply, "inbox_read");
  const url = new URL(readReply.redirects[0]);
  assert.deepEqual(url.searchParams.get("scope").split(" "), ["openid", "email", GMAIL_READONLY_SCOPE]);
  assert.equal(url.searchParams.get("include_granted_scopes"), "true");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("prompt"), "consent");
  const state = JSON.parse(Buffer.from(url.searchParams.get("state").split(".")[0], "base64url").toString("utf8"));
  assert.equal(state.access, "inbox_read");
  assert.equal(state.codeVerifier, undefined);
  const verifier = await readController.pkce.take(state.nonce);
  assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(verifier).digest("base64url"));
  assert.equal(await readController.pkce.take(state.nonce), null);
  assert.equal(JSON.stringify(state).includes(verifier), false);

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
      { provide: MembershipService, useValue: { resolveArtistId: forbidden("membership") } },
      { provide: RolePolicyService, useValue: { assertOwner: forbidden("owner check") } },
      { provide: OAuthPkceStore, useValue: new OAuthPkceStore(config(oauthConfig)).useClient(memoryPkceRedis()) }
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
  const pkce = new OAuthPkceStore(config({})).useClient(memoryPkceRedis());
  const controller = new GoogleOAuthCallbackController(
    config(oauthConfig),
    { client: { integrationConnection: { upsert: async (args) => { upserts.push(args); return { id: "connection-a" }; } } } },
    new SecretBox("dev-login-test-encryption-key"),
    { operatorFromRequestCookies: async () => operator },
    membership,
    roles,
    { enqueueIntegrationConnectionChanged: async () => undefined },
    pkce
  );
  return Object.assign(controller, { pkce });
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
      const nonce = "n".repeat(43);
      await controller.pkce.put(nonce, PKCE_VERIFIER, 900);
      const state = signOAuthState({ artistId: "band-a", issuedAt: Date.now(), operatorId: owner.id, access: "inbox_read", nonce }, oauthConfig.SESSION_SECRET);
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
  const { resolver, lookups } = resolverFor({});
  assert.equal((await resolver.resolveForArtist("real-band-id")).gmail.mode, "real", "a real owner request still works");
  const afterOwner = lookups();
  await runWithRequestAuthContext(async () => {
    await assert.rejects(resolver.resolveForArtist("real-band-id"), DevLoginGoogleBlockedException);
    await assert.rejects(resolver.assertRealGoogleAllowed("real-band-id"), DevLoginGoogleBlockedException);
    const display = await resolver.resolveForDisplay("real-band-id");
    assert.equal(display.googleBlocked, true);
    assert.equal(display.registry.gmail.mode, "mock");
  }, { devBypass: true });
  const afterHttpBlock = lookups();
  await runAsJob({ name: "invite.send", data: { originatedFromDevLogin: true } }, async () => {
    assert.equal((await resolver.resolveForArtist("real-band-id")).gmail.mode, "mock");
  });
  await runAsJob({ name: "approval.notify", data: {} }, async () => {
    assert.equal((await resolver.resolveForArtist("real-band-id")).gmail.mode, "mock");
  });
  assert.equal(lookups(), afterHttpBlock, "a dev-originated job does not read the stored grant");
  assert.ok(afterHttpBlock >= afterOwner);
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
      artistMembership: { findUnique: async () => ({ role: "owner" }) },
      approvalDecision: { findUnique: async () => null },
      approvalRequest: {
        findFirst: async () => boundFixture({ id: "approval-a", artistId: "real-band-id", status: "approved", actionType: "outbound_email_batch", payload: { drafts: [{ message: { to: "talent@example.test", subject: "Re: Offer", body: "Thanks" } }] } })
      }
    }, { get: (target, key) => target[key] ?? (() => { writes.push(String(key)); throw new Error(`unexpected prisma ${String(key)}`); }) })
  };
  const approvals = new ApprovalsService(prisma, { log: forbidden("audit") }, resolver, { enqueue: forbidden("queue") }, undefined, isolatedGuardrails());
  await runWithRequestAuthContext(async () => {
    await assert.rejects(reviewed(approvals).executeApproved("real-band-id", "approval-a", "dev@localhost", { actorOperatorId: "dev-operator" }), DevLoginGoogleBlockedException);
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

test("a request cannot enqueue a job without a Dev login marker, and Dev login stamps true", async () => {
  const added = [];
  const queue = new StoryboardQueueService({}, {});
  queue.queue = { add: async (name, data, opts) => { added.push({ name, data, opts }); return { id: opts?.jobId }; } };
  await assert.rejects(
    async () => runWithRequestAuthContext(() => assertJobDevMarker({ artistId: "band-a" }), { devBypass: true }),
    /without a dev-login marker/
  );
  await assert.rejects(
    async () => runWithRequestAuthContext(() => stampJobDevOrigin({ originatedFromDevLogin: false }), { devBypass: true }),
    /does not match this request/
  );
  await runWithRequestAuthContext(async () => {
    await queue.enqueueInviteSend({
      inviteId: "invite-1", artistId: "band-a", acceptUrl: "https://app.example.test/onboarding?invite=example",
      inviteeEmail: "victim-target@external.test", artistName: "Example Band", role: "member"
    });
    await queue.enqueueApprovalNotify({ artistId: "band-a", approvalId: "approval-1", event: "created", occurredAtMs: 1_700_000_000_000 });
  }, { devBypass: true });
  assert.deepEqual(added.map((job) => [job.name, job.data.originatedFromDevLogin]), [["invite.send", true], ["approval.notify", true]]);
  assert.equal(JSON.stringify(added).includes("refresh"), false);

  added.length = 0;
  await runWithRequestAuthContext(async () => {
    await queue.enqueueInviteSend({
      inviteId: "invite-2", artistId: "band-a", acceptUrl: "https://app.example.test/onboarding?invite=example",
      inviteeEmail: "member@example.com", artistName: "Example Band", role: "member"
    });
  });
  assert.equal(added[0].data.originatedFromDevLogin, false);
  await queue.enqueueInviteSend({
    inviteId: "invite-3", artistId: "band-a", acceptUrl: "https://app.example.test/onboarding?invite=example",
    inviteeEmail: "member@example.com", artistName: "Example Band", role: "member"
  });
  assert.equal(added[1].data.originatedFromDevLogin, false);
  assert.equal(added[1].data.jobPayloadVersion, JOB_PAYLOAD_VERSION);
});

function gmailRegistry() {
  const drafted = [];
  return {
    drafted,
    resolveForArtist: async () => {
      const mock = guardMod.currentRequestGoogleMode() === "mock";
      return {
        gmail: {
          mode: mock ? "mock" : "real",
          draftMessage: async (message) => {
            drafted.push({ to: message.to, mode: mock ? "mock" : "real" });
            return { draftId: mock ? "mock-draft" : "real-draft", preview: "" };
          }
        }
      };
    }
  };
}

test("a Dev login invite job creates a mock draft, and a missing marker fails closed", async () => {
  const registry = gmailRegistry();
  const invite = { id: "invite-1", artistId: "band-a", status: "pending", expiresAt: new Date(Date.now() + 86_400_000) };
  const processor = new WorkflowJobProcessorService(
    { client: { artistMembershipInvite: { findFirst: async () => invite, update: async ({ data }) => Object.assign(invite, data) } } },
    { log: async () => {} },
    {},
    registry
  );
  const payload = {
    inviteId: "invite-1", artistId: "band-a", acceptUrl: "https://app.example.test/onboarding?invite=example",
    inviteeEmail: "victim-target@external.test", artistName: "Example Band", role: "member"
  };
  const stamped = await processor.process({ name: "invite.send", data: { ...payload, originatedFromDevLogin: true } });
  assert.equal(stamped.channel, "mock");
  assert.deepEqual(registry.drafted, [{ to: "victim-target@external.test", mode: "mock" }]);
  registry.drafted.length = 0;
  invite.deliveredAt = undefined;
  const missing = await processor.process({ name: "invite.send", data: payload });
  assert.equal(missing.channel, "mock");
  assert.equal(registry.drafted[0].mode, "mock");
  registry.drafted.length = 0;
  const real = await processor.process({ name: "invite.send", data: { ...payload, originatedFromDevLogin: false } });
  assert.equal(real.channel, "gmail_draft");
  assert.equal(registry.drafted[0].mode, "real");
});

test("a Dev login approval notification drafts to members with mock Gmail", async () => {
  const registry = gmailRegistry();
  const email = new WorkflowEmailService(
    { client: { operator: { findUnique: async () => ({ workflowEmailEnabled: true }) } } },
    registry,
    { log: async () => {} }
  );
  const processor = new WorkflowJobProcessorService(
    { client: {
      approvalRequest: { findFirst: async () => ({ id: "approval-1", artistId: "band-a", title: "Draft reply", actionType: "outbound_email_batch", status: "pending" }), count: async () => 1 },
      auditEvent: { count: async () => 0 }
    } },
    { log: async () => {} },
    {},
    registry,
    {},
    { listOwnerAndMembers: async () => [{ operatorId: "member-1", email: "member@example.com" }] },
    { createForRecipients: async () => undefined },
    email,
    { prefsForOperators: async () => new Map([["member-1", {}]]), channelAllows: (_kind, channel) => channel === "email" || channel === "inApp" },
    { trySendApprovalFailed: async () => undefined }
  );
  await processor.process({ name: "approval.notify", data: { artistId: "band-a", approvalId: "approval-1", event: "failed", originatedFromDevLogin: true } });
  assert.deepEqual(registry.drafted, [{ to: "member@example.com", mode: "mock" }]);
  registry.drafted.length = 0;
  await processor.process({ name: "approval.notify", data: { artistId: "band-a", approvalId: "approval-1", event: "failed" } });
  assert.equal(registry.drafted[0].mode, "mock");
  registry.drafted.length = 0;
  await runAsJob({ name: "approval.notify", data: { originatedFromDevLogin: false } }, async () => {
    assert.equal((await registry.resolveForArtist()).gmail.mode, "real");
  });
});

test("a background approval notification on a real band drafts in real Gmail, and a Dev login child stays mock", async () => {
  const registry = gmailRegistry();
  const email = new WorkflowEmailService(
    { client: { operator: { findUnique: async () => ({ workflowEmailEnabled: true }) } } },
    registry,
    { log: async () => {} }
  );
  const processor = new WorkflowJobProcessorService(
    { client: {
      approvalRequest: { findFirst: async () => ({ id: "approval-1", artistId: "band-a", title: "Draft reply", actionType: "outbound_email_batch", status: "pending" }), count: async () => 1 },
      auditEvent: { count: async () => 0 }
    } },
    { log: async () => {} },
    {},
    registry,
    {},
    { listOwnerAndMembers: async () => [{ operatorId: "member-1", email: "member@example.com" }] },
    { createForRecipients: async () => undefined },
    email,
    { prefsForOperators: async () => new Map([["member-1", {}]]), channelAllows: (_kind, channel) => channel === "email" || channel === "inApp" },
    { trySendApprovalFailed: async () => undefined }
  );
  const added = [];
  const queue = new StoryboardQueueService({}, {});
  queue.queue = { add: async (name, data) => { added.push({ name, data }); return { id: "job-1" }; } };

  await runAsJob({ name: "booking-replies.sync", data: {} }, async () => {
    await queue.enqueueApprovalNotify({ artistId: "band-a", approvalId: "approval-real", event: "failed", occurredAtMs: 1_700_000_000_000 });
  });
  assert.equal(added[0].name, "approval.notify");
  assert.equal(added[0].data.originatedFromDevLogin, false);
  assert.equal(added[0].data.jobPayloadVersion, JOB_PAYLOAD_VERSION);
  await processor.process({ name: added[0].name, data: added[0].data });
  assert.deepEqual(registry.drafted, [{ to: "member@example.com", mode: "real" }]);

  registry.drafted.length = 0;
  added.length = 0;
  await runAsJob({ name: "booking-agent.run", data: { artistId: "band-a", originatedFromDevLogin: true, jobPayloadVersion: JOB_PAYLOAD_VERSION } }, async () => {
    await queue.enqueueApprovalNotify({ artistId: "band-a", approvalId: "approval-dev", event: "failed", occurredAtMs: 1_700_000_000_001 });
  });
  assert.equal(added[0].data.originatedFromDevLogin, true);
  await processor.process({ name: added[0].name, data: added[0].data });
  assert.deepEqual(registry.drafted, [{ to: "member@example.com", mode: "mock" }]);
});

test("the background notify eval stays real when the release gate runs inside Dev login", () => {
  const results = runWithRequestAuthContext(() => {
    markDevBypassRequest();
    return evaluateInboxReader();
  });
  const failed = results.filter((row) => !row.passed).map((row) => row.name);
  assert.deepEqual(failed, []);
  assert.equal(results.find((row) => row.name === "inbox-background-notify-real")?.passed, true);
});
