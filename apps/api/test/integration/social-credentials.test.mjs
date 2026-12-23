import "reflect-metadata";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import test, { after } from "node:test";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const require = createRequire(import.meta.url);
const { Test } = require("@nestjs/testing");
const { FastifyAdapter } = require("@nestjs/platform-fastify");
const { ConfigService } = require("@nestjs/config");
const { createPrismaClient } = require("../../dist/lib/prisma.js");
const { PrismaService } = require("../../dist/prisma/prisma.service.js");
const { AuditService } = require("../../dist/audit/audit.service.js");
const { AuthService } = require("../../dist/auth/auth.service.js");
const { SignupPolicyService } = require("../../dist/auth/signup-policy.service.js");
const { SessionAuthGuard } = require("../../dist/auth/session-auth.guard.js");
const { MembershipService } = require("../../dist/auth/membership.service.js");
const { RolePolicyService } = require("../../dist/auth/role-policy.service.js");
const { signSessionPayload } = require("../../dist/auth/session-cookie.js");
const { SecretBox } = require("../../dist/integrations/crypto/secret-box.js");
const { IntegrationConnectionsController } = require("../../dist/integrations/integration-connections.controller.js");
const { IntegrationCredentialsService, PROVIDER_CALLS } = require("../../dist/integrations/integration-credentials.service.js");
const { SocialExecutionService } = require("../../dist/social/social-execution.service.js");
const { WorkflowJobProcessorService } = require("../../dist/workflow-automation/workflow-job-processor.service.js");

const sessionSecret = "social-credentials-integration-secret";
const box = new SecretBox(undefined, `k1:${randomBytes(32).toString("base64")}`);
const client = createPrismaClient();
const prisma = { client };
const auditService = new AuditService(prisma);
const artists = [];
const operators = [];

after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: operators } } });
  await client.$disconnect();
});

const credentialCount = (artistId) => Promise.all([
  client.integrationConnection.count({ where: { artistId } }),
  client.socialPageSelection.count({ where: { artistId } })
]).then(([connections, selections]) => connections + selections);

async function band(name, suffix) {
  const row = await client.artist.create({ data: { name, slug: `${name.toLowerCase().replace(/\s+/g, "-")}-${suffix}`, socialAdapterMode: "real" } });
  artists.push(row.id);
  return row;
}

async function operator(label, suffix) {
  const row = await client.operator.create({ data: { email: `${label}-${suffix}@example.test` } });
  operators.push(row.id);
  return row;
}

async function metaConnection(artistId, pageId, tokens) {
  return client.integrationConnection.create({ data: {
    artistId, provider: "meta", status: "active", accountLabel: `Page ${pageId}`, scopes: ["pages_manage_posts"],
    encryptedSecrets: { blob: box.encryptJson({ v: 1, accessToken: tokens.user, pageAccessToken: tokens.page, pageId }) }
  } });
}

