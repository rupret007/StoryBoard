import "reflect-metadata";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test, { after } from "node:test";
import pg from "pg";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import { rotateIntegrationSecrets } from "../../../../scripts/lib/rotate-integration-secrets.mjs";

const databaseUrl = requireTestDatabaseUrl();
process.env.DATABASE_URL = databaseUrl;

const require = createRequire(import.meta.url);
const { createPrismaClient } = require("../../dist/lib/prisma.js");
const { SecretBox } = require("../../dist/integrations/crypto/secret-box.js");

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const client = createPrismaClient();
const artists = [];
const operators = [];

after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: operators } } });
  await client.$disconnect();
});

const oldKey = randomBytes(32).toString("base64");
const newKey = randomBytes(32).toString("base64");
const newerKey = randomBytes(32).toString("base64");

/** Seeds every stored-secret column for two bands with v: 1 payloads under the old key. */
async function seed(perModel) {
  const suffix = randomUUID().slice(0, 8);
  const oldBox = new SecretBox(oldKey);
  const bandA = await client.artist.create({ data: { name: "Rotation Probe A", slug: `rotation-a-${suffix}` } });
  const bandB = await client.artist.create({ data: { name: "Rotation Probe B", slug: `rotation-b-${suffix}` } });
  artists.push(bandA.id, bandB.id);
  const expected = new Map();
  const providers = ["google", "meta", "youtube_publish", "tiktok"];
  for (const [index, band] of [bandA, bandB].entries()) {
    for (const provider of providers.slice(0, perModel)) {
      const secret = { v: 1, refreshToken: `refresh-${provider}-${index}-${suffix}`, accessToken: `access-${provider}-${index}` };
      const row = await client.integrationConnection.create({ data: {
        artistId: band.id, provider, status: "active", scopes: [], encryptedSecrets: { blob: oldBox.encryptJson(secret), note: "kept" }
      } });
      expected.set(`IntegrationConnection:${row.id}`, secret);
    }
    for (let n = 0; n < perModel; n += 1) {
      const bound = { artistId: band.id, provider: ["openai", "anthropic"][n] ?? `fixture-${n}`, apiKey: `synthetic-rotation-${suffix}` };
      const credential = await client.bandLlmCredential.create({ data: {
        artistId: band.id, provider: bound.provider, model: "fixture", suffix: suffix.slice(-4), encryptedPayload: oldBox.encryptJson(bound)
      } });
      expected.set(`BandLlmCredential:${credential.id}`, bound);
      const operator = await client.operator.create({ data: { email: `rotation-${suffix}-${index}-${n}@example.test` } });
      operators.push(operator.id);
      await client.artistMembership.create({ data: { artistId: band.id, operatorId: operator.id, role: "member" } });
      const secret = { v: 1, refreshToken: `personal-${index}-${n}-${suffix}` };
      await client.personalGoogleConnection.create({ data: {
        artistId: band.id, operatorId: operator.id, status: "active", scopes: [], encryptedSecrets: { blob: oldBox.encryptJson(secret) }
      } });
      expected.set(`PersonalGoogleConnection:${band.id}/${operator.id}`, secret);
      const selection = { v: 1, scopes: ["pages_show_list"], userAccessToken: `user-${index}-${n}-${suffix}`, pages: [{ id: `p${n}`, name: `Page ${n}` }] };
      const row = await client.socialPageSelection.create({ data: {
        artistId: band.id, operatorId: operator.id, encryptedPayload: oldBox.encryptJson(selection), expiresAt: new Date(Date.now() + 60_000)
      } });
      expected.set(`SocialPageSelection:${row.id}`, selection);
    }
  }
  // A connection without secrets is left alone.
  await client.integrationConnection.create({ data: { artistId: bandA.id, provider: "stripe", status: "pending", scopes: [] } });
  return { artistIds: [bandA.id, bandB.id], expected };
}

