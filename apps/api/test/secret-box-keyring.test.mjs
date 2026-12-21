import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import test from "node:test";
import {
  parseRotateIntegrationSecretsArgs,
  SECRET_MODELS
} from "../../../scripts/lib/rotate-integration-secrets.mjs";

const require = createRequire(import.meta.url);
const { SecretBox, parseSecretKeyring, LEGACY_SECRET_KID } = require("../dist/integrations/crypto/secret-box.js");
const { validateEnv, realAdapterSwitches } = require("../dist/config/env.validation.js");
const jobs = require("../dist/queue/workflow-jobs.js");

const legacy = randomBytes(32).toString("base64");
const k1 = randomBytes(32).toString("base64");
const k2 = randomBytes(32).toString("base64url");
const payload = { v: 1, refreshToken: "1//refresh-token-plaintext-value", accessToken: "ya29.access-plaintext" };

function envelope(blob) {
  return JSON.parse(Buffer.from(blob, "base64url").toString("utf8"));
}

test("without a keyring SecretBox still writes and reads v: 1 payloads", () => {
  const box = new SecretBox(legacy);
  const blob = box.encryptJson(payload);
  assert.deepEqual(Object.keys(envelope(blob)).sort(), ["d", "iv", "tag", "v"]);
  assert.equal(envelope(blob).v, 1);
  assert.deepEqual(box.decryptJson(blob), payload);
  assert.equal(box.activeKid(), LEGACY_SECRET_KID);
  assert.deepEqual(SecretBox.describe(blob), { version: 1, kid: null });
});

test("a keyring writes v: 2 with the first kid and still reads earlier v: 1 payloads", () => {
  const oldBlob = new SecretBox(legacy).encryptJson(payload);
  const box = new SecretBox(legacy, `k2:${k2}, k1:${k1}`);
  const blob = box.encryptJson(payload);
  assert.equal(envelope(blob).v, 2);
  assert.equal(envelope(blob).kid, "k2");
  assert.equal(box.activeKid(), "k2");
  assert.deepEqual(box.kids(), ["k2", "k1", "legacy"]);
  assert.deepEqual(box.decryptJson(blob), payload);
  assert.deepEqual(box.decryptJson(oldBlob), payload, "v: 1 stays readable for rollback");
  // The ciphertext never contains plaintext.
  assert.ok(!Buffer.from(blob, "base64url").toString("utf8").includes("refresh-token-plaintext"));
});

test("a v: 2 payload decrypts only with its kid and the matching key", () => {
  const writer = new SecretBox(undefined, `k1:${k1}`);
  const blob = writer.encryptJson(payload);
  assert.deepEqual(new SecretBox(undefined, `k1:${k1}`).decryptJson(blob), payload);
  assert.throws(() => new SecretBox(legacy).decryptJson(blob), /No integration secrets key with id "k1"/);
  assert.throws(() => new SecretBox(undefined, `k1:${k2}`).decryptJson(blob), /did not decrypt with its key/);
  const tampered = envelope(blob);
  tampered.d = Buffer.from("x".repeat(40)).toString("base64url");
  assert.throws(() => writer.decryptJson(Buffer.from(JSON.stringify(tampered)).toString("base64url")), /did not decrypt/);
});

test("needsRewrite and encryptJsonWith support rotation and rollback targets", () => {
  const box = new SecretBox(legacy, `k2:${k2},k1:${k1}`);
  const v1 = box.encryptJsonWith(payload, "legacy");
  const underK1 = box.encryptJsonWith(payload, "k1");
  assert.equal(SecretBox.needsRewrite(v1, "k2"), true);
  assert.equal(SecretBox.needsRewrite(underK1, "k2"), true);
  assert.equal(SecretBox.needsRewrite(underK1, "k1"), false);
  assert.equal(SecretBox.needsRewrite(v1, "legacy"), false);
  assert.equal(SecretBox.needsRewrite(underK1, "legacy"), true);
  assert.equal(envelope(v1).v, 1);
  assert.throws(() => box.encryptJsonWith(payload, "nope"), /No integration secrets key with id "nope"/);
  assert.throws(() => new SecretBox(undefined, `k1:${k1}`).encryptJsonWith(payload, "legacy"), /not configured/);
});

test("keyring errors explain the problem without echoing key text", () => {
  const short = "c2hvcnQta2V5";
  for (const [spec, pattern] of [
    [`k1:${short}`, /must be 32 random bytes/],
    [`k1:${k1},k1:${k2}`, /appears more than once/],
    [`legacy:${k1}`, /reserved/],
    [`no-colon-${k1}`, /kid:base64key/],
    [`bad kid!:${k1}`, /key id/]
  ]) {
    const parsed = parseSecretKeyring(spec);
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, pattern);
    assert.ok(!parsed.error.includes(k1) && !parsed.error.includes(short) && !parsed.error.includes(k2));
    assert.throws(() => new SecretBox(undefined, spec), (error) => !String(error.message).includes(k1));
  }
  assert.deepEqual(parseSecretKeyring("  ").entries, []);
});

