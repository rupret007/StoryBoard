import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { createRequire } from "node:module";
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
const { CredentialsController } = require("../../dist/llm/credentials.controller.js");
const { ArtistExportService } = require("../../dist/artists/artist-export.service.js");
const { SecretBox } = require("../../dist/integrations/crypto/secret-box.js");
const material = Buffer.alloc(32, 26).toString("base64");
const secret = "synthetic-credentials-session";
const client = createPrismaClient();
const prisma = { client };
const audit = new AuditService(prisma);
const artists = [];
const operators = [];

after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: operators } } });
  await client.$disconnect();
});

async function band(label) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: `Example ${label}`, slug: `example-automation-${label}-${suffix}` } });
  artists.push(artist.id);
  const owner = await client.operator.create({ data: { email: `owner-${label}-${suffix}@example.test` } });
  const member = await client.operator.create({ data: { email: `member-${label}-${suffix}@example.test` } });
  operators.push(owner.id, member.id);
  await client.artistMembership.createMany({ data: [
    { artistId: artist.id, operatorId: owner.id, role: "owner" },
    { artistId: artist.id, operatorId: member.id, role: "member" }
  ] });
  return { artistId: artist.id, owner: { id: owner.id, email: owner.email, name: null }, member: { id: member.id, email: member.email, name: null } };
}