async function storedBlobs(artistIds) {
  const blobs = new Map();
  for (const row of await client.integrationConnection.findMany({ where: { artistId: { in: artistIds }, NOT: { provider: "stripe" } } })) {
    assert.equal(row.encryptedSecrets.note, "kept", "the JSON wrapper keeps its other fields");
    blobs.set(`IntegrationConnection:${row.id}`, row.encryptedSecrets.blob);
  }
  for (const row of await client.personalGoogleConnection.findMany({ where: { artistId: { in: artistIds } } })) {
    blobs.set(`PersonalGoogleConnection:${row.artistId}/${row.operatorId}`, row.encryptedSecrets.blob);
  }
  for (const row of await client.socialPageSelection.findMany({ where: { artistId: { in: artistIds } } })) {
    blobs.set(`SocialPageSelection:${row.id}`, row.encryptedPayload);
  }
  for (const row of await client.bandLlmCredential.findMany({ where: { artistId: { in: artistIds } } })) {
    blobs.set(`BandLlmCredential:${row.id}`, row.encryptedPayload);
  }
  return blobs;
}

function assertAllDecrypt(blobs, expected, box, label) {
  assert.equal(blobs.size, expected.size, `${label}: every seeded row is present`);
  for (const [key, blob] of blobs) assert.deepEqual(box.decryptJson(blob), expected.get(key), `${label}: ${key}`);
}

function assertNoneDecrypt(blobs, box, label) {
  for (const [key, blob] of blobs) assert.throws(() => box.decryptJson(blob), undefined, `${label}: ${key} must not decrypt`);
}

async function withPg(run) {
  const pgClient = new pg.Client({ connectionString: databaseUrl });
  await pgClient.connect();
  try {
    return await run(pgClient);
  } finally {
    await pgClient.end();
  }
}

test("rotation re-encrypts 100% of rows in all four models, only the new key reads them, and rollback restores the old key", async () => {
  const { artistIds, expected } = await seed(3);
  assert.equal(expected.size, 24);
  const before = await storedBlobs(artistIds);
  const updatedAtBefore = (await client.integrationConnection.findMany({ where: { artistId: { in: artistIds } }, orderBy: { id: "asc" } })).map((row) => row.updatedAt.getTime());

  const rotating = new SecretBox(oldKey, `k1:${newKey}`);
  // A dry run reads everything and writes nothing.
  const dry = await withPg((pgClient) => rotateIntegrationSecrets(pgClient, { box: rotating, SecretBox, artistIds, batchSize: 4 }));
  assert.equal(dry.apply, false);
  assert.deepEqual(Object.values(dry.models).map((row) => row.total), [6, 6, 6, 6]);
  assert.deepEqual(Object.values(dry.models).map((row) => row.rewritten), [6, 6, 6, 6]);
  assert.deepEqual(await storedBlobs(artistIds), before, "a dry run leaves every row untouched");

  const applied = await withPg((pgClient) => rotateIntegrationSecrets(pgClient, { box: rotating, SecretBox, artistIds, batchSize: 4, apply: true }));
  assert.equal(applied.targetKid, "k1");
  assert.deepEqual(applied.failed, []);
  for (const stats of Object.values(applied.models)) {
    assert.equal(stats.rewritten, stats.total, "100% of rows were re-encrypted");
    assert.equal(stats.failed, 0);
  }
  const rotated = await storedBlobs(artistIds);
  for (const [key, blob] of rotated) {
    assert.notEqual(blob, before.get(key));
    assert.deepEqual(SecretBox.describe(blob), { version: 2, kid: "k1" }, key);
  }
  // The new key alone reads every row; the old key alone reads none.
  assertAllDecrypt(rotated, expected, new SecretBox(undefined, `k1:${newKey}`), "new key only");
  assertNoneDecrypt(rotated, new SecretBox(oldKey), "old key only");
  const updatedAtAfter = (await client.integrationConnection.findMany({ where: { artistId: { in: artistIds } }, orderBy: { id: "asc" } })).map((row) => row.updatedAt.getTime());
  assert.deepEqual(updatedAtAfter, updatedAtBefore, "rotation does not look like a reconnect");

  // Re-running is a no-op.
  const again = await withPg((pgClient) => rotateIntegrationSecrets(pgClient, { box: rotating, SecretBox, artistIds, apply: true }));
  assert.deepEqual(Object.values(again.models).map((row) => [row.rewritten, row.alreadyCurrent]), [[0, 6], [0, 6], [0, 6], [0, 6]]);

  // Rollback writes v: 1 under the old key, which the previous release reads.
  const rollback = await withPg((pgClient) => rotateIntegrationSecrets(pgClient, { box: rotating, SecretBox, artistIds, targetKid: "legacy", apply: true }));
  assert.deepEqual(Object.values(rollback.models).map((row) => row.rewritten), [6, 6, 6, 6]);
  const rolledBack = await storedBlobs(artistIds);
  for (const blob of rolledBack.values()) assert.deepEqual(SecretBox.describe(blob), { version: 1, kid: null });
  assertAllDecrypt(rolledBack, expected, new SecretBox(oldKey), "old key after rollback");
  assertNoneDecrypt(rolledBack, new SecretBox(undefined, `k1:${newKey}`), "new key after rollback");
});