const prodBase = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://storyboard:storyboard@localhost:5432/storyboard",
  REDIS_URL: "redis://localhost:6379",
  SESSION_SECRET: "production-session-secret-32chars!!",
  API_URL: "https://api.example.test"
};

test("production refuses real adapters without an integration secrets key", () => {
  for (const extra of [
    { SOCIAL_ADAPTER: "real" },
    { BOOKING_AGENT_REAL_SEND_ENABLED: "true" },
    { BOOKING_GMAIL_REQUIRE_REAL: "true" },
    { GOOGLE_REDIRECT_URI: "https://api.example.test/integrations/google/callback" }
  ]) {
    assert.throws(() => validateEnv({ ...prodBase, ...extra }), /INTEGRATION_SECRETS_KEYS or INTEGRATION_SECRETS_ENCRYPTION_KEY is required in production/);
    assert.throws(() => validateEnv({ ...prodBase, ...extra, INTEGRATION_SECRETS_ENCRYPTION_KEY: "replace-me" }), /is required in production/);
    assert.equal(validateEnv({ ...prodBase, ...extra, INTEGRATION_SECRETS_KEYS: `k1:${k1}` }).INTEGRATION_SECRETS_KEYS, `k1:${k1}`);
    assert.ok(validateEnv({ ...prodBase, ...extra, INTEGRATION_SECRETS_ENCRYPTION_KEY: legacy }));
  }
  // Simulated adapters keep starting without a key.
  assert.ok(validateEnv(prodBase));
  // Outside production the old behavior is unchanged.
  assert.ok(validateEnv({ ...prodBase, NODE_ENV: "development", SOCIAL_ADAPTER: "real" }));
  assert.deepEqual(realAdapterSwitches({ SOCIAL_ADAPTER: "mock" }), []);
});

test("an invalid INTEGRATION_SECRETS_KEYS fails validation without echoing the key", () => {
  const bad = "k1:dGhpcy1pcy1ub3QtMzItYnl0ZXM";
  assert.throws(() => validateEnv({ ...prodBase, NODE_ENV: "development", INTEGRATION_SECRETS_KEYS: bad }), (error) => {
    assert.match(error.message, /INTEGRATION_SECRETS_KEYS: key "k1" must be 32 random bytes/);
    assert.ok(!error.message.includes("dGhpcy1pcy1ub3QtMzItYnl0ZXM"));
    return true;
  });
  assert.equal(validateEnv({ ...prodBase, NODE_ENV: "development", INTEGRATION_SECRETS_KEYS: " " }).INTEGRATION_SECRETS_KEYS, undefined);
});

test("rotation arguments default to a dry run and parse rollback, target, scope and batch size", () => {
  assert.deepEqual(parseRotateIntegrationSecretsArgs([]), { apply: false, targetKid: null, batchSize: 100, artistIds: [], help: false });
  assert.equal(parseRotateIntegrationSecretsArgs(["--apply"]).apply, true);
  assert.equal(parseRotateIntegrationSecretsArgs(["--apply", "--dry-run"]).apply, false);
  assert.equal(parseRotateIntegrationSecretsArgs(["--rollback"]).targetKid, "legacy");
  assert.equal(parseRotateIntegrationSecretsArgs(["--target-kid", "k1"]).targetKid, "k1");
  assert.deepEqual(parseRotateIntegrationSecretsArgs(["--artist-id", "a", "--artist-id", "b"]).artistIds, ["a", "b"]);
  assert.equal(parseRotateIntegrationSecretsArgs(["--batch-size", "5"]).batchSize, 5);
  assert.throws(() => parseRotateIntegrationSecretsArgs(["--batch-size", "0"]), /batch-size/);
  assert.throws(() => parseRotateIntegrationSecretsArgs(["--rollback", "--target-kid", "k1"]), /cannot be combined/);
  assert.throws(() => parseRotateIntegrationSecretsArgs(["--target-kid"]), /needs a key id/);
  assert.throws(() => parseRotateIntegrationSecretsArgs(["--wat"]), /Unknown option/);
  assert.deepEqual(SECRET_MODELS.map((row) => row.model), ["IntegrationConnection", "PersonalGoogleConnection", "SocialPageSelection", "BandLlmCredential"]);
});

test("token health is a retryable per-band scan in the scheduled fan-out", () => {
  assert.equal(jobs.isScan("integrations.token-health"), true);
  assert.equal(jobs.scanIds["integrations.token-health"], "repeat-integrations-token-health");
  assert.equal(jobs.jobOptions("integrations.token-health").attempts, 3);
  const opts = jobs.bandJobOptions("integrations.token-health", "band-a", 1000);
  assert.notEqual(opts.jobId, jobs.bandJobOptions("integrations.token-health", "band-b", 1000).jobId);
});
