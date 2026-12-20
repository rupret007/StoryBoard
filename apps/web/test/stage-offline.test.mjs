import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const folder = "../src/app/(app)/setlists/[id]/stage";
const savedAt = "2026-12-12T18:00:00.000Z";

function song(id, title) {
  return {
    id,
    title,
    musicalKey: "A",
    bpm: 128,
    durationSeconds: 200,
    leadVocalist: "Example",
    notes: "Count in",
    lyrics: `${title} lyric`,
    lyricsUrl: "https://docs.example.test/lyrics"
  };
}

function item(id, title, songId = id) {
  return { id, itemType: "song", label: null, transitionNotes: "Hold", song: song(songId, title) };
}

function setlist(name, items) {
  return { id: "set-1", name, items };
}

const friday = setlist("Friday", [item("e1", "One", "s1"), item("e2", "Two", "s2"), item("e3", "Three", "s3")]);

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); }
  };
}

function text(node) {
  return elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string" || typeof child === "number").join(" ");
}

function httpError(status) {
  return Object.assign(new Error(`HTTP ${status}`), { status, name: "ApiHttpError" });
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
  const api = {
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
  };
  return {
    api,
    use(name) { current = name; },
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
    },
    dispose() {
      for (const hooks of owners.values()) {
        for (const effect of hooks.effects) effect?.cleanup?.();
      }
    }
  };
}

function sameDeps(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

function loadStage({ artistId = "band-a", hash = "", seed = true, respond }) {
  const storage = memoryStorage();
  const cache = loadWebModule("../src/lib/stage-setlist-cache.ts", { globals: { localStorage: storage } });
  const time = loadWebModule("../src/lib/band-local-time.ts", { globals: { Intl } });
  if (seed) cache.writeCachedStageSetlist(artistId, "set-1", friday, new Date(savedAt));
  const listeners = new Map();
  const location = { hash };
  const windowStub = {
    location,
    history: { replaceState(_state, _title, url) { location.hash = String(url); } },
    setTimeout() { return 1; },
    clearTimeout() {},
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); }
  };
  const documentStub = { addEventListener() {}, removeEventListener() {} };
  const calls = [];
  const hooks = createHooks();
  const packet = loadWebModule(`${folder}/show-packet.ts`);
  const controls = loadWebModule(`${folder}/stage-controls.ts`);
  const { StageClient } = loadWebModule(`${folder}/stage-client.tsx`, {
    imports: {
      "@/components/offline-status": { OfflineStatus: "span" },
      react: hooks.api,
      "next/link": { default: "a" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "react-dom": { createPortal: (node) => node },
      "@/lib/api": {
        scopedApiFetch: (scope) => async (path, init) => {
          calls.push({ scope, path, signal: init?.signal ?? null });
          return respond();
        }
      },
      "@/lib/band-local-time": time,
      "@/lib/stage-setlist-cache": cache,
      "./stage-controls": controls,
      "./show-packet": packet,
      "./stage-packet": { StagePacket: () => null },
      "./stage-setlist": { StageSetlist: () => null },
      "./use-wake-lock": { useWakeLock: () => ({ status: "active", request() {} }) },
      "./wake-lock-pill": { WakeLockPill: () => null }
    },
    globals: { window: windowStub, document: documentStub, localStorage: storage, AbortController, Intl }
  });
  const props = { artistId, id: "set-1" };
  return {
    cache,
    storage,
    calls,
    time,
    location,
    hooks,
    listeners,
    async show() {
      hooks.render("client", () => StageClient(props));
      hooks.flush("client");
      await new Promise((resolve) => setImmediate(resolve));
      const tree = hooks.render("client", () => StageClient(props));
      hooks.flush("client");
      return tree;
    },
    stage(tree) {
      const node = elements(tree).find((entry) => entry?.props?.setlist);
      assert.ok(node, "expected the stage setlist");
      return hooks.render("stage", () => node.type(node.props));
    },
    emit(type) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
    dispose() { hooks.dispose(); }
  };
}

function titleOf(view) {
  return elements(view).find((node) => node.type === "h1")?.props?.children;
}

function offlineNotice(view) {
  const node = elements(view).find((entry) => typeof entry?.props?.savedAt === "string" && typeof entry?.props?.onRetry === "function");
  if (!node) return undefined;
  return node.type(node.props);
}

test("a dead signal with a cached setlist keeps the songs, the offline line, and a 44px retry", async () => {
  const failures = [
    new TypeError("Failed to fetch"),
    Object.assign(new Error("timed out"), { name: "AbortError" }),
    httpError(503),
    httpError(500)
  ];
  for (const failure of failures) {
    const stage = loadStage({ hash: "#2", respond: () => { throw failure; } });
    try {
      const tree = await stage.show();
      const view = stage.stage(tree);
      assert.equal(titleOf(view), "Two", failure.name || failure.status);
      assert.match(text(view), /Friday/);
      assert.match(text(view), /128 BPM/);
      const notice = offlineNotice(view);
      const when = stage.time.formatBandLocalDateTime(savedAt);
      assert.match(when, /12:00/);
      assert.equal(when.includes("6:00"), false);
      assert.equal(text(notice), `Offline copy · saved ${when} Retry`);
      const retry = elements(notice).find((node) => node.type === "button");
      assert.equal(text(retry), "Retry");
      assert.match(retry.props.className, /min-h-11/);
      assert.equal(retry.props.style.minHeight, 44);
      assert.equal(retry.props.style.minWidth, 44);
      assert.match(notice.props.className, /min-w-0/);
      assert.match(notice.props.className, /flex-wrap/);
      const root = elements(tree).find((node) => node.props?.["data-stage-view"] !== undefined);
      assert.match(root.props.className, /overflow-x-hidden/);
      assert.equal(stage.calls[0].scope, "band-a");
      assert.equal(stage.calls[0].path, "/setlists/set-1/stage");
      const lyric = elements(view).find((node) => node.props?.song?.title === "Two");
      assert.equal(lyric.type(lyric.props), null);
      assert.equal(elements(view).some((node) => node.props?.target === "_blank"), false);
      assert.match(text(view), /Two lyric/);
    } finally {
      stage.dispose();
    }
  }
});

