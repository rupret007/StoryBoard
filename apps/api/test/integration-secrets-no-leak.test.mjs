import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import { rotateIntegrationSecrets, formatRotateIntegrationSecretsReport } from "../../../scripts/lib/rotate-integration-secrets.mjs";

const require = createRequire(import.meta.url);
const { createTransport, addBreadcrumb, getClient } = require("@sentry/core");
const { Logger } = require("@nestjs/common");
const sentry = require("../dist/observability/sentry.js");
const { SecretBox } = require("../dist/integrations/crypto/secret-box.js");
const { IntegrationCredentialsService } = require("../dist/integrations/integration-credentials.service.js");
const { scrubSentryBreadcrumb, scrubSentryEvent } = require("@storyboard/shared");

const legacyKey = randomBytes(32).toString("base64");
const newKey = randomBytes(32).toString("base64");
const tokens = {
  llm: "sk-ant-synthetic-credential-sentinel-1234567890",
  metaUser: `EAAG${"u".repeat(12)}UserTokenPlain${"9".repeat(20)}`,
  metaPage: `EAAG${"p".repeat(12)}PageTokenPlain${"8".repeat(20)}`,
  googleRefresh: `1//0g${"r".repeat(30)}RefreshPlain`,
  googleAccess: `ya29.a0${"a".repeat(30)}AccessPlain`,
  tiktok: `act.${"t".repeat(30)}TikTokPlain`
};
const box = new SecretBox(legacyKey, `k2:${newKey}`);
const blobs = {
  llm: box.encryptJson({ artistId: "band-a", provider: "anthropic", apiKey: tokens.llm }),
  meta: box.encryptJson({ v: 1, accessToken: tokens.metaUser, pageAccessToken: tokens.metaPage, pageId: "page-1" }),
  google: box.encryptJson({ v: 1, refreshToken: tokens.googleRefresh, accessToken: tokens.googleAccess }),
  tiktok: box.encryptJson({ v: 1, accessToken: tokens.tiktok, openId: "open-1" }),
  legacyOnly: new SecretBox(legacyKey).encryptJson({ v: 1, refreshToken: tokens.googleRefresh })
};
const forbidden = [...Object.values(tokens), ...Object.values(blobs), legacyKey, newKey];

/** Everything written to the console, Nest Logger, stdout and stderr while `run` executes. */
async function captureOutput(run) {
  const lines = [];
  const originals = {
    log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug,
    out: process.stdout.write, err: process.stderr.write
  };
  const keep = (...args) => lines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg, Object.getOwnPropertyNames(arg ?? {})))).join(" "));
  for (const name of ["log", "warn", "error", "info", "debug"]) console[name] = keep;
  process.stdout.write = (chunk, ...rest) => { lines.push(String(chunk)); return originals.out.call(process.stdout, "", ...rest); };
  process.stderr.write = (chunk, ...rest) => { lines.push(String(chunk)); return originals.err.call(process.stderr, "", ...rest); };
  Logger.overrideLogger({
    log: keep, error: keep, warn: keep, debug: keep, verbose: keep, fatal: keep
  });
  try {
    await run();
  } finally {
    for (const name of ["log", "warn", "error", "info", "debug"]) console[name] = originals[name];
    process.stdout.write = originals.out;
    process.stderr.write = originals.err;
    Logger.overrideLogger(false);
  }
  return lines.join("\n");
}

function assertClean(text, where) {
  for (const value of forbidden) {
    assert.ok(!text.includes(value), `${where} leaked a secret (${value.slice(0, 6)}…)`);
  }
}

