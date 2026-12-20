import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const folder = "../src/app/(app)/setlists/[id]/stage";
const packet = loadWebModule(`${folder}/show-packet.ts`);
const { defaultShowPacketLayout, stageRuntimeRemaining, stageSongs } = packet;

function song(id, seconds, title = id) {
  return {
    id,
    itemType: "song",
    order: 1,
    title,
    key: "E",
    tuning: null,
    bpm: 120,
    durationSeconds: seconds,
    cue: null,
    lyrics: null,
    lyricsUrl: null
  };
}

function marker(id, itemType) {
  return { ...song(id, null, itemType), itemType, order: 0, key: null, bpm: null };
}

const set = [
  song("house", 210, "House Lights Down"),
  marker("retune", "break"),
  song("second", 245, "Second Wind"),
  song("open", null, "Open Road")
];

function assertClean(label) {
  assert.equal(label == null || typeof label === "string", true);
  if (typeof label !== "string") return;
  assert.equal(label.includes("NaN"), false, label);
  assert.equal(label.includes("0m 0s"), false, label);
  assert.equal(/-\d/.test(label), false, label);
}

test("remaining runtime covers an empty set, the top, the middle, the last song, and a bad index", () => {
  assert.equal(stageRuntimeRemaining([], 0), null);
  assert.equal(stageRuntimeRemaining([], -3), null);
  assert.equal(stageRuntimeRemaining([marker("only", "break"), marker("talk", "note")], 0), null);

  const fromTop = stageRuntimeRemaining(set, 0);
  assert.equal(fromTop, "Remaining · ~7m 35s · 3 songs left");
  assertClean(fromTop);

  const mid = stageRuntimeRemaining(set, 2);
  assert.equal(mid, "Remaining · ~4m 5s · 2 songs left");
  assert.equal(stageRuntimeRemaining(set, 1), mid, "a break still counts the songs from here through the end");

  assert.equal(stageRuntimeRemaining(set, 3), "Last song");
  assert.equal(stageRuntimeRemaining(set, 99), "Last song");
  assert.equal(stageRuntimeRemaining(set, 3.9), "Last song");
  assert.equal(stageRuntimeRemaining(set, -8), fromTop);
  assert.equal(stageRuntimeRemaining(set, Number.NaN), fromTop);
  assert.equal(stageRuntimeRemaining(set, Number.POSITIVE_INFINITY), fromTop);

  const timedLast = [song("one", 210, "One"), song("two", 245, "Two")];
  assert.equal(stageRuntimeRemaining(timedLast, 1), "Final song · 4:05");
  assert.equal(stageRuntimeRemaining(timedLast, 40), "Final song · 4:05");
  assert.equal(stageRuntimeRemaining([song("only", 210, "Only")], 0), "Final song · 3:30");
  assert.equal(stageRuntimeRemaining([song("only", null, "Only")], 0), "Last song");
});

test("missing, blank, and negative durations never become a zero or NaN clock", () => {
  const unknown = [song("a", null), song("b", Number.NaN), song("c", -30), song("d", 0)];
  const label = stageRuntimeRemaining(unknown, 0);
  assert.equal(label, "Remaining · 4 songs left");
  assertClean(label);
  assert.equal(stageRuntimeRemaining(unknown, 2), "Remaining · 2 songs left");

  const partial = [song("known", 30), song("missing", null)];
  assert.equal(stageRuntimeRemaining(partial, 0), "Remaining · ~0m 30s · 2 songs left");
  assert.equal(stageRuntimeRemaining([song("hour", 3600), song("tail", 61)], 0), "Remaining · 1h 1m 1s · 2 songs left");

  const trailingBreak = [song("last", 90, "Last"), marker("talk", "note")];
  assert.equal(stageRuntimeRemaining(trailingBreak, 1), null);
  assert.equal(stageRuntimeRemaining(trailingBreak, 8), null);
  assertClean(stageRuntimeRemaining(trailingBreak, 0));
});

test("stage songs from the packet use the same remaining clock", () => {
  const items = [
    { id: "house", itemType: "song", song: { title: "House Lights Down", durationSeconds: 210 } },
    { id: "retune", itemType: "break", label: "Retune", song: null },
    { id: "open", itemType: "song", song: { title: "Open Road", durationSeconds: null } }
  ];
  const songs = stageSongs(items, {});
  assert.equal(stageRuntimeRemaining(songs, 0), "Remaining · ~3m 30s · 2 songs left");
  assert.equal(stageRuntimeRemaining(songs, 2), "Last song");
});

function mountSetlist() {
  let mounted;
  const loaded = loadWebModule(`${folder}/stage-setlist.tsx`, {
    imports: {
      react: {
        useState: (initial) => mounted.useState(initial),
        useRef(initial) { return { current: initial }; },
        useEffect() {}
      },
      "./show-packet": packet
    }
  });
  mounted = mountComponent(loaded.StageSetlist);
  return {
    render(props) {
      return elements(mounted.render(props));
    }
  };
}

