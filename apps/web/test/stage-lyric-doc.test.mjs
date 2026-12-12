import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const folder = "../src/app/(app)/setlists/[id]/stage";
const text = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join(" ");

function song(overrides) {
  return {
    id: "house",
    title: "House Lights Down",
    musicalKey: null,
    bpm: null,
    durationSeconds: null,
    leadVocalist: null,
    notes: null,
    lyrics: null,
    lyricsUrl: null,
    ...overrides
  };
}

function loadLyrics() {
  const packet = loadWebModule(`${folder}/show-packet.ts`);
  const { StageCurrentSongLyrics } = loadWebModule(`${folder}/stage-client.tsx`, {
    imports: {
      "next/link": { default: "a" },
      "next/navigation": { useRouter() { return { refresh() {} }; } },
      "react-dom": { createPortal: (node) => node },
      "@/lib/api": { scopedApiFetch: () => async () => ({}) },
      "@/lib/observability/band-events": { captureBandEvent() {} },
      "./stage-controls": {},
      "./show-packet": packet,
      "./stage-packet": { StagePacket() { return null; } },
      "./stage-setlist": { StageSetlist() { return null; } },
      "./use-wake-lock": { useWakeLock: () => ({ status: "idle", label: "", request() {} }) },
      "./wake-lock-pill": { WakeLockPill() { return null; } }
    }
  });
  return StageCurrentSongLyrics;
}

test("the current song opens a 44px lyric doc only for a strict https url", () => {
  const StageCurrentSongLyrics = loadLyrics();
  const linkTree = StageCurrentSongLyrics({ song: song({ lyrics: "Count in", lyricsUrl: "  https://docs.example.test/lyrics  " }) });
  const link = elements(linkTree).find((node) => node.type === "a");
  assert.equal(text(link), "Open lyric Doc");
  assert.equal(link.props.href, "https://docs.example.test/lyrics");
  assert.equal(link.props.target, "_blank");
  assert.equal(link.props.rel, "noopener noreferrer");
  assert.match(link.props.className, /min-h-\[44px\]/);
  assert.equal(link.props.style.minHeight, 44);
  assert.equal(link.props.style.minWidth, 44);

  for (const lyricsUrl of [
    "http://docs.example.test/lyrics",
    "javascript:alert(1)",
    "https://user:secret@docs.example.test/lyrics",
    "https://docs.example.test/lyrics\n",
    "https://docs.example.test/\u0007lyrics",
    "notaurl"
  ]) {
    const blocked = StageCurrentSongLyrics({ song: song({ lyrics: "Count in", lyricsUrl }) });
    assert.equal(elements(blocked).some((node) => node.type === "a"), false, lyricsUrl);
    assert.equal(elements(blocked).some((node) => text(node) === "No lyrics on file for this song."), false, lyricsUrl);
  }
});

test("a current song with no lyrics and no lyric doc says so", () => {
  const StageCurrentSongLyrics = loadLyrics();
  const empty = StageCurrentSongLyrics({ song: song({ lyrics: "   ", lyricsUrl: "   " }) });
  assert.equal(text(empty), "No lyrics on file for this song.");
  assert.equal(elements(empty).some((node) => node.type === "a"), false);

  const lyricsOnly = StageCurrentSongLyrics({ song: song({ lyrics: "Count the band in on 4" }) });
  assert.equal(lyricsOnly, null);
});