test("a key-to-key rotation can roll back to the previous kid, and an undecryptable row rolls its batch back", async () => {
  const { artistIds, expected } = await seed(2);
  const ring = new SecretBox(oldKey, `k2:${newerKey},k1:${newKey}`);
  await withPg((pgClient) => rotateIntegrationSecrets(pgClient, { box: ring, SecretBox, artistIds, targetKid: "k1", apply: true }));
  await withPg((pgClient) => rotateIntegrationSecrets(pgClient, { box: ring, SecretBox, artistIds, apply: true }));
  const underK2 = await storedBlobs(artistIds);
  for (const blob of underK2.values()) assert.equal(SecretBox.describe(blob).kid, "k2");
  assertAllDecrypt(underK2, expected, new SecretBox(undefined, `k2:${newerKey}`), "k2 only");

  const back = await withPg((pgClient) => rotateIntegrationSecrets(pgClient, { box: ring, SecretBox, artistIds, targetKid: "k1", apply: true }));
  assert.deepEqual(back.failed, []);
  assertAllDecrypt(await storedBlobs(artistIds), expected, new SecretBox(undefined, `k1:${newKey}`), "rolled back to k1");

  // A row written under an unknown key stops the run and leaves its batch untouched.
  const stray = await client.integrationConnection.findFirst({ where: { artistId: artistIds[0], provider: "google" } });
  const foreign = new SecretBox(undefined, `zz:${randomBytes(32).toString("base64")}`).encryptJson({ v: 1, refreshToken: "x" });
  await client.integrationConnection.update({ where: { id: stray.id }, data: { encryptedSecrets: { blob: foreign, note: "kept" } } });
  const beforeFailure = await storedBlobs(artistIds);
  const failed = await withPg((pgClient) => rotateIntegrationSecrets(pgClient, { box: ring, SecretBox, artistIds, apply: true, batchSize: 1000 }));
  assert.equal(failed.stopped, true);
  assert.deepEqual(failed.failed.map((row) => [row.model, row.row]), [["IntegrationConnection", stray.id]]);
  assert.match(failed.failed[0].reason, /No integration secrets key with id "zz"/);
  assert.equal(failed.models.IntegrationConnection.rewritten, 0);
  assert.deepEqual(await storedBlobs(artistIds), beforeFailure, "the failed batch rolled back and later models were not started");
});

