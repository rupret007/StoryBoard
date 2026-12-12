import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { songCreateSchema, songPatchSchema } from "@storyboard/shared";
import operationsModule from "../dist/operations/operations.service.js";

const { OperationsService } = operationsModule;

test("song lyrics validate on create and patch and preserve plain text", () => {
  assert.equal(songCreateSchema.parse({ title: "Test Song" }).lyrics, undefined);
  assert.equal(songPatchSchema.parse({ title: "Test Song" }).lyrics, undefined);
  for (const [schema, base] of [[songCreateSchema, { title: "Test Song" }], [songPatchSchema, {}]]) {
    assert.equal(schema.safeParse({ ...base, lyrics: "a".repeat(20001) }).success, false);
    assert.equal(schema.safeParse({ ...base, lyrics: "a".repeat(20000) }).success, true);
    assert.equal(schema.parse({ ...base, lyrics: "" }).lyrics, null);
    assert.equal(schema.parse({ ...base, lyrics: " \n " }).lyrics, null);
    assert.equal(schema.parse({ ...base, lyrics: null }).lyrics, null);
    const lyrics = "  Example verse\n\nExample refrain  ";
    assert.equal(schema.parse({ ...base, lyrics }).lyrics, lyrics);
  }
});

test("stage view selects the ordered running order in one scoped read", async () => {
  const artistId = "test-band-a";
  const song = {
    id: "test-song", title: "Example Song", musicalKey: "Am", bpm: 120,
    durationSeconds: 180, leadVocalist: "Test Member", notes: "Example cue", lyrics: "Example verse",
    lyricsUrl: "https://docs.example.test/lyrics"
  };
  const opener = { id: "opener", itemType: "song", label: null, transitionNotes: "Example transition" };
  const pause = { id: "pause", itemType: "break", label: "Example Break", transitionNotes: null, song: null };
  const closer = { id: "closer", itemType: "song", label: "Example Closer", transitionNotes: null };
  let reads = 0;
  const service = new OperationsService({ client: { setlist: {
    async findFirst(query) {
      reads++;
      assert.deepEqual(query, {
        where: { artistId, id: "test-setlist" },
        select: {
          id: true, name: true,
          items: {
            orderBy: { sortOrder: "asc" },
            select: {
              id: true, itemType: true, label: true, transitionNotes: true,
              song: { where: { artistId }, select: Object.fromEntries(Object.keys(song).map((key) => [key, true])) }
            }
          }
        }
      });
      return {
        id: "test-setlist", name: "Example Set",
        items: [{ ...opener, song }, pause, { ...closer, song: null }]
      };
    }
  } } });
  assert.deepEqual(await service.setlistStage(artistId, "test-setlist"), {
    id: "test-setlist", name: "Example Set",
    items: [{ ...opener, song }, pause, { ...closer, song: null }]
  });
  assert.equal(reads, 1);
});

test("stage view refuses a setlist that is not on this band", async () => {
  let where = null;
  const service = new OperationsService({ client: { setlist: {
    async findFirst(query) {
      where = query.where;
      return null;
    }
  } } });
  await assert.rejects(
    () => service.setlistStage("band-b", "other-band-setlist"),
    (error) => error.getStatus() === 404 && error.message === "Setlist not found"
  );
  assert.deepEqual(where, { artistId: "band-b", id: "other-band-setlist" });
});
