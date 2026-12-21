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

test("workspace and requirePost reject foreign social relations", async () => {
  const { SocialExecutionService } = createRequire(import.meta.url)("../dist/social/social-execution.service.js");
  const foreign = { artistId: "other" };
  for (const relation of [{ mediaAsset: foreign }, { approval: foreign }, { event: foreign },
    { sendLogs: [foreign] }, { targets: [{ account: foreign }] }]) {
    const post = { artistId: "artist", targets: [], sendLogs: [], ...relation };
    const read = ({ include }) => {
      assert.deepEqual(include.sendLogs.where, { artistId: "artist" });
      return post;
    };
    const empty = { findMany: () => [] };
    const prisma = { client: {
      artist: { findUniqueOrThrow: () => ({ name: "Stalemate" }) },
      socialPost: { findMany: args => [read(args)], findFirst: read },
      socialAccount: empty, integrationConnection: empty, bandEvent: empty,
      socialVoiceProfile: { findUnique: () => null }
    } };
    const service = new SocialService(prisma, {}, {}, { env: () => ({}), presentPost: row => row }, { draftingStatus: () => ({}) });
    assert.deepEqual((await service.workspace("artist", true)).posts, []);
    await assert.rejects(new SocialExecutionService(prisma).requirePost("artist", "post"),
      error => error.status === 404 && error.message === "Social post not found");
  }
});
