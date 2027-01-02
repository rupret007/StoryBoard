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

test("Social names a campaign draft from its own show even outside the show picker", async () => {
  const empty = { findMany: () => [] };
  const client = {
    artist: { findUniqueOrThrow: () => ({ id: "band", name: "North Wind" }) },
    socialPost: { findMany: ({ include }) => [{
      id: "draft", eventId: "cedar", status: "draft", note: "Show campaign · Tickets", targets: [], sendLogs: [],
      event: { artistId: "band", title: include.event.select.title ? "Friday at Cedar Theater" : undefined }
    }] },
    socialAccount: empty, integrationConnection: empty, bandEvent: empty,
    socialVoiceProfile: { findUnique: () => null }
  };
  const service = new SocialService({ client }, {}, {}, {
    env: () => ({}), presentPost: ({ id, note }) => ({ id, note })
  }, { draftingStatus: () => ({}) });
  const workspace = await service.workspace("band", true);
  assert.equal(workspace.posts[0].showTitle, "Friday at Cedar Theater");
  assert.equal(workspace.posts[0].showId, "cedar");
});

test("the recap picker counts only the 12 newest shows with a usable venue", async () => {
  // Even nonempty stored strings can be blank after trimming.
  const shows = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: `blank-${i}`, locationName: "  ", venue: null })),
    { id: "cedar", locationName: null, venue: { name: " Cedar Hall " } },
    { id: "blank-venue", locationName: null, venue: { name: " " } },
    ...Array.from({ length: 12 }, (_, i) => ({ id: `river-${i}`, locationName: "River Room", venue: null }))
  ];
  const empty = { findMany: () => [] };
  const client = {
    artist: { findUniqueOrThrow: () => ({ id: "band", name: "North Wind" }) },
    socialPost: empty, socialAccount: empty, integrationConnection: empty,
    socialVoiceProfile: { findUnique: () => null },
    bandEvent: { findMany: ({ where, select, cursor, skip = 0, take }) => {
      if (where.type !== "gig") return [];
      assert.equal(where.artistId, "band");
      assert.deepEqual(select.venue.where, { artistId: "band" });
      const start = cursor ? shows.findIndex(show => show.id === cursor.id) + skip : 0;
      return shows.slice(start, start + take);
    } }
  };
  const service = new SocialService({ client }, {}, {}, { env: () => ({}) }, { draftingStatus: () => ({}) });
  const { recapShows } = await service.workspace("band", true);
  assert.deepEqual(recapShows[0], { id: "cedar", locationName: "Cedar Hall" });
  assert.equal(recapShows.length, 12);
  assert.equal(recapShows.at(-1).id, "river-10");
});
