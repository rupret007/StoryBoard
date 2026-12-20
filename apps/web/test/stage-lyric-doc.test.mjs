import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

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
  let mounted;
  const packet = loadWebModule(`${folder}/show-packet.ts`);
  const { StageCurrentSongLyrics } = loadWebModule(`${folder}/stage-client.tsx`, {
    imports: {
      "@/components/offline-status": { OfflineStatus: "span" },
      react: {
        useState: (value) => mounted.useState(value),
        useEffect() {},
        useRef: (value) => ({ current: value })
      },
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
  mounted = mountComponent(StageCurrentSongLyrics);
  return mounted;
}

test("stored lyrics stay on the stage page and never open a lyric doc tab", () => {
  const view = loadLyrics();
  assert.equal(view.render({ song: song({ lyrics: "Count in", lyricsUrl: "  https://docs.example.test/lyrics  " }) }), null);
  for (const lyricsUrl of [
    "http://docs.example.test/lyrics",
    "javascript:alert(1)",
    "https://user:secret@docs.example.test/lyrics",
    "https://docs.example.test/lyrics\n",
    "https://docs.example.test/\u0007lyrics",
    "notaurl"
  ]) {
    const blocked = loadLyrics().render({ song: song({ lyrics: "Count in", lyricsUrl }) });
    assert.equal(blocked, null, lyricsUrl);
  }
});

test("a lyric doc without stored lyrics expands on this page", () => {
  const view = loadLyrics();
  const props = { song: song({ lyrics: "   ", lyricsUrl: "https://docs.example.test/lyrics" }) };
  const closed = view.render(props);
  const button = elements(closed).find((node) => node.type === "button");
  assert.equal(text(button), "Show lyrics");
  assert.equal(button.props["aria-expanded"], false);
  assert.equal(button.props["aria-controls"], "stage-current-doc-lyrics");
  assert.match(button.props.className, /min-h-\[44px\]/);
  assert.equal(button.props.style.minHeight, 44);
  assert.equal(button.props.style.minWidth, 44);
  assert.equal(elements(closed).some((node) => node.type === "a"), false);
  button.props.onClick();
  const open = view.render(props);
  assert.equal(elements(open).find((node) => node.type === "button").props["aria-expanded"], true);
  assert.match(text(open), /Lyrics are in the Doc; paste them into the song to show them here\./);
  assert.equal(elements(open).some((node) => node.type === "a" || node.props?.target === "_blank"), false);
});

test("a current song with no lyrics and no lyric doc says so", () => {
  const empty = loadLyrics().render({ song: song({ lyrics: "   ", lyricsUrl: "   " }) });
  assert.equal(text(empty), "No lyrics on file for this song.");
  assert.equal(elements(empty).some((node) => node.type === "a"), false);

  const lyricsOnly = loadLyrics().render({ song: song({ lyrics: "Count the band in on 4" }) });
  assert.equal(lyricsOnly, null);
});