function fakePrisma({ connections, memberships }) {
  const audits = [];
  const client = {
    artistMembership: {
      findUnique: async ({ where }) => memberships.find((row) => row.operatorId === where.operatorId_artistId.operatorId && row.artistId === where.operatorId_artistId.artistId) ?? null,
      findMany: async ({ where }) => memberships.filter((row) => row.operatorId === where.operatorId && row.artistId !== where.artistId.not)
    },
    integrationConnection: {
      findUnique: async ({ where }) => connections.find((row) => row.artistId === where.artistId_provider.artistId && row.provider === where.artistId_provider.provider) ?? null,
      findFirst: async () => null,
      findMany: async ({ where }) => connections.filter((row) => row.artistId === where.artistId && where.provider.in.includes(row.provider)),
      updateMany: async ({ where, data }) => {
        const row = connections.find((item) => item.id === where.id);
        if (row) Object.assign(row, data);
        return { count: row ? 1 : 0 };
      },
      deleteMany: async ({ where }) => {
        const before = connections.length;
        for (let i = connections.length - 1; i >= 0; i -= 1) {
          if (connections[i].artistId === where.artistId && connections[i].provider === where.provider) connections.splice(i, 1);
        }
        return { count: before - connections.length };
      }
    },
    personalGoogleConnection: { findFirst: async () => null },
    socialPageSelection: { deleteMany: async () => ({ count: 0 }) },
    socialAccount: { updateMany: async () => ({ count: 0 }) },
    auditEvent: { create: async ({ data }) => { audits.push(data); return data; } },
    $transaction: async (fn) => fn(client)
  };
  return { prisma: { client }, audits };
}

