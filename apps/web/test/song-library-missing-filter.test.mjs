import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule } from "./component-harness.mjs";

function song(id, lyrics, lyricsUrl = null) {
  return { id, title: id, active: true, lyrics, lyricsUrl, durationSeconds: null, sourceKey: null };
}

const mixed = [
  song("covered-lyrics", "Verse"),
  song("covered-doc", "", "https://docs.example.test/lyrics"),
  song("missing", null, null),
  song("bad-url", "  ", "http://docs.example.test/nope")
];

function createMount() {
  const state = [];
  let cursor = 0;
  let rendering = false;
  let rerender = false;
  return {
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], (value) => {
        const next = typeof value === "function" ? value(state[index]) : value;
        if (!Object.is(state[index], next)) {
          state[index] = next;
          if (rendering) rerender = true;
        }
      }];
    },
    render(Component, props) {
      rendering = true;
      try {
        for (let attempt = 0; attempt < 25; attempt += 1) {
          cursor = 0;
          rerender = false;
          const tree = Component(props);
          if (!rerender) return tree;
        }
        throw new Error("Song library did not settle");
      } finally {
        rendering = false;
      }
    }
  };
}

function loadLibrary() {
  let active = null;
  const children = Object.fromEntries([
    "conflict-warning", "time-off", "ledger-card", "settlement-sheet-card", "payouts-card", "advance-packet-card", "merch-cards",
    "my-availability", "catalog-import-form", "operations-show-control", "setlist-builder", "settlement-row"
  ].map((name) => [`./${name}`, {}]));
  const storage = {
    getItem() { throw new Error("song filter must not read localStorage"); },
    setItem() { throw new Error("song filter must not write localStorage"); },
    removeItem() { throw new Error("song filter must not write localStorage"); }
  };
  const { OperationsClient } = loadWebModule("../src/app/(app)/operations/operations-client.tsx", {
    imports: {
      ...children,
      "@storyboard/shared": shared,
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { apiFetch: async () => { throw new Error("no fetch"); }, ApiHttpError: class ApiHttpError extends Error {}, publicApiBaseUrl: () => "http://localhost:4000" },
      react: {
        useState: (initial) => active.useState(initial),
        useRef: (initial) => active.useState(() => ({ current: initial }))[0],
        useEffect() {},
        useTransition: () => [false, (work) => work()]
      }
    },
    globals: { localStorage: storage, window: { location: { href: "http://localhost/operations" }, history: { replaceState() {} } } }
  });
  function mount(Component) {
    const harness = createMount();
    return (props) => {
      active = harness;
      return harness.render(Component, props);
    };
  }
  const client = mount(OperationsClient);
  return { client, mount };
}

function workspaceProps(songs, artistId = "band-a") {
  return {
    artistId,
    currentOperatorId: null,
    initialTab: "music",
    focusEventId: null,
    focusField: null,
    eventsAvailable: true,
    readinessAvailable: true,
    setlistsAvailable: true,
    songsAvailable: true,
    bookingsAvailable: true,
    projectsAvailable: true,
    dealsAvailable: true,
    invoicesAvailable: true,
    initialEvents: [],
    timeOffRows: [],
    timeOffRules: [],
    initialReadiness: [],
    initialSongs: songs,
    initialSetlists: [],
    initialBookings: [],
    initialProjects: [],
    initialDeals: [],
    initialInvoices: [],
    initialExpenses: [],
    initialSettlements: [],
    initialTemplates: [],
    members: [],
    contacts: [],
    venues: [],
    accessState: "manage",
    isOwner: false,
    loadError: null
  };
}

function openMusic(library, songs, artistId) {
  const tree = library.client(workspaceProps(songs, artistId));
  const workspace = elements(tree).find((node) => node.type?.name === "MusicWorkspace");
  assert.ok(workspace, "music workspace");
  const renderWorkspace = library.mount(workspace.type);
  const workspaceTree = renderWorkspace(workspace.props);
  const music = elements(workspaceTree).find((node) => node.type?.name === "Music");
  assert.ok(music, "song library");
  const render = library.mount(music.type);
  return {
    render(nextSongs = songs, nextArtistId = artistId, extra = {}) {
      return render({ ...music.props, songs: nextSongs, artistId: nextArtistId, ...extra });
    }
  };
}

function songIds(tree) {
  return elements(tree).filter((node) => node.type?.name === "SongEditor").map((node) => node.props.song.id);
}