test("a dead signal without a cached setlist still says it could not load", async () => {
  const stage = loadStage({ seed: false, respond: () => { throw new TypeError("Failed to fetch"); } });
  try {
    const tree = await stage.show();
    assert.match(text(tree), /Couldn't load this setlist/);
    assert.equal(elements(tree).some((node) => node.props?.setlist), false);
    assert.equal(offlineNotice(tree), undefined);
    const retry = elements(tree).find((node) => node.type === "button" && text(node) === "Retry");
    assert.match(retry.props.className, /min-h-11/);
    assert.equal(retry.props.style.minHeight, 44);
  } finally {
    stage.dispose();
  }
});

test("401, 403, and 404 drop the cached setlist instead of showing it", async () => {
  for (const status of [401, 403, 404]) {
    const stage = loadStage({ respond: () => { throw httpError(status); } });
    try {
      const tree = await stage.show();
      assert.match(text(tree), /Couldn't load this setlist/);
      assert.equal(text(tree).includes("Offline copy"), false);
      assert.equal(text(tree).includes("Friday"), false);
      assert.equal(elements(tree).some((node) => node.props?.setlist), false);
      assert.equal(stage.cache.readCachedStageSetlist("band-a", "set-1"), null);
    } finally {
      stage.dispose();
    }
  }
});

test("a client error does not show another band's setlist or clear a still-valid copy", async () => {
  const stage = loadStage({ artistId: "band-b", seed: false, respond: () => { throw new TypeError("Failed to fetch"); } });
  const other = loadWebModule("../src/lib/stage-setlist-cache.ts", { globals: { localStorage: stage.storage } });
  other.writeCachedStageSetlist("band-a", "set-1", friday, new Date(savedAt));
  try {
    const tree = await stage.show();
    assert.match(text(tree), /Couldn't load this setlist/);
    assert.equal(text(tree).includes("Friday"), false);
    assert.equal(text(tree).includes("Offline copy"), false);
    assert.equal(other.readCachedStageSetlist("band-a", "set-1").payload.name, "Friday");
    assert.equal(stage.calls[0].scope, "band-b");
  } finally {
    stage.dispose();
  }
});

test("a 400 response does not fall back to the cache or delete it", async () => {
  const stage = loadStage({ respond: () => { throw httpError(400); } });
  try {
    const tree = await stage.show();
    assert.match(text(tree), /Couldn't load this setlist/);
    assert.equal(text(tree).includes("Offline copy"), false);
    assert.equal(stage.cache.readCachedStageSetlist("band-a", "set-1").payload.name, "Friday");
  } finally {
    stage.dispose();
  }
});

test("coming back online refreshes the setlist and stays on the current song", async () => {
  let live = null;
  const stage = loadStage({
    hash: "#2",
    respond: () => {
      if (!live) throw new TypeError("Failed to fetch");
      return live;
    }
  });
  try {
    const offlineTree = await stage.show();
    const offlineView = stage.stage(offlineTree);
    assert.equal(titleOf(offlineView), "Two");
    assert.ok(offlineNotice(offlineView));

    live = setlist("Friday late", [item("e3", "Three", "s3"), item("e1", "One", "s1"), item("e2", "Two", "s2")]);
    stage.emit("online");
    await stage.show();
    const view = stage.stage(await stage.show());
    assert.equal(stage.location.hash, "#3");
    assert.equal(titleOf(view), "Two");
    assert.match(text(view), /Friday late/);
    assert.equal(offlineNotice(view), undefined);
    assert.equal(stage.cache.readCachedStageSetlist("band-a", "set-1").payload.name, "Friday late");
    assert.equal(stage.calls.at(-1).scope, "band-a");
  } finally {
    stage.dispose();
  }
});

test("access lost while an offline copy is up clears it and leaves the error", async () => {
  let denied = false;
  const stage = loadStage({
    hash: "#2",
    respond: () => {
      if (!denied) throw new TypeError("Failed to fetch");
      throw httpError(403);
    }
  });
  try {
    const offlineTree = await stage.show();
    const notice = offlineNotice(stage.stage(offlineTree));
    elements(notice).find((node) => node.type === "button").props.onClick();
    denied = true;
    const tree = await stage.show();
    assert.match(text(tree), /Couldn't load this setlist/);
    assert.equal(elements(tree).some((node) => node.props?.setlist), false);
    assert.equal(text(tree).includes("Offline copy"), false);
    assert.equal(text(tree).includes("Two"), false);
    assert.equal(stage.cache.readCachedStageSetlist("band-a", "set-1"), null);
  } finally {
    stage.dispose();
  }
});
