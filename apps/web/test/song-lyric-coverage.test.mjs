import assert from "node:assert/strict";
import test from "node:test";
import { missingLyricsCount, missingLyricsLabel, openableLyricDocUrl, songLyricCoverage } from "../src/lib/song-lyric-coverage.ts";

test("lyric coverage names inline lyrics, a lyric doc, both, or neither", () => {
  assert.deepEqual(songLyricCoverage({ lyrics: "Count in", lyricsUrl: null }).badges, ["Lyrics"]);
  assert.deepEqual(songLyricCoverage({ lyrics: "", lyricsUrl: "https://docs.example.test/lyrics" }).badges, ["Lyric doc"]);
  assert.deepEqual(songLyricCoverage({
    lyrics: "Count in",
    lyricsUrl: "  https://docs.example.test/lyrics  "
  }).badges, ["Lyrics", "Lyric doc"]);
  assert.equal(openableLyricDocUrl("  https://docs.example.test/lyrics  "), "https://docs.example.test/lyrics");
  for (const lyricsUrl of [null, "", "   ", "http://docs.example.test/lyrics", "javascript:alert(1)", "https://user:secret@docs.example.test/lyrics", "https://docs.example.test/lyrics\n"]) {
    assert.deepEqual(songLyricCoverage({ lyrics: "  ", lyricsUrl }).badges, ["No lyrics"], String(lyricsUrl));
    assert.equal(songLyricCoverage({ lyrics: "  ", lyricsUrl }).hasDoc, false);
  }
});

test("missing lyric counts use one song or many songs and ignore songs that have either source", () => {
  assert.equal(missingLyricsLabel(0), null);
  assert.equal(missingLyricsLabel(missingLyricsCount([])), null);
  const songs = [
    { lyrics: "Verse", lyricsUrl: null },
    { lyrics: null, lyricsUrl: "https://docs.example.test/a" },
    { lyrics: "Both", lyricsUrl: "https://docs.example.test/b" },
    { lyrics: "", lyricsUrl: "http://docs.example.test/nope" },
    { lyrics: null, lyricsUrl: null },
    { lyrics: "   ", lyricsUrl: "notaurl" },
    { lyrics: null, lyricsUrl: "https://docs.example.test/lyrics\n" }
  ];
  assert.equal(missingLyricsCount(songs), 4);
  assert.equal(missingLyricsLabel(1), "1 song has no lyrics");
  assert.equal(missingLyricsLabel(4), "4 songs have no lyrics");
  assert.equal(missingLyricsLabel(missingLyricsCount([{ lyrics: null, lyricsUrl: null }])), "1 song has no lyrics");
});