async function harness(calls) {
  const module = await Test.createTestingModule({
    controllers: [IntegrationConnectionsController],
    providers: [
      AuthService, SignupPolicyService, SessionAuthGuard, MembershipService, RolePolicyService,
      AuditService, IntegrationCredentialsService,
      { provide: SecretBox, useValue: box },
      { provide: PROVIDER_CALLS, useValue: calls },
      { provide: ConfigService, useValue: new ConfigService({
        SESSION_SECRET: sessionSecret, SIGNUP_MODE: "invite", GOOGLE_CLIENT_ID: "google-client", GOOGLE_CLIENT_SECRET: "google-secret",
        TIKTOK_CLIENT_KEY: "tiktok-key", TIKTOK_CLIENT_SECRET: "tiktok-secret"
      }) },
      { provide: PrismaService, useValue: prisma }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return { app, service: module.get(IntegrationCredentialsService) };
}

function headers(operatorId, artistId) {
  const cookie = `sb_session=${signSessionPayload({ v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 60_000 }, sessionSecret)}`;
  return { cookie, "x-artist-id": artistId };
}

test("owner Disconnect revokes at the provider, leaves 0 credential rows, and writes an audit event", async () => {
  const suffix = randomUUID().slice(0, 8);
  const bandA = await band("Disconnect Probe", suffix);
  const owner = await operator("owner", suffix);
  const member = await operator("member", suffix);
  await client.artistMembership.createMany({ data: [
    { artistId: bandA.id, operatorId: owner.id, role: "owner" },
    { artistId: bandA.id, operatorId: member.id, role: "member" }
  ] });
  const tokens = { user: `EAAG${"x".repeat(40)}`, page: `EAAG${"y".repeat(40)}` };
  await metaConnection(bandA.id, "page-a", tokens);
  for (let n = 0; n < 2; n += 1) {
    await client.socialPageSelection.create({ data: {
      artistId: bandA.id, operatorId: owner.id, expiresAt: new Date(Date.now() + 60_000),
      encryptedPayload: box.encryptJson({ v: 1, userAccessToken: tokens.user, pages: [] })
    } });
  }
  await client.socialAccount.createMany({ data: [
    { artistId: bandA.id, platform: "facebook", accountLabel: "Page page-a", externalAccountId: "page-a", voiceKey: "unknown", adapterMode: "real" },
    { artistId: bandA.id, platform: "instagram", accountLabel: "probe_ig", externalAccountId: "ig-a", voiceKey: "unknown", adapterMode: "real" }
  ] });
  await client.integrationConnection.create({ data: {
    artistId: bandA.id, provider: "google", status: "active", accountLabel: "probe@example.test", scopes: [],
    encryptedSecrets: { blob: box.encryptJson({ v: 1, refreshToken: "1//google-refresh-probe-token-value" }) }
  } });
  assert.equal(await credentialCount(bandA.id), 4);

  const providerCalls = [];
  const { app } = await harness({
    fetch: async (url, init) => {
      providerCalls.push({ url, method: init?.method, auth: init?.headers?.Authorization });
      if (url === "https://oauth2.googleapis.com/revoke") {
        assert.equal(init.method, "POST");
        assert.equal(init.body.get("token"), "1//google-refresh-probe-token-value");
        return Response.json({ error: "invalid_token" }, { status: 400 });
      }
      return Response.json({ success: true });
    }
  });
  try {
    assert.equal((await app.inject({ method: "DELETE", url: "/integrations/connections/meta" })).statusCode, 401);
    const denied = await app.inject({ method: "DELETE", url: "/integrations/connections/meta", headers: headers(member.id, bandA.id) });
    assert.equal(denied.statusCode, 403, "a member cannot disconnect");
    assert.equal((await app.inject({ method: "DELETE", url: "/integrations/connections/stripe", headers: headers(owner.id, bandA.id) })).statusCode, 400);
    assert.equal(providerCalls.length, 0);
    assert.equal(await credentialCount(bandA.id), 4);

    const meta = await app.inject({ method: "DELETE", url: "/integrations/connections/meta", headers: headers(owner.id, bandA.id) });
    assert.equal(meta.statusCode, 200, meta.body);
    assert.equal(meta.json().revoke, "revoked");
    assert.deepEqual(meta.json().deleted, { connections: 1, pageSelections: 2 });
    assert.equal(meta.json().disconnectedAccounts, 2);
    assert.deepEqual(providerCalls, [{ url: "https://graph.facebook.com/v23.0/me/permissions", method: "DELETE", auth: `Bearer ${tokens.user}` }]);
    assert.doesNotMatch(meta.body, /EAAG/);

    const google = await app.inject({ method: "DELETE", url: "/integrations/connections/google", headers: headers(owner.id, bandA.id) });
    assert.equal(google.statusCode, 200, google.body);
    assert.equal(google.json().revoke, "already_revoked", "an already revoked grant still disconnects");
    assert.match(google.json().message, /had already removed this access/);

    assert.equal(await credentialCount(bandA.id), 0, "0 credential rows remain");
    assert.deepEqual((await client.socialAccount.findMany({ where: { artistId: bandA.id } })).map((row) => row.status).sort(), ["disconnected", "disconnected"]);
    const events = await client.auditEvent.findMany({ where: { artistId: bandA.id, action: "integration.disconnected" }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(events.map((row) => [row.metadata.provider, row.metadata.revoke, row.actorOperatorId]), [
      ["meta", "revoked", owner.id],
      ["google", "already_revoked", owner.id]
    ]);
    assert.equal(events[0].metadata.deletedConnections, 1);
    assert.equal(events[0].metadata.deletedPageSelections, 2);
    assert.doesNotMatch(JSON.stringify(events), /EAAG|1\/\/google|blob/);

    // A second Disconnect is harmless and still audited.
    const again = await app.inject({ method: "DELETE", url: "/integrations/connections/meta", headers: headers(owner.id, bandA.id) });
    assert.equal(again.json().revoke, "no_token");
    assert.equal(await client.auditEvent.count({ where: { artistId: bandA.id, action: "integration.disconnected" } }), 3);
  } finally {
    await app.close();
  }
});

test("Disconnect for one band keeps a provider grant another band of the same owner still uses", async () => {
  const suffix = randomUUID().slice(0, 8);
  const bandA = await band("Shared Probe A", suffix);
  const bandB = await band("Shared Probe B", suffix);
  const owner = await operator("shared-owner", suffix);
  await client.artistMembership.createMany({ data: [
    { artistId: bandA.id, operatorId: owner.id, role: "owner" },
    { artistId: bandB.id, operatorId: owner.id, role: "owner" }
  ] });
  await metaConnection(bandA.id, "page-a", { user: "EAAG-shared-user-token-a", page: "EAAG-page-a" });
  await metaConnection(bandB.id, "page-b", { user: "EAAG-shared-user-token-b", page: "EAAG-page-b" });
  let calls = 0;
  const { app } = await harness({ fetch: async () => { calls += 1; return new Response("{}", { status: 200 }); } });
  try {
    const result = await app.inject({ method: "DELETE", url: "/integrations/connections/meta", headers: headers(owner.id, bandA.id) });
    assert.equal(result.json().revoke, "kept_shared_grant");
    assert.equal(calls, 0, "no provider-wide revoke that would cut off the other band");
    assert.equal(await credentialCount(bandA.id), 0);
    assert.equal(await client.integrationConnection.count({ where: { artistId: bandB.id, provider: "meta" } }), 1, "the other band keeps its login");
  } finally {
    await app.close();
  }
});

test("isolation probe: a post published for band A never shows up under band B's account", async () => {
  const suffix = randomUUID().slice(0, 8);
  const bandA = await band("Isolation Probe A", suffix);
  const bandB = await band("Isolation Probe B", suffix);
  const owner = await operator("iso-owner", suffix);
  await client.artistMembership.createMany({ data: [
    { artistId: bandA.id, operatorId: owner.id, role: "owner" },
    { artistId: bandB.id, operatorId: owner.id, role: "owner" }
  ] });
  const tokensA = { user: `EAAG${"a".repeat(36)}`, page: `EAAGpageA${"a".repeat(30)}` };
  const tokensB = { user: `EAAG${"b".repeat(36)}`, page: `EAAGpageB${"b".repeat(30)}` };
  await metaConnection(bandA.id, `page-a-${suffix}`, tokensA);
  await metaConnection(bandB.id, `page-b-${suffix}`, tokensB);
  const accountA = await client.socialAccount.create({ data: {
    artistId: bandA.id, platform: "facebook", accountLabel: "Isolation Page A", externalAccountId: `page-a-${suffix}`, voiceKey: "unknown", adapterMode: "real"
  } });
  const accountB = await client.socialAccount.create({ data: {
    artistId: bandB.id, platform: "facebook", accountLabel: "Isolation Page B", externalAccountId: `page-b-${suffix}`, voiceKey: "unknown", adapterMode: "real"
  } });
  const media = await client.socialMediaAsset.create({ data: {
    artistId: bandA.id, filename: "probe.jpg", mimeType: "image/jpeg", kind: "photo", publicUrl: "https://cdn.example.test/probe.jpg"
  } });
  const post = await client.socialPost.create({ data: {
    artistId: bandA.id, note: "Isolation probe", voiceKey: "unknown", status: "approved", mediaAssetId: media.id,
    targets: { create: [{ platform: "facebook", accountId: accountA.id, caption: "Probe caption A" }] }
  }, include: { targets: true } });
  const target = post.targets[0];
  const now = new Date();
  const approval = await client.approvalRequest.create({ data: {
    artistId: bandA.id, actionType: "social_post_batch", title: "Probe", status: "approved", approvedAt: now, approvedBy: owner.email,
    executionAttemptedAt: now, sourceKey: `social_post:${post.id}`,
    payload: {
      postId: post.id, adapterMode: "real", voiceKey: "unknown", mediaUrl: media.publicUrl, mediaKind: "photo",
      mediaBinding: { id: media.id, version: media.updatedAt.getTime(), byteSize: media.byteSize, mediaType: media.mimeType, storageKey: media.storageKey },
      targets: [{ targetId: target.id, platform: "facebook", enabled: true, caption: target.caption, tags: [], includeFacebookEvent: false,
        accountExternalId: accountA.externalAccountId, accountLabel: accountA.accountLabel, accountVoiceKey: "unknown",
        accountAdapterMode: accountA.adapterMode }]
    }
  } });
  const claimed = await client.approvalRequest.update({ where: { id: approval.id }, data: {
    approvedSnapshot: { actionType: approval.actionType, payload: approval.payload }
  } });
  await client.socialPost.update({ where: { id: post.id }, data: { approvalRequestId: approval.id } });
  const graphCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    graphCalls.push({ url: String(url), token: body.access_token });
    return new Response(JSON.stringify({ id: "photo-1", post_id: `page-a-${suffix}_777` }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const config = new ConfigService({ SOCIAL_ADAPTER: "real", API_URL: "https://api.example.test", SOCIAL_ENABLED_PLATFORMS: "facebook" });
  const execution = new SocialExecutionService(prisma, auditService, config, box);
  try {
    // Band B cannot reach band A's approval at all.
    await assert.rejects(execution.executeApproved(bandB.id, approval.id, { label: owner.email, operatorId: owner.id }, claimed), /Approval not found/);
    // A claimed approval without the owner's recorded decision is insufficient.
    await assert.rejects(execution.executeApproved(bandA.id, approval.id, { label: owner.email, operatorId: owner.id }, claimed), /no verified owner decision/);
    await client.auditEvent.create({ data: {
      artistId: bandA.id, aggregateType: "ApprovalRequest", aggregateId: approval.id, action: "approval.approved",
      actorOperatorId: owner.id, metadata: { ownerApproved: true }
    } });
    // A band-wide live mode does not authorize a destination on an older snapshot.
    const legacy = structuredClone(claimed);
    delete legacy.approvedSnapshot.payload.targets[0].accountAdapterMode;
    await assert.rejects(execution.executeApproved(bandA.id, approval.id, { label: owner.email, operatorId: owner.id }, legacy),
      /Account posting mode changed or needs a fresh review/);
    assert.equal(graphCalls.length, 0, "a legacy snapshot cannot start a live request");
    // Even a valid approval cannot be redirected to another band's account.
    await client.socialPostTarget.update({ where: { id: target.id }, data: { accountId: accountB.id } });
    await assert.rejects(execution.getPost(bandA.id, post.id), /Social post not found/);
    await assert.rejects(execution.executeApproved(bandA.id, approval.id, { label: owner.email, operatorId: owner.id }, claimed), /Social post not found/);
    await client.socialPostTarget.update({ where: { id: target.id }, data: { accountId: accountA.id } });
    assert.equal(graphCalls.length, 0);
    const result = await execution.executeApproved(bandA.id, approval.id, { label: owner.email, operatorId: owner.id }, claimed);
    assert.equal(result.executionResult.socialMode, "real");
    assert.equal(result.executionResult.results[0].posted, true, JSON.stringify(result.executionResult));
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(graphCalls.length, 1);
  assert.equal(graphCalls[0].url, `https://graph.facebook.com/v23.0/page-a-${suffix}/photos`, "published to band A's Page");
  assert.equal(graphCalls[0].token, tokensA.page, "with band A's Page token");
  assert.ok(!graphCalls.some((call) => call.url.includes(`page-b-${suffix}`) || call.token === tokensB.page || call.token === tokensB.user));

  const targetsB = await client.socialPostTarget.findMany({ where: { OR: [{ accountId: accountB.id }, { post: { artistId: bandB.id } }] } });
  assert.deepEqual(targetsB, [], "no target under band B's account");
  assert.equal(await client.socialSendLog.count({ where: { artistId: bandB.id } }), 0);
  assert.equal(await client.socialSendLog.count({ where: { accountExternalId: accountB.externalAccountId } }), 0);
  assert.equal(await client.socialPost.count({ where: { artistId: bandB.id } }), 0);
  const posted = await client.socialPostTarget.findUnique({ where: { id: target.id } });
  assert.equal(posted.status, "posted");
  assert.equal(posted.accountId, accountA.id);
  await assert.rejects(execution.getPost(bandB.id, post.id), /Social post not found/);
  assert.equal((await execution.getPost(bandA.id, post.id)).targets[0].accountExternalId, accountA.externalAccountId);
});

test("the token-health scan checks each band from the per-band fan-out and records health without tokens", async () => {
  const suffix = randomUUID().slice(0, 8);
  const healthy = await band("Health Probe A", suffix);
  const dead = await band("Health Probe B", suffix);
  const idle = await band("Health Probe C", suffix);
  const before = await metaConnection(healthy.id, "page-ok", { user: "EAAG-ok-user", page: "EAAG-ok-page" });
  await metaConnection(dead.id, "page-dead", { user: "EAAG-dead-user", page: "EAAG-dead-page" });
  await client.integrationConnection.create({ data: { artistId: idle.id, provider: "meta", status: "reconnect_required", scopes: [] } });
  const calls = {
    fetch: async (url, init) => {
      const dead = init?.headers?.Authorization === "Bearer EAAG-dead-page";
      return new Response(JSON.stringify(dead ? { error: { code: 190, type: "OAuthException" } } : { id: "page" }), { status: dead ? 400 : 200 });
    }
  };
  const credentials = new IntegrationCredentialsService(prisma, auditService, new ConfigService({}), box, calls);
  const moduleRef = { get: (token) => (token === IntegrationCredentialsService ? credentials : null) };
  const processor = new WorkflowJobProcessorService(prisma, auditService, new ConfigService({}), null, null, null, null, null, null, null, null, moduleRef);

  const targets = await processor.scanTargets("integrations.token-health", new Date());
  assert.ok(targets.includes(healthy.id) && targets.includes(dead.id));
  assert.ok(!targets.includes(idle.id), "a band with no active stored credential is not scanned");

  const job = (artistId) => ({ name: "integrations.token-health", data: { artistId, windowMs: Date.now(), originatedFromDevLogin: false, jobPayloadVersion: 1 }, opts: {} });
  assert.deepEqual(await processor.process(job(healthy.id)), { ok: true, checked: 1, unhealthy: [] });
  assert.deepEqual(await processor.process(job(dead.id)), { ok: true, checked: 1, unhealthy: [{ provider: "meta", status: "needs_reconnect" }] });
  await processor.process(job(dead.id));
  await assert.rejects(processor.process({ ...job(""), data: { windowMs: Date.now() } }), /Band required/);

  const healthyRow = await client.integrationConnection.findFirst({ where: { artistId: healthy.id } });
  const deadRow = await client.integrationConnection.findFirst({ where: { artistId: dead.id } });
  assert.equal(healthyRow.healthStatus, "healthy");
  assert.deepEqual(healthyRow.updatedAt, before.updatedAt, "health checks preserve the grant version");
  assert.equal(deadRow.healthStatus, "needs_reconnect");
  assert.equal(deadRow.status, "active", "health never flips the connection itself");
  assert.ok(deadRow.healthCheckedAt instanceof Date);
  assert.doesNotMatch(`${deadRow.healthDetail} ${healthyRow.healthDetail}`, /EAAG/);
  const changes = await client.auditEvent.findMany({ where: { artistId: { in: [healthy.id, dead.id] }, action: "integration.token_health.changed" } });
  assert.deepEqual(changes.map((row) => [row.artistId, row.metadata.to]), [[dead.id, "needs_reconnect"]], "one audit per change, none for repeats");
});

test("a late provider response cannot mark a reconnected account unhealthy", async () => {
  const artist = await band("Reconnect Probe", randomUUID().slice(0, 8));
  const old = await metaConnection(artist.id, "page", { user: "old-user", page: "old-page" });
  const replacement = { blob: box.encryptJson({ v: 1, pageAccessToken: "new-page" }) };
  const service = new IntegrationCredentialsService(prisma, auditService, new ConfigService({}), box, {
    fetch: async () => {
      await client.integrationConnection.update({
        where: { id: old.id }, data: { encryptedSecrets: replacement, updatedAt: new Date(old.updatedAt.getTime() + 1000) }
      });
      return Response.json({ error: { code: 190 } }, { status: 400 });
    }
  });
  assert.deepEqual((await service.checkBand(artist.id)).checks, []);
  const row = await client.integrationConnection.findUniqueOrThrow({ where: { id: old.id } });
  assert.deepEqual(row.encryptedSecrets, replacement);
  assert.equal(row.healthStatus, null);
  assert.equal(await client.auditEvent.count({ where: { artistId: artist.id } }), 0);
});