function toggle(tree) {
  return elements(tree).find((node) => node.props?.["data-testid"] === "song-library-missing-lyrics-only");
}

test("Missing lyrics only hides covered songs and restores them", () => {
  const library = loadLibrary();
  const music = openMusic(library, mixed, "band-a");
  const initial = music.render();
  const button = toggle(initial);
  assert.equal(button.props.type, "button");
  assert.equal(button.props["aria-pressed"], false);
  assert.match(button.props.className, /min-h-\[44px\]/);
  assert.match(button.props.className, /max-w-full/);
  assert.match(elements(initial).map((node) => node.props?.children).flat().join(" "), /2 songs have no lyrics/);
  assert.deepEqual(songIds(initial), ["covered-lyrics", "covered-doc", "missing", "bad-url"]);

  button.props.onClick();
  const filtered = music.render();
  assert.equal(toggle(filtered).props["aria-pressed"], true);
  assert.deepEqual(songIds(filtered), ["missing", "bad-url"]);

  toggle(filtered).props.onClick();
  const restored = music.render();
  assert.equal(toggle(restored).props["aria-pressed"], false);
  assert.deepEqual(songIds(restored), ["covered-lyrics", "covered-doc", "missing", "bad-url"]);
});

test("the missing-lyrics toggle hides at zero, resets when the band changes, and stays on for the same band", () => {
  const library = loadLibrary();
  const covered = [song("one", "Verse"), song("two", null, "https://docs.example.test/two")];
  const clear = openMusic(library, covered, "band-a");
  assert.equal(toggle(clear.render()), undefined);
  assert.deepEqual(songIds(clear.render()), ["one", "two"]);

  const music = openMusic(library, mixed, "band-a");
  toggle(music.render()).props.onClick();
  assert.deepEqual(songIds(music.render()), ["missing", "bad-url"]);

  const kept = music.render([...mixed, song("another-covered", "Chorus")], "band-a");
  assert.equal(toggle(kept).props["aria-pressed"], true);
  assert.deepEqual(songIds(kept), ["missing", "bad-url"]);

  const switched = music.render([
    song("other-covered", "Verse"),
    song("other-missing", null, null)
  ], "band-b");
  assert.equal(toggle(switched).props["aria-pressed"], false);
  assert.deepEqual(songIds(switched), ["other-covered", "other-missing"]);

  toggle(switched).props.onClick();
  assert.deepEqual(songIds(music.render([
    song("other-covered", "Verse"),
    song("other-missing", null, null)
  ], "band-b")), ["other-missing"]);

  const filled = music.render([
    song("other-covered", "Verse"),
    song("other-missing", "Now recorded", null)
  ], "band-b");
  assert.equal(toggle(filled), undefined);
  assert.deepEqual(songIds(filled), ["other-covered", "other-missing"]);

  const source = readFileSync(new URL("../src/app/(app)/operations/operations-client.tsx", import.meta.url), "utf8");
  assert.equal(source.includes("localStorage"), false);
  assert.match(source, /aria-pressed=\{missingLyricsOnlyActive\}/);
  assert.match(source, /canManage=\{props\.canManage && available\}/);
});

test("missing-lyrics count and toggle ignore inactive songs and leave the server list unchanged", () => {
  const library = loadLibrary();
  const songs = [
    song("active-covered", "Chorus"),
    song("active-missing", null, null),
    { ...song("inactive-missing", null, "http://docs.example.test/nope"), active: false },
    { ...song("inactive-covered", "Verse"), active: false },
    { ...song("unset-active", null, "https://user:secret@docs.example.test/lyrics"), active: undefined }
  ];
  const snapshot = songs.map((song) => ({ ...song }));
  const music = openMusic(library, songs, "band-a");
  const initial = music.render();
  assert.match(elements(initial).map((node) => node.props?.children).flat().join(" "), /2 songs have no lyrics/);
  assert.deepEqual(songIds(initial), ["active-covered", "active-missing", "inactive-missing", "inactive-covered", "unset-active"]);

  toggle(initial).props.onClick();
  const filtered = music.render();
  assert.equal(toggle(filtered).props["aria-pressed"], true);
  assert.deepEqual(songIds(filtered), ["active-missing", "unset-active"]);
  assert.deepEqual(songs.map((song) => song.id), snapshot.map((song) => song.id));
  assert.equal(songs[2].active, false);
  assert.equal(songs.length, snapshot.length);

  toggle(filtered).props.onClick();
  assert.deepEqual(songIds(music.render()), snapshot.map((song) => song.id));
});
