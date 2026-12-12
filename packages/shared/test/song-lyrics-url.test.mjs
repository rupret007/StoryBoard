import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const shared = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

test("song lyricsUrl accepts only https and clears blank values", () => {
  const created = shared.songCreateSchema.parse({
    title: "House Lights Down",
    lyricsUrl: "  https://docs.example.test/lyrics  "
  });
  assert.equal(created.lyricsUrl, "https://docs.example.test/lyrics");
  assert.equal(shared.songCreateSchema.parse({ title: "House Lights Down", lyricsUrl: "   " }).lyricsUrl, null);
  assert.equal(shared.songCreateSchema.parse({ title: "House Lights Down", lyricsUrl: "" }).lyricsUrl, null);
  assert.equal(shared.songCreateSchema.parse({ title: "House Lights Down", lyricsUrl: null }).lyricsUrl, null);

  const patched = shared.songPatchSchema.parse({ title: "House Lights Down" });
  assert.equal(patched.lyricsUrl, undefined);
  assert.equal(shared.songPatchSchema.parse({ lyricsUrl: " " }).lyricsUrl, null);

  assert.equal(
    shared.songCreateSchema.parse({ title: "House Lights Down", chartUrl: "http://charts.example.test/chart" }).chartUrl,
    "http://charts.example.test/chart"
  );
  assert.equal(
    shared.songCreateSchema.parse({ title: "House Lights Down", lyricsUrl: " HTTPS://Docs.Example.TEST:443/lyrics " }).lyricsUrl,
    "https://docs.example.test/lyrics"
  );
  assert.equal(
    shared.songPatchSchema.parse({ lyricsUrl: "https://docs.example.test/a b" }).lyricsUrl,
    "https://docs.example.test/a%20b"
  );
});

test("song lyricsUrl rejects javascript, http, and malformed urls", () => {
  for (const lyricsUrl of [
    "javascript:alert(1)",
    "http://docs.example.test/lyrics",
    "data:text/html,hi",
    "https://",
    "notaurl",
    "https://user:secret@docs.example.test/lyrics",
    "file:///tmp/lyrics.txt"
  ]) {
    assert.equal(shared.songCreateSchema.safeParse({ title: "House Lights Down", lyricsUrl }).success, false, lyricsUrl);
    assert.equal(shared.songPatchSchema.safeParse({ lyricsUrl }).success, false, lyricsUrl);
    assert.equal(shared.isStrictHttpsUrl(lyricsUrl), false, lyricsUrl);
  }
  assert.equal(shared.isStrictHttpsUrl("https://docs.example.test/lyrics"), true);
});
