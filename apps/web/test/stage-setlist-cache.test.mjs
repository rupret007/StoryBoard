import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const savedAt = "2026-12-12T18:00:00.000Z";
const now = new Date(savedAt);

function song(id, title) {
  return {
    id,
    title,
    musicalKey: "A",
    bpm: 120,
    durationSeconds: 180,
    leadVocalist: "Example",
    notes: "Count in",
    lyrics: "Line one",
    lyricsUrl: "https://docs.example.test/lyrics"
  };
}

function setlist(name = "Friday") {
  return {
    id: "set-1",
    name,
    items: [
      { id: "e1", itemType: "song", label: null, transitionNotes: null, song: song("s1", "One") },
      { id: "e2", itemType: "break", label: "Talk", transitionNotes: "Hold", song: null }
    ]
  };
}

function memoryStorage(fail) {
  const data = new Map();
  const storage = {
    data,
    getItem(key) {
      if (fail === "get" || fail === "all") throw new Error("blocked");
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (fail === "set" || fail === "all") {
        const error = new Error("quota");
        error.name = "QuotaExceededError";
        throw error;
      }
      data.set(key, String(value));
    },
    removeItem(key) {
      if (fail === "remove" || fail === "all") throw new Error("blocked");
      data.delete(key);
    }
  };
  return storage;
}

function loadCache(storage) {
  return loadWebModule("../src/lib/stage-setlist-cache.ts", { globals: { localStorage: storage } });
}

const key = (artistId, setlistId) => `storyboard:stage-setlist:v1:${artistId}:${setlistId}`;

test("a stage setlist round-trips only for the same band and setlist", () => {
  const storage = memoryStorage();
  const cache = loadCache(storage);
  const payload = setlist();
  assert.equal(cache.writeCachedStageSetlist("band-a", "set-1", payload, now), true);
  assert.deepEqual(JSON.parse(JSON.stringify(cache.readCachedStageSetlist("band-a", "set-1"))), {
    version: 1,
    artistId: "band-a",
    setlistId: "set-1",
    savedAt,
    payload
  });
  assert.equal(storage.data.has(key("band-a", "set-1")), true);
  assert.equal(cache.readCachedStageSetlist("band-b", "set-1"), null);
  assert.equal(cache.readCachedStageSetlist("band-a", "set-2"), null);
  assert.equal(storage.data.has(key("band-b", "set-1")), false);

  cache.writeCachedStageSetlist("band-b", "set-1", { ...payload, id: "set-1", name: "Other band" }, now);
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1").payload.name, "Friday");
  assert.equal(cache.readCachedStageSetlist("band-b", "set-1").payload.name, "Other band");
});

test("stage setlist cache rejects corrupt, mismatched, and incomplete envelopes", () => {
  const storage = memoryStorage();
  const cache = loadCache(storage);
  const payload = setlist();
  const store = (value) => storage.data.set(key("band-a", "set-1"), typeof value === "string" ? value : JSON.stringify(value));

  store("{");
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1"), null);

  store({ version: 2, artistId: "band-a", setlistId: "set-1", savedAt, payload });
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1"), null);

  store({ version: 1, artistId: "band-b", setlistId: "set-1", savedAt, payload });
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1"), null);

  store({ version: 1, artistId: "band-a", setlistId: "set-9", savedAt, payload: { ...payload, id: "set-9" } });
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1"), null);

  for (const badSavedAt of ["yesterday", "", null, 42]) {
    store({ version: 1, artistId: "band-a", setlistId: "set-1", savedAt: badSavedAt, payload });
    assert.equal(cache.readCachedStageSetlist("band-a", "set-1"), null, String(badSavedAt));
  }

  store({ version: 1, artistId: "band-a", setlistId: "set-1", savedAt, payload: { id: "set-1", name: "Friday", items: "nope" } });
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1"), null);

  const badSong = setlist();
  badSong.items[0].song.bpm = "fast";
  store({ version: 1, artistId: "band-a", setlistId: "set-1", savedAt, payload: badSong });
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1"), null);

  assert.equal(cache.writeCachedStageSetlist("band-a", "set-1", { ...payload, id: "set-2" }, now), false);
  assert.equal(cache.writeCachedStageSetlist("", "set-1", payload, now), false);
  assert.equal(cache.writeCachedStageSetlist("band-a", "", payload, now), false);
  assert.equal(cache.readCachedStageSetlist("", "set-1"), null);
});