const audit = (prisma) => ({ log: (input, client = prisma.client) => client.auditEvent.create({ data: input }) });
const config = { get: (key) => ({ GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret", TIKTOK_CLIENT_KEY: "tk", TIKTOK_CLIENT_SECRET: "ts" })[key] };

test("disconnect, token health and key errors never write a token, blob or key to logs or audit rows", async () => {
  const connections = [
    { id: "c-meta", artistId: "band-a", provider: "meta", status: "active", accountLabel: "Band A", encryptedSecrets: { blob: blobs.meta }, healthStatus: null },
    { id: "c-google", artistId: "band-a", provider: "google", status: "active", accountLabel: "a@example.test", encryptedSecrets: { blob: blobs.google }, healthStatus: null },
    { id: "c-tiktok", artistId: "band-a", provider: "tiktok", status: "active", accountLabel: "Band A", encryptedSecrets: { blob: blobs.tiktok }, healthStatus: null },
    { id: "c-bad", artistId: "band-a", provider: "youtube_publish", status: "active", accountLabel: "Band A", encryptedSecrets: { blob: "eyJ2IjoyLCJraWQiOiJnb25lIn0" }, healthStatus: null }
  ];
  const { prisma, audits } = fakePrisma({ connections, memberships: [{ operatorId: "op-1", artistId: "band-a", role: "owner" }] });
  const providerCalls = [];
  const calls = {
    // Providers fail loudly and echo the token back, the worst case for a log line.
    fetch: async (url, init) => {
      providerCalls.push({ url, auth: init?.headers?.Authorization ?? null });
      throw new Error(`network down for ${init?.headers?.Authorization ?? init?.body}`);
    }
  };
  const service = new IntegrationCredentialsService(prisma, audit(prisma), config, box, calls);
  const output = await captureOutput(async () => {
    const health = await service.checkBand("band-a");
    assert.deepEqual(health.checks.map((row) => row.status).sort(), ["unreachable", "unreachable", "unreachable", "unreadable"]);
    const meta = await service.disconnect("band-a", "meta", { label: "owner@example.test", operatorId: "op-1" });
    const google = await service.disconnect("band-a", "google", { label: "owner@example.test", operatorId: "op-1" });
    assert.equal(meta.revoke, "not_confirmed");
    assert.equal(google.revoke, "not_confirmed");
    for (const result of [meta, google, health]) assertClean(JSON.stringify(result), "a response");
    assert.throws(() => new SecretBox(undefined, `k1:${newKey.slice(0, 20)}`), (error) => !error.message.includes(newKey.slice(0, 20)));
    assert.throws(() => new SecretBox(legacyKey).decryptJson(box.encryptJson({ v: 1, accessToken: tokens.metaUser })), (error) => {
      assertClean(error.message, "a decrypt error");
      return true;
    });
  });
  assert.ok(providerCalls.length > 0, "the provider calls ran");
  assert.ok(providerCalls.some((call) => call.url === "https://oauth2.googleapis.com/revoke"));
  for (const call of providerCalls) assertClean(decodeURIComponent(call.url), "a provider URL");
  assert.match(output, /provider revoke not confirmed for artist band-a provider meta/);
  assertClean(output, "log output");
  assertClean(JSON.stringify(audits), "audit metadata");
  assert.deepEqual(audits.filter((row) => row.action === "integration.disconnected").map((row) => row.metadata.revoke), ["not_confirmed", "not_confirmed"]);
});

test("the rotation report and its failures name rows and key ids only", async () => {
  const rows = [{ id: "row-1", value: { blob: blobs.legacyOnly } }, { id: "row-2", value: { blob: "eyJ2IjoyLCJraWQiOiJnb25lIiwiaXYiOiJ4IiwidGFnIjoieCIsImQiOiJ4In0" } }];
  const client = {
    query: async (sql) => {
      if (/^SELECT "id" FROM "IntegrationConnection"/.test(sql)) return { rows: rows.map(({ id }) => ({ id })) };
      if (/FOR UPDATE/.test(sql) && sql.includes("IntegrationConnection")) return { rows };
      return { rows: [] };
    }
  };
  let report;
  const output = await captureOutput(async () => {
    report = await rotateIntegrationSecrets(client, { box, SecretBox, apply: false });
    console.log(formatRotateIntegrationSecretsReport(report));
  });
  assert.equal(report.models.IntegrationConnection.failed, 1);
  assert.match(output, /Failed: IntegrationConnection row-2: No integration secrets key with id "gone" is configured/);
  assertClean(output, "rotation output");
});

test("Sentry breadcrumbs and events carry no token, encrypted blob or key", async () => {
  const sent = [];
  const transport = (options) => createTransport(options, async (request) => {
    sent.push(typeof request.body === "string" ? request.body : Buffer.from(request.body).toString("utf8"));
    return { statusCode: 200 };
  });
  assert.equal(sentry.startApiObservability({ SENTRY_DSN: "https://publickey@o11.ingest.sentry.io/22", NODE_ENV: "production" }, transport), true);
  addBreadcrumb({ category: "console", message: `check ${tokens.llm} ${blobs.llm}`, data: { apiKey: tokens.llm, encryptedPayload: blobs.llm } });
  addBreadcrumb({ category: "fetch", message: `POST https://graph.facebook.com/v23.0/page-1/photos?access_token=${tokens.metaPage}`, data: { url: `https://open.tiktokapis.com/v2/oauth/revoke/?token=${tokens.tiktok}` } });
  addBreadcrumb({ category: "console", message: `saved ${blobs.meta}`, data: { encryptedSecrets: { blob: blobs.google }, blob: blobs.tiktok, refreshToken: tokens.googleRefresh, note: `Bearer ${tokens.googleAccess}` } });
  addBreadcrumb({ category: "console", message: `INTEGRATION_SECRETS_KEYS=k2:${newKey},k1:${legacyKey}`, data: { INTEGRATION_SECRETS_ENCRYPTION_KEY: legacyKey } });
  addBreadcrumb({ category: "db", message: `rotate ${blobs.legacyOnly} with ${tokens.metaUser}`, data: { encryptedPayload: blobs.meta } });
  sentry.captureApiError(new Error(`token refused: ${tokens.llm} ${blobs.llm} ${tokens.metaUser} ${tokens.tiktok} blob ${blobs.google}`), { kind: "job", jobName: "integrations.token-health" });
  assert.equal(await sentry.flushApiObservability(), true);
  assert.ok(getClient());
  assert.ok(sent.length > 0, "an event was sent");
  const body = sent.join("\n");
  assert.match(body, /\[Filtered\]/);
  assertClean(body, "the Sentry envelope");

  const crumb = scrubSentryBreadcrumb({ message: `x ${tokens.metaPage}`, data: { blob: blobs.meta, encryptedPayload: blobs.meta, pageAccessToken: tokens.metaPage } });
  assertClean(JSON.stringify(crumb), "a scrubbed breadcrumb");
  const event = scrubSentryEvent({ message: `x ${blobs.meta}`, extra: { secrets: blobs.google }, breadcrumbs: [{ message: tokens.tiktok }] });
  assertClean(JSON.stringify(event), "a scrubbed event");
});