test("the CLI is a dry run by default, applies with --apply, and never prints key or token text", async () => {
  const { artistIds, expected } = await seed(1);
  const run = promisify(execFile);
  const env = {
    PATH: process.env.PATH,
    DATABASE_URL: databaseUrl,
    INTEGRATION_SECRETS_ENCRYPTION_KEY: oldKey,
    INTEGRATION_SECRETS_KEYS: `k1:${newKey}`,
    DOTENV_CONFIG_PATH: "/nonexistent/.env"
  };
  const scope = artistIds.flatMap((id) => ["--artist-id", id]);
  const dry = await run(process.execPath, ["scripts/rotate-integration-secrets.mjs", ...scope], { cwd: root, env });
  assert.match(dry.stdout, /^Dry run: re-encrypt under key id "k1" for 2 band\(s\)\./);
  assert.match(dry.stdout, /IntegrationConnection: 2 rows, 2 would be re-encrypted/);
  assert.match(dry.stdout, /BandLlmCredential: 2 rows, 2 would be re-encrypted/);
  assert.match(dry.stdout, /Nothing was written/);
  for (const blob of (await storedBlobs(artistIds)).values()) assert.equal(SecretBox.describe(blob).version, 1);

  const applied = await run(process.execPath, ["scripts/rotate-integration-secrets.mjs", "--apply", "--batch-size", "1", ...scope], { cwd: root, env });
  assert.match(applied.stdout, /PersonalGoogleConnection: 2 rows, 2 re-encrypted/);
  assert.match(applied.stdout, /BandLlmCredential: 2 rows, 2 re-encrypted/);
  assert.match(applied.stdout, /SocialPageSelection: 2 rows, 2 re-encrypted/);
  assertAllDecrypt(await storedBlobs(artistIds), expected, new SecretBox(undefined, `k1:${newKey}`), "after CLI apply");

  const rollback = await run(process.execPath, ["scripts/rotate-integration-secrets.mjs", "--apply", "--rollback", ...scope], { cwd: root, env });
  assert.match(rollback.stdout, /v: 1 rollback format/);
  assertAllDecrypt(await storedBlobs(artistIds), expected, new SecretBox(oldKey), "after CLI rollback");
  const printed = dry.stdout + dry.stderr + applied.stdout + applied.stderr + rollback.stdout + rollback.stderr;
  for (const secret of [oldKey, newKey, ...[...expected.values()].map((row) => row.apiKey ?? row.refreshToken ?? row.userAccessToken)]) {
    assert.ok(!printed.includes(secret), "CLI output never includes key or token text");
  }
  await assert.rejects(
    run(process.execPath, ["scripts/rotate-integration-secrets.mjs", "--target-kid", "missing", ...scope], { cwd: root, env }),
    (error) => /Key id "missing" is not configured/.test(error.stderr) && !error.stderr.includes(newKey)
  );
});

test("rotation refuses an AI key copied to another band even under the current key", async () => {
  const { artistIds } = await seed(1);
  const source = await client.bandLlmCredential.findFirstOrThrow({ where: { artistId: artistIds[0] } });
  const target = await client.bandLlmCredential.findFirstOrThrow({ where: { artistId: artistIds[1] } });
  await client.bandLlmCredential.update({ where: { id: target.id }, data: { encryptedPayload: source.encryptedPayload } });
  const report = await withPg(pgClient => rotateIntegrationSecrets(pgClient, {
    box: new SecretBox(oldKey), SecretBox, artistIds, apply: true
  }));
  assert.deepEqual(report.failed.map(row => [row.model, row.row]), [["BandLlmCredential", target.id]]);
  assert.ok(!JSON.stringify(report).includes(source.encryptedPayload));
});

test("rotation rejects a same-band provider swap", async () => {
  const { artistIds } = await seed(2);
  const [first, second] = await client.bandLlmCredential.findMany({ where: { artistId: artistIds[0] } });
  for (const [row, other] of [[first, second], [second, first]]) {
    await client.bandLlmCredential.update({ where: { id: row.id }, data: { encryptedPayload: other.encryptedPayload } });
  }
  const report = await withPg(pgClient => rotateIntegrationSecrets(pgClient, {
    box: new SecretBox(oldKey), SecretBox, artistIds, apply: true
  }));
  assert.deepEqual(report.failed.map(row => row.row).sort(), [first.id, second.id].sort());
});