const text = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join("");

test("Jump to current is a 44px control, marks the active row, and clamps the index", () => {
  const layout = defaultShowPacketLayout();
  const items = [
    { id: "house", itemType: "song", song: { title: "House Lights Down", durationSeconds: 210 } },
    { id: "retune", itemType: "break", label: "Retune", song: null },
    { id: "second", itemType: "song", song: { title: "Second Wind", durationSeconds: 245 } }
  ];
  let jumped = null;
  const view = mountSetlist();
  const tree = view.render({
    items,
    layout,
    activeId: "second",
    currentIndex: 2,
    onJump(index) { jumped = index; },
    onLayout() {}
  });
  const jump = tree.find((node) => node.props?.["data-testid"] === "stage-jump-to-current");
  const runtime = tree.find((node) => node.props?.["data-testid"] === "stage-setlist-runtime");
  assert.ok(tree.indexOf(jump) < tree.indexOf(runtime), "the jump control sits at the top of the drawer");
  assert.equal(jump.type, "button");
  assert.equal(jump.props.type, "button");
  assert.equal(text(jump), "Jump to current");
  assert.match(jump.props.className, /min-h-\[44px\]/);
  assert.match(jump.props.className, /max-w-full/);
  assert.equal(jump.props.style.minHeight, 44);
  assert.equal(jump.props.style.minWidth, 44);
  jump.props.onClick();
  assert.equal(jumped, 2);

  const rows = tree.filter((node) => node.type === "li");
  const active = rows.filter((node) => node.props?.["data-active"] === "true");
  assert.equal(active.length, 1);
  assert.match(text(active[0]), /· Current/);
  assert.equal(active[0].props["data-active"], "true");
  const marker = elements(active[0]).find((node) => node.props?.["data-testid"] === "stage-current-marker");
  assert.equal(text(marker), " · Current");
  for (const row of rows) {
    if (row.props?.["data-active"] === "true") continue;
    assert.equal(text(row).includes("Current"), false);
  }

  let clamped = null;
  const far = mountSetlist();
  const farTree = far.render({
    items,
    layout,
    activeId: "house",
    currentIndex: 40,
    onJump(index) { clamped = index; },
    onLayout() {}
  });
  farTree.find((node) => node.props?.["data-testid"] === "stage-jump-to-current").props.onClick();
  assert.equal(clamped, 2);

  const empty = mountSetlist().render({
    items: [],
    layout,
    activeId: null,
    currentIndex: 0,
    onJump() { throw new Error("empty set should not jump"); },
    onLayout() {}
  });
  assert.equal(empty.some((node) => node.props?.["data-testid"] === "stage-jump-to-current"), false);
});

function memoryStorage() {
  const data = new Map();
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); }
  };
}

function createHooks() {
  const owners = new Map();
  let current = "client";
  function slot(name = current) {
    if (!owners.has(name)) {
      owners.set(name, { states: [], refs: [], effects: [], cursor: 0, refCursor: 0, effectCursor: 0, rendering: false, rerender: false });
    }
    return owners.get(name);
  }
  return {
    api: {
      useState(initial) {
        const hooks = slot();
        const index = hooks.cursor++;
        if (!(index in hooks.states)) hooks.states[index] = typeof initial === "function" ? initial() : initial;
        return [hooks.states[index], (value) => {
          const next = typeof value === "function" ? value(hooks.states[index]) : value;
          if (!Object.is(hooks.states[index], next)) {
            hooks.states[index] = next;
            if (hooks.rendering) hooks.rerender = true;
          }
        }];
      },
      useRef(initial) {
        const hooks = slot();
        const index = hooks.refCursor++;
        if (!(index in hooks.refs)) hooks.refs[index] = { current: initial };
        return hooks.refs[index];
      },
      useEffect(fn, deps) {
        const hooks = slot();
        const index = hooks.effectCursor++;
        const prev = hooks.effects[index];
        const dirty = !prev || !sameDeps(prev.deps, deps);
        hooks.effects[index] = { fn, deps, cleanup: prev?.cleanup, dirty, ran: prev?.ran === true };
      }
    },
    render(name, draw) {
      const hooks = slot(name);
      let tree;
      for (let attempt = 0; attempt < 25; attempt += 1) {
        current = name;
        hooks.cursor = 0;
        hooks.refCursor = 0;
        hooks.effectCursor = 0;
        hooks.rendering = true;
        hooks.rerender = false;
        tree = draw();
        hooks.rendering = false;
        if (!hooks.rerender) return tree;
      }
      throw new Error(`${name} did not settle`);
    },
    flush(name) {
      const hooks = slot(name);
      for (const effect of hooks.effects) {
        if (!effect || (effect.ran && !effect.dirty)) continue;
        effect.cleanup?.();
        const cleanup = effect.fn();
        effect.cleanup = typeof cleanup === "function" ? cleanup : undefined;
        effect.dirty = false;
        effect.ran = true;
      }
    }
  };
}

