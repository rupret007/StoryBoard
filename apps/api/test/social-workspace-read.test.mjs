import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const { SocialService } = createRequire(import.meta.url)("../dist/social/social.service.js");

test("GET workspace makes no writes, including for an owner while the adapter is mock", async () => {
  const write = async () => {
    throw new Error("GET /social wrote");
  };
  const client = {
    artist: { findUniqueOrThrow: async () => ({ id: "artist", name: "Stalemate", socialAdapterMode: "mock" }) },
    socialPost: { findMany: async () => [], create: write, update: write },
    socialAccount: { findMany: async () => [], upsert: write, create: write, update: write },
    integrationConnection: { findMany: async () => [] },
    bandEvent: { findMany: async () => [] },
    socialVoiceProfile: { findUnique: async () => null, upsert: write, create: write },
    $transaction: write
  };
  const service = new SocialService(
    { client },
    { create: write },
    { log: write },
    { env: () => ({ SOCIAL_ADAPTER: "mock" }) },
    { draftingStatus: () => ({ notice: "Template drafts." }) }
  );
  const workspace = await service.workspace("artist", true);
  assert.equal(workspace.voiceKey, "stalemate");
  assert.deepEqual(workspace.enabledPlatforms, ["facebook", "instagram", "youtube"]);
  assert.equal(workspace.adapterMode, "mock");
  assert.equal(workspace.accounts.length, 0);
});