test("stage setlist cache skips oversized payloads and blocked storage", () => {
  const storage = memoryStorage();
  const cache = loadCache(storage);
  const payload = setlist();
  payload.items[0].song.lyrics = "x".repeat(cache.STAGE_SETLIST_CACHE_LIMIT);
  assert.equal(cache.writeCachedStageSetlist("band-a", "set-1", payload, now), false);
  assert.equal(storage.data.has(key("band-a", "set-1")), false);
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1"), null);

  const blocked = loadCache(memoryStorage("all"));
  assert.equal(blocked.writeCachedStageSetlist("band-a", "set-1", setlist(), now), false);
  assert.equal(blocked.readCachedStageSetlist("band-a", "set-1"), null);
  assert.doesNotThrow(() => blocked.clearCachedStageSetlist("band-a", "set-1"));
});

test("clearing a stage setlist removes only that band's copy", () => {
  const storage = memoryStorage();
  const cache = loadCache(storage);
  cache.writeCachedStageSetlist("band-a", "set-1", setlist("A"), now);
  cache.writeCachedStageSetlist("band-b", "set-1", setlist("B"), now);
  cache.clearCachedStageSetlist("band-a", "set-1");
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1"), null);
  assert.equal(cache.readCachedStageSetlist("band-b", "set-1").payload.name, "B");
  assert.doesNotThrow(() => cache.clearCachedStageSetlist("band-a", "set-1"));
});

test("stage setlist cache drops secret properties and keeps the stage fields", () => {
  const storage = memoryStorage();
  const cache = loadCache(storage);
  const payload = setlist();
  const dirty = {
    ...payload,
    email: "boss@example.test",
    token: `ghp_${"a".repeat(20)}`,
    items: payload.items.map((item) => ({ ...item, phone: "214-555-0199", song: item.song ? { ...item.song, phone: "214-555-0100" } : null }))
  };
  assert.equal(cache.writeCachedStageSetlist("band-a", "set-1", dirty, now), true);
  const stored = storage.data.get(key("band-a", "set-1"));
  assert.equal(stored.includes("@"), false);
  assert.equal(stored.includes("ghp_"), false);
  assert.equal(stored.includes("214"), false);
  assert.equal(stored.includes("Count in"), true);
  assert.equal(cache.readCachedStageSetlist("band-a", "set-1").payload.items[0].song.lyricsUrl, "https://docs.example.test/lyrics");
});

test("stage load failures fall back only for network, abort, and 5xx", () => {
  const cache = loadCache(memoryStorage());
  const abort = new Error("timed out");
  abort.name = "AbortError";
  assert.equal(cache.stageLoadFailure(abort), "offline");
  assert.equal(cache.stageLoadFailure(new TypeError("Failed to fetch")), "offline");
  assert.equal(cache.stageLoadFailure(Object.assign(new Error("down"), { status: 503 })), "offline");
  assert.equal(cache.stageLoadFailure(Object.assign(new Error("down"), { status: 500 })), "offline");
  for (const status of [401, 403, 404]) {
    assert.equal(cache.stageLoadFailure(Object.assign(new Error("denied"), { status })), "deny", String(status));
  }
  assert.equal(cache.stageLoadFailure(Object.assign(new Error("bad"), { status: 400 })), "error");
  assert.equal(cache.stageLoadFailure(new Error("boom")), "error");
});
