import "reflect-metadata";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};

const { googleConnectionStatus } = await load("integrations/google-connection-status.js");

function config(values) {
  return { get: (key) => values[key] };
}

const db = {
  integrationConnection: { findUnique: async () => null },
  personalGoogleConnection: { findUnique: async () => null }
};

const operator = { id: "op-1", email: "owner@example.com", name: "Owner" };
const oauth = {
  GOOGLE_CLIENT_ID: "google-client",
  GOOGLE_CLIENT_SECRET: "google-secret",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/auth/google/callback"
};

test("shell Gmail status treats a SecretBox keyring as OAuth-configured", async () => {
  const withKeyring = await googleConnectionStatus(db, config({
    ...oauth, INTEGRATION_SECRETS_KEYS: "k1:example-keyring-material"
  }), operator, "band-a");
  assert.equal(withKeyring.googleOauthConfigured, true);

  const withLegacyKey = await googleConnectionStatus(db, config({
    ...oauth, INTEGRATION_SECRETS_ENCRYPTION_KEY: "legacy-encryption-key"
  }), operator, "band-a");
  assert.equal(withLegacyKey.googleOauthConfigured, true);

  const missingSecrets = await googleConnectionStatus(db, config(oauth), operator, "band-a");
  assert.equal(missingSecrets.googleOauthConfigured, false);
});

test("extracted Google connection status still reads the Round 4 keyring", () => {
  const source = readFileSync(join(dir, "../src/integrations/google-connection-status.ts"), "utf8");
  assert.match(source, /INTEGRATION_SECRETS_KEYS: c\.get<string>\("INTEGRATION_SECRETS_KEYS"\)/);
  const booking = readFileSync(join(dir, "../src/booking-agent/booking-agent.controller.ts"), "utf8");
  assert.match(booking, /INTEGRATION_SECRETS_KEYS: this\.config\.get<string>\("INTEGRATION_SECRETS_KEYS"\)/);
});