function sameDeps(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

const stageItems = [
  { id: "house", itemType: "song", label: null, transitionNotes: null, song: { id: "s1", title: "House Lights Down", musicalKey: "E", bpm: 128, durationSeconds: 210, leadVocalist: null, notes: null, lyrics: "Count in", lyricsUrl: null } },
  { id: "retune", itemType: "break", label: "Retune", transitionNotes: null, song: null },
  { id: "second", itemType: "song", label: null, transitionNotes: null, song: { id: "s2", title: "Second Wind", musicalKey: "A", bpm: 110, durationSeconds: 245, leadVocalist: null, notes: null, lyrics: null, lyricsUrl: null } },
  { id: "open", itemType: "song", label: null, transitionNotes: null, song: { id: "s3", title: "Open Road", musicalKey: "G", bpm: 96, durationSeconds: null, leadVocalist: null, notes: null, lyrics: null, lyricsUrl: null } }
];

function loadStage(hash) {
  const storage = memoryStorage();
  const hooks = createHooks();
  const location = { hash };
  const seen = [];
  function StageSetlist(props) {
    seen.push(props);
    return null;
  }
  const { StageClient } = loadWebModule(`${folder}/stage-client.tsx`, {
    imports: {
      "@/components/offline-status": { OfflineStatus: "span" },
      react: hooks.api,
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "react-dom": { createPortal: (node) => node },
      "@/lib/api": { scopedApiFetch: () => async () => ({ id: "set-1", name: "Friday set", items: stageItems }) },
      "@/lib/band-local-time": { formatBandLocalDateTime: () => "saved" },
      "@/lib/stage-setlist-cache": {
        clearCachedStageSetlist() {},
        readCachedStageSetlist: () => null,
        stageLoadFailure: () => "offline",
        writeCachedStageSetlist() {}
      },
      "./stage-controls": loadWebModule(`${folder}/stage-controls.ts`),
      "./show-packet": packet,
      "./stage-packet": { StagePacket: () => null },
      "./stage-setlist": { StageSetlist },
      "./use-wake-lock": { useWakeLock: () => ({ status: "active", request() {} }) },
      "./wake-lock-pill": { WakeLockPill: () => null }
    },
    globals: {
      window: {
        location,
        history: { replaceState() {} },
        setTimeout() { return 1; },
        clearTimeout() {},
        addEventListener() {},
        removeEventListener() {}
      },
      document: { addEventListener() {}, removeEventListener() {} },
      localStorage: storage,
      AbortController,
      Intl
    }
  });
  const props = { artistId: "band-a", id: "set-1" };
  function performance(tree) {
    const node = elements(tree).find((entry) => entry?.props?.setlist);
    assert.ok(node, "stage performance");
    return { node, view: hooks.render("stage", () => node.type(node.props)) };
  }
  return {
    seen,
    hooks,
    async show() {
      hooks.render("client", () => StageClient(props));
      hooks.flush("client");
      await new Promise((resolve) => setImmediate(resolve));
      const tree = hooks.render("client", () => StageClient(props));
      hooks.flush("client");
      return { ...performance(tree), refresh() { return performance(hooks.render("client", () => StageClient(props))); } };
    }
  };
}

test("stage mode keeps the set clock and draws the remaining runtime under it", async () => {
  const stage = await loadStage("#1").show();
  const runtime = elements(stage.view).find((node) => node.props?.["data-testid"] === "stage-runtime");
  const remaining = elements(stage.view).find((node) => node.props?.["data-testid"] === "stage-runtime-remaining");
  assert.match(text(runtime), /Set runtime 7:35 known · 1 missing/);
  assert.equal(text(remaining), "Remaining · ~7m 35s · 3 songs left");
  assertClean(text(remaining));
  assert.equal(elements(stage.view).find((node) => node.props?.["aria-label"] === "Decrease text size").props.type, "button");
  assert.equal(elements(stage.view).find((node) => node.props?.["aria-label"] === "Increase text size").props.type, "button");
  assert.equal(elements(stage.view).find((node) => node.props?.style?.fontSize).props.style.fontSize, 24);

  elements(stage.view).find((node) => node.type === "button" && text(node) === "Setlist").props.onClick();
  const drawer = stage.refresh();
  const passed = elements(drawer.view).find((entry) => typeof entry.props?.currentIndex === "number" && typeof entry.props?.onJump === "function");
  assert.equal(passed.props.currentIndex, 0);

  const last = await loadStage("#4").show();
  assert.equal(text(elements(last.view).find((node) => node.props?.["data-testid"] === "stage-runtime-remaining")), "Last song");
  assert.match(text(elements(last.view).find((node) => node.props?.["data-testid"] === "stage-runtime")), /Set runtime 7:35 known · 1 missing/);
});