test("owner-only provider settings, isolation, safe probes and ZIP exclusion", async t => {
  const a = await band("http-a");
  const b = await band("http-b");
  const viewer = await client.operator.create({ data: { email: `viewer-${randomUUID()}@example.test` } });
  operators.push(viewer.id);
  await client.artistMembership.create({ data: { artistId: a.artistId, operatorId: viewer.id, role: "viewer" } });
  const box = new SecretBox(material);
  const module = await Test.createTestingModule({
    controllers: [CredentialsController],
    providers: [
      AuthService, SignupPolicyService, SessionAuthGuard, MembershipService, RolePolicyService, AuditService,
      { provide: SecretBox, useValue: box },
      { provide: ConfigService, useValue: new ConfigService({ SESSION_SECRET: secret, SIGNUP_MODE: "invite" }) },
      { provide: PrismaService, useValue: prisma }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const headers = (operatorId, artistId, json) => ({
    cookie: `sb_session=${signSessionPayload({ v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 60_000 }, secret)}`,
    "x-artist-id": artistId, ...(json ? { "content-type": "application/json" } : {})
  });
  const call = (method, url, operatorId, artistId, payload) =>
    app.inject({ method, url, headers: headers(operatorId, artistId, Boolean(payload)), ...(payload ? { payload } : {}) });
  const originalFetch = globalThis.fetch;
  try {
    const path = "/llm-credentials";
    const apiKey = "synthetic-only-sentinel-1726";
    const save = { action: "save", provider: "openai", model: "gpt-5.4-mini", apiKey };
    const probe = { action: "test", provider: "openai" };
    const remove = { action: "remove", provider: "openai" };
    const post = body => call("POST", path, a.owner.id, a.artistId, body);
    const requests = [];
    globalThis.fetch = async (url, options) => {
      requests.push({ url, options });
      throw new Error(apiKey);
    };
    const where = { artistId: a.artistId };
    const preview = { ...headers(a.owner.id, a.artistId, true),
      cookie: `sb_session=${signSessionPayload({ v: 1, operatorId: a.owner.id, currentArtistId: a.artistId,
        devBypass: true, iat: Date.now(), exp: Date.now() + 60_000 }, secret)}` };
    for (const request of [{ method: "GET" }, { method: "POST", payload: save }]) {
      const response = await app.inject({ url: path, ...request });
      assert.equal(response.statusCode, 401);
      assert.ok(!response.body.includes(apiKey));
    }
    for (const body of [save, probe, remove]) {
      assert.equal((await app.inject({ url: path, method: "POST", headers: preview, payload: body })).statusCode, 403);
      assert.equal((await call("POST", path, viewer.id, a.artistId, body)).statusCode, 403);
      assert.equal((await call("POST", path, a.member.id, a.artistId, body)).statusCode, 403);
      assert.equal((await call("POST", path, a.owner.id, b.artistId, body)).statusCode, 403);
    }
    assert.equal((await call("GET", path, a.owner.id, b.artistId)).statusCode, 403);
    for (const body of [{ ...save, baseUrl: "https://invalid.test" }, { ...save, model: "../other" }, { ...save, provider: "custom" }]) {
      const invalid = await post(body);
      assert.equal(invalid.statusCode, 400);
      assert.ok(!invalid.body.includes(apiKey));
    }
    assert.equal(await client.bandLlmCredential.count({ where }), 0);
    const disabled = t.mock.method(box, "configured", () => false);
    assert.equal((await post(save)).statusCode, 503);
    assert.equal(await client.bandLlmCredential.count({ where }), 0);
    disabled.mock.restore();
    const postB = body => call("POST", path, b.owner.id, b.artistId, body);
    const savedB = await postB({ ...save, apiKey: "synthetic-other-band-Q7XZ" });
    assert.equal(savedB.json().credentials[0].masked, "••••Q7XZ");
    const saved = await post(save);
    assert.equal(saved.statusCode, 200);
    const row = await client.bandLlmCredential.findFirstOrThrow({ where });
    assert.ok(!JSON.stringify(row).includes(apiKey));
    const read = await call("GET", path, a.member.id, a.artistId);
    for (const response of [saved, read]) {
      assert.equal(response.headers["cache-control"], "private, no-store");
      assert.ok(!response.body.includes("Q7XZ"));
    }
    assert.equal((await call("GET", path, a.member.id, b.artistId)).statusCode, 403);
    assert.deepEqual(read.json().credentials, [{
      provider: save.provider, model: save.model, masked: "••••1726", checkedAt: null, checkStatus: null
    }]);
    assert.equal(requests.length, 0);
    const checked = await post(probe);
    assert.equal(checked.json().credentials[0].checkStatus, "unavailable");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://api.openai.com/v1/models/gpt-5.4-mini");
    assert.equal((await post(probe)).statusCode, 429);
    const zip = await new ArtistExportService(prisma, audit).exportZip(a.artistId, a.owner);
    assert.ok(!zip.includes("BandLlmCredential"));
    const outputs = [saved.body, read.body, checked.body, zip.toString(),
      JSON.stringify(await client.auditEvent.findMany({ where })),
      JSON.stringify(await client.bandLlmReceipt.findMany({ where }))];
    for (const value of outputs) {
      for (const sentinel of [apiKey, row.encryptedPayload, JSON.parse(Buffer.from(row.encryptedPayload, "base64url").toString()).d]) {
        assert.ok(!value.includes(sentinel), "credential sentinel escaped");
      }
    }
    for (const binding of [{ artistId: b.artistId, provider: "openai" }, { artistId: a.artistId, provider: "anthropic" }]) {
      await client.bandLlmCooldown.deleteMany({ where });
      const encryptedPayload = new SecretBox(material).encryptJson({ ...binding, apiKey });
      await client.bandLlmCredential.updateMany({ where, data: { encryptedPayload } });
      assert.equal((await post(probe)).json().credentials[0].checkStatus, "unavailable");
    }
    assert.equal((await post(remove)).statusCode, 200);
    assert.equal(await client.bandLlmCredential.count({ where }), 0);
    assert.equal((await post(probe)).statusCode, 404);
    assert.equal(requests.length, 1);

    // A's cooldown survives removal but cannot block B, or a second provider.
    globalThis.fetch = async (url, options) => {
      requests.push({ url, options });
      return new Response(null, { status: 200 });
    };
    assert.equal((await postB(probe)).json().credentials[0].checkStatus, "connected");
    const anthropic = { ...save, provider: "anthropic", model: "claude-sonnet-4-6" };
    const testAnthropic = { action: "test", provider: "anthropic" };
    assert.equal((await post(anthropic)).statusCode, 200);
    assert.equal((await post(testAnthropic)).json().credentials[0].checkStatus, "connected");
    const last = requests.at(-1);
    assert.equal(last.url, "https://api.anthropic.com/v1/models/claude-sonnet-4-6");
    assert.equal(last.options.method, "GET");
    assert.equal(last.options.headers.Authorization, `Bearer ${apiKey}`);
    assert.equal(last.options.headers["anthropic-version"], "2026-10-21");
    const replace = async suffix => post({ ...anthropic, apiKey: `synthetic-private-${suffix}` });
    async function unchecked(suffix) {
      const fresh = await call("GET", path, a.owner.id, a.artistId);
      assert.deepEqual(fresh.json().credentials, [{ provider: anthropic.provider, model: anthropic.model,
        masked: `••••${suffix}`, checkedAt: null, checkStatus: null }]);
    }
    assert.equal((await replace("1122")).statusCode, 200);
    await unchecked("1122");
    await client.bandLlmCooldown.deleteMany({ where });
    const receipts = await client.bandLlmReceipt.count({ where });
    globalThis.fetch = async () => {
      await replace("3344");
      return new Response(null, { status: 200 });
    };
    assert.equal((await post(testAnthropic)).statusCode, 404);
    await unchecked("3344");
    assert.equal(await client.bandLlmReceipt.count({ where }), receipts);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});
