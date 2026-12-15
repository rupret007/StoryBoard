import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "dist", path)).href);
  return module.default ?? module;
};

const { IntegrationsStatusController } = await load("integrations/integrations-status.controller.js");
const { GMAIL_READONLY_SCOPE, GMAIL_SCOPE } = await load("integrations/google-oauth.constants.js");

const adapters = {
  gmail: { mode: "real" },
  calendar: { mode: "mock" },
  drive: { mode: "mock" },
  bandsintown: { mode: "mock" },
  ticketmaster: { mode: "mock" },
  youtube: { mode: "mock" },
  spotify: { mode: "mock" }
};

function controller({ syncEnabled, status, scopes }) {
  return new IntegrationsStatusController(
    { get: (key) => (key === "GMAIL_REPLY_SYNC_ENABLED" ? syncEnabled : undefined) },
    { resolveForArtist: async () => adapters },
    { resolveArtistId: async () => "artist-a" },
    {
      client: {
        personalGoogleConnection: { findUnique: async () => null },
        integrationConnection: {
          findUnique: async () => ({
            status,
            scopes,
            accountLabel: "booking@example.test",
            encryptedSecrets: { blob: "synthetic" }
          })
        }
      }
    }
  );
}

const req = { storyboardSession: null };

test("status asks to reconnect when reply sync is on but Gmail read was not granted", async () => {
  const result = await controller({
    syncEnabled: true,
    status: "active",
    scopes: [GMAIL_SCOPE]
  }).status({ id: "operator-a" }, req, "artist-a");
  assert.equal(result.googleConnection.status, "active");
  assert.equal(result.googleConnection.reconnectRequired, true);
  assert.equal(result.googleConnection.scopes.includes(GMAIL_READONLY_SCOPE), false);
});

test("status does not demand a reconnect for send-only Gmail when reply sync is off", async () => {
  const result = await controller({
    syncEnabled: false,
    status: "active",
    scopes: [GMAIL_SCOPE]
  }).status({ id: "operator-a" }, req, "artist-a");
  assert.equal(result.googleConnection.reconnectRequired, false);
});

test("a revoked grant still asks to reconnect even when reply sync is off", async () => {
  const result = await controller({
    syncEnabled: false,
    status: "reconnect_required",
    scopes: [GMAIL_SCOPE]
  }).status({ id: "operator-a" }, req, "artist-a");
  assert.equal(result.googleConnection.reconnectRequired, true);
});
