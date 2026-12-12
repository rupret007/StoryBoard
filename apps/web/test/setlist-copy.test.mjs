import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const { formatSetlistCopyText } = loadWebModule("../src/lib/setlist-copy.ts");

function assertPlain(text) {
  assert.equal(typeof text, "string");
  assert.equal(text.includes("NaN"), false, text);
  assert.equal(/(^|[^0-9])0:00([^0-9]|$)/.test(text), false, text);
  assert.equal(text.includes("0m 0s"), false, text);
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code === 0x0a) continue;
    assert.equal(code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029, false, `control ${code} in ${JSON.stringify(text)}`);
  }
  assert.equal(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text), false);
  assert.equal(text.includes("mailto:"), false);
  assert.equal(text.includes("sms:"), false);
}

test("copy text numbers songs, skips blank fields, labels breaks, and totals recorded time", () => {
  const full = formatSetlistCopyText({
    name: "Friday set",
    artistId: "band-secret",
    notes: "pat@example.test",
    items: [
      {
        itemType: "song",
        id: "item-secret",
        transitionNotes: "555-010-0199",
        song: {
          id: "song-secret",
          title: "House Lights Down",
          musicalKey: "E",
          bpm: 128,
          durationSeconds: 210,
          leadVocalist: "Pat Example",
          lyrics: "private verse",
          notes: "call Pat"
        }
      },
      { itemType: "break", label: "Retune" },
      { itemType: "note", label: "Talk" },
      { itemType: "song", song: { title: "Second Wind", musicalKey: "A", bpm: 110, durationSeconds: 245 } }
    ]
  });
  assertPlain(full);
  assert.equal(full, [
    "Friday set",
    "",
    "1. House Lights Down — E · 128 BPM · 3:30",
    "— Break: Retune —",
    "— Note: Talk —",
    "2. Second Wind — A · 110 BPM · 4:05",
    "",
    "Total runtime 7:35"
  ].join("\n"));
  assert.equal(full.includes("band-secret"), false);
  assert.equal(full.includes("pat@example.test"), false);
  assert.equal(full.includes("Pat Example"), false);
  assert.equal(full.includes("private verse"), false);
  assert.equal(full.includes("555-010-0199"), false);
  assert.equal(full.includes("song-secret"), false);

  const partial = formatSetlistCopyText({
    name: "Partial",
    items: [
      { itemType: "song", song: { title: "Only Title", musicalKey: "  ", bpm: null, durationSeconds: null } },
      { itemType: "song", song: { title: "Keyed", musicalKey: "Am" } },
      { itemType: "song", song: { title: "Tempo", bpm: 96 } },
      { itemType: "song", song: { title: "Timed", durationSeconds: 90 } },
      { itemType: "song", song: { title: "Blank meta", bpm: Number.NaN, durationSeconds: 0, musicalKey: "" } }
    ]
  });
  assertPlain(partial);
  assert.match(partial, /^1\. Only Title$/m);
  assert.match(partial, /^2\. Keyed — Am$/m);
  assert.match(partial, /^3\. Tempo — 96 BPM$/m);
  assert.match(partial, /^4\. Timed — 1:30$/m);
  assert.match(partial, /^5\. Blank meta$/m);
  assert.match(partial, /Total runtime 1:30 known · 4 durations missing/);

  const unknown = formatSetlistCopyText({
    name: "Untimed",
    items: [
      { itemType: "song", song: { title: "One", durationSeconds: null } },
      { itemType: "song", song: { title: "Two", durationSeconds: -5 } }
    ]
  });
  assertPlain(unknown);
  assert.match(unknown, /Total runtime not recorded · 2 songs/);
  assert.equal(formatSetlistCopyText({ name: "Friday", items: [] }).endsWith("No songs"), true);
  assert.equal(formatSetlistCopyText(null).startsWith("Setlist"), true);
});

test("copy text strips control characters, bidi marks, and newline injection", () => {
  const text = formatSetlistCopyText({
    name: "Friday\r\nset\u202e\u0085",
    items: [
      {
        itemType: "song",
        song: {
          title: "House\n2. Injected\u0000\u2028Lights",
          musicalKey: "E\nminor",
          bpm: 128,
          durationSeconds: 210
        }
      },
      { itemType: "break", label: "Retune\r\nnow" },
      { itemType: "song", song: { title: "sk-\nabcdefghijklmnop", musicalKey: "A", durationSeconds: null } },
      { itemType: "song", song: { title: "Hello\nattacker@example.test", durationSeconds: 45 } },
      { itemType: "note", label: "mailto:person@example.test" }
    ]
  });
  assertPlain(text);
  assert.match(text, /^Friday set$/m);
  assert.match(text, /^1\. House 2\. Injected Lights — E minor · 128 BPM · 3:30$/m);
  assert.match(text, /^— Break: Retune now —$/m);
  assert.match(text, /^2\. Song — A$/m);
  assert.match(text, /^3\. Song — 0:45$/m);
  assert.match(text, /^— Note: Note —$/m);
  assert.equal(text.split("\n").filter((line) => /^\d+\./.test(line)).length, 3);
  assert.equal(text.includes("attacker@example.test"), false);
  assert.equal(text.includes("abcdefghijklmnop"), false);
  assert.equal(text.split("\n").some((line) => line.startsWith("2. Injected")), false);
});

function createHooks() {
  const state = [];
  const refs = [];
  const effects = [];
  let cursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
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
    useReducer(reducer, initialArg, init) {
      const index = cursor++;
      if (!(index in state)) state[index] = typeof init === "function" ? init(initialArg) : initialArg;
      return [state[index], (action) => {
        const next = reducer(state[index], action);
        if (!Object.is(state[index], next)) {
          state[index] = next;
          if (rendering) rerender = true;
        }
      }];
    },
    useRef(initial) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: initial };
      return refs[index];
    },
    useEffect(fn, deps) {
      const index = effectCursor++;
      const prev = effects[index];
      const dirty = !prev || !sameDeps(prev.deps, deps);
      effects[index] = { fn, deps, cleanup: prev?.cleanup, dirty, ran: prev?.ran === true };
    },
    render(Component, props) {
      rendering = true;
      try {
        for (let attempt = 0; attempt < 25; attempt += 1) {
          cursor = 0;
          refCursor = 0;
          effectCursor = 0;
          rerender = false;
          const tree = Component(props);
          if (!rerender) return tree;
        }
        throw new Error("Setlist builder did not settle");
      } finally {
        rendering = false;
      }
    },
    flush() {
      for (const effect of effects) {
        if (!effect || (effect.ran && !effect.dirty)) continue;
        effect.cleanup?.();
        const cleanup = effect.fn();
        effect.cleanup = typeof cleanup === "function" ? cleanup : undefined;
        effect.dirty = false;
        effect.ran = true;
      }
    },
    dispose() {
      for (const effect of effects) effect?.cleanup?.();
    }
  };
}

function sameDeps(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

const songs = [
  {
    id: "s1",
    title: "House\nLights",
    musicalKey: "E",
    bpm: 128,
    durationSeconds: 210,
    leadVocalist: "Pat Example",
    lyrics: "private verse",
    active: true
  },
  { id: "s2", title: "Open Road", musicalKey: null, bpm: null, durationSeconds: null, active: true }
];

function setlist(items = [
  { id: "i1", songId: "s1", itemType: "song", label: null, transitionNotes: "555-010-0199", song: { ...songs[0], id: "s1" } },
  { id: "i2", songId: null, itemType: "break", label: "Set break", transitionNotes: null, song: null },
  { id: "i3", songId: "s2", itemType: "song", label: null, transitionNotes: null, song: songs[1] }
]) {
  return {
    id: "set-1",
    name: "Friday set",
    status: "active",
    notes: "pat@example.test",
    artistId: "band-secret",
    updatedAt: "2026-12-12T18:00:00.000Z",
    sourceKey: null,
    items
  };
}

function mountBuilder(clipboard, timers, initialSetlist = setlist()) {
  const hooks = createHooks();
  const writes = [];
  const { SetlistBuilder } = loadWebModule("../src/app/(app)/operations/setlist-builder.tsx", {
    imports: {
      react: hooks,
      "next/link": { default: "a" },
      "@storyboard/ui": { Badge: "span" },
      "lucide-react": { ArrowDown: "i", ArrowUp: "i", Plus: "i", RefreshCw: "i", Save: "i", Trash2: "i" },
      "@/lib/api": { ApiHttpError: class ApiHttpError extends Error {}, apiFetch: async () => { throw new Error("no fetch"); } }
    },
    globals: {
      navigator: { clipboard },
      setTimeout(fn, ms) {
        const entry = { fn, ms, cleared: false };
        timers.push(entry);
        return entry;
      },
      clearTimeout(entry) {
        if (entry) entry.cleared = true;
      },
      window: { addEventListener() {}, removeEventListener() {} }
    }
  });
  const createCalls = [];
  const props = {
    setlist: initialSetlist,
    songs,
    attachedEvents: [],
    artistId: "band-a",
    canManage: true,
    busy: false,
    create: async (...args) => { createCalls.push(args); },
    openWorkspace() {}
  };
  return {
    hooks,
    writes,
    createCalls,
    props,
    render(next = props) {
      return elements(hooks.render(SetlistBuilder, next));
    },
    root(next = props) {
      return hooks.render(SetlistBuilder, next);
    }
  };
}

function locate(node, pred, ancestors = []) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = locate(child, pred, ancestors);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  if (pred(node)) return { node, ancestors };
  const children = node.props?.children;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const found = locate(child, pred, [...ancestors, node]);
    if (found) return found;
  }
  return null;
}

const textOf = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join("");

test("Copy setlist writes clipboard text and clears the Copied pill", async () => {
  let copied = "";
  const timers = [];
  const view = mountBuilder({ writeText: async (value) => { copied = value; } }, timers);
  const button = view.render().find((node) => node.props?.["data-testid"] === "copy-setlist");
  assert.equal(button.props.type, "button");
  assert.equal(textOf(button), "Copy setlist");
  assert.match(button.props.className, /min-h-\[44px\]/);
  assert.match(button.props.className, /max-w-full/);
  button.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setImmediate(resolve));
  const copiedView = view.render();
  assert.match(copied, /1\. House Lights — E · 128 BPM · 3:30/);
  assert.match(copied, /— Break: Set break —/);
  assert.match(copied, /2\. Open Road/);
  assert.match(copied, /Total runtime 3:30 known · 1 duration missing/);
  assertPlain(copied);
  assert.equal(copied.includes("Pat Example"), false);
  assert.equal(copied.includes("private verse"), false);
  assert.equal(copied.includes("pat@example.test"), false);
  assert.equal(copied.includes("band-secret"), false);
  assert.equal(copied.includes("555-010-0199"), false);
  assert.equal(textOf(copiedView.find((node) => node.props?.["data-testid"] === "copy-setlist-status")), "Copied");
  assert.equal(copiedView.some((node) => node.props?.["data-testid"] === "copy-setlist-fallback"), false);
  assert.equal(view.createCalls.length, 0);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 2500);
  assert.equal(timers[0].cleared, false);

  copiedView.find((node) => node.props?.["data-testid"] === "copy-setlist").props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(timers[0].cleared, true);
  assert.equal(timers[1].ms, 2500);
  assert.equal(timers[1].cleared, false);
  timers[1].fn();
  assert.equal(view.render().some((node) => node.props?.["data-testid"] === "copy-setlist-status"), false);
});

test("a rejected clipboard shows the manual setlist text and unmount clears the timer", async () => {
  const timers = [];
  const view = mountBuilder({ writeText: async () => { throw new Error("clipboard unavailable"); } }, timers);
  view.hooks.flush();
  const button = view.render().find((node) => node.props?.["data-testid"] === "copy-setlist");
  button.props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setImmediate(resolve));
  const fallback = view.render();
  assert.match(textOf(fallback.find((node) => node.props?.role === "status" && textOf(node).includes("manually"))), /Select and copy manually\. Nothing was sent\./);
  const box = fallback.find((node) => node.props?.["data-testid"] === "copy-setlist-fallback");
  assert.equal(box.props.readOnly, true);
  assert.equal(box.props["aria-label"], "Setlist text");
  assert.match(box.props.className, /min-h-\[44px\]/);
  assert.match(box.props.className, /min-w-0/);
  assert.match(box.props.className, /max-w-full/);
  assert.match(box.props.value, /House Lights/);
  assertPlain(box.props.value);
  assert.equal(fallback.some((node) => node.props?.["data-testid"] === "copy-setlist-status"), false);
  assert.equal(view.createCalls.length, 0);

  const success = mountBuilder({ writeText: async () => {} }, timers);
  success.render();
  success.hooks.flush();
  success.render().find((node) => node.props?.["data-testid"] === "copy-setlist").props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setImmediate(resolve));
  const armed = timers.at(-1);
  assert.equal(armed.cleared, false);
  success.hooks.dispose();
  assert.equal(armed.cleared, true);

  const empty = mountBuilder({ writeText: async () => { throw new Error("should not copy"); } }, [], setlist([]));
  assert.equal(empty.render().some((node) => node.props?.["data-testid"] === "copy-setlist"), false);

  const builder = readFileSync(new URL("../src/app/(app)/operations/setlist-builder.tsx", import.meta.url), "utf8");
  assert.equal(builder.includes("window.open"), false);
  assert.equal(builder.includes("navigator.clipboard.writeText"), true);
});

test("the copy fallback sits outside summary and Dismiss clears it", async () => {
  const view = mountBuilder({ writeText: async () => { throw new Error("clipboard unavailable"); } }, []);
  view.render().find((node) => node.props?.["data-testid"] === "copy-setlist").props.onClick({ preventDefault() {}, stopPropagation() {} });
  await new Promise((resolve) => setImmediate(resolve));
  const tree = view.root();
  const box = locate(tree, (node) => node.props?.["data-testid"] === "copy-setlist-fallback");
  assert.ok(box, "fallback textarea");
  assert.equal(box.ancestors.some((node) => node.type === "summary"), false);
  assert.equal(box.ancestors.some((node) => node.type === "details"), false);
  const card = box.ancestors.find((node) => [node.props?.children].flat(2).some((child) => child?.type === "details"));
  assert.ok(card, "fallback stays in the setlist card");
  const details = [card.props.children].flat().find((node) => node?.type === "details");
  assert.equal(details?.type, "details");
  assert.match(details.props["data-testid"], /^setlist-/);
  assert.equal(details.props.open, undefined);
  assert.equal(box.node.type, "textarea");
  assert.match(box.node.props.value, /House Lights/);
  let stopped = false;
  box.node.props.onClick({ stopPropagation() { stopped = true; } });
  assert.equal(stopped, true);

  const dismiss = locate(tree, (node) => node.props?.["data-testid"] === "copy-setlist-dismiss");
  assert.equal(dismiss.node.type, "button");
  assert.equal(dismiss.node.props.type, "button");
  assert.equal(textOf(dismiss.node), "Dismiss");
  assert.match(dismiss.node.props.className, /min-h-\[44px\]/);
  assert.equal(dismiss.ancestors.some((node) => node.type === "summary"), false);
  assert.equal(dismiss.ancestors.some((node) => node.type === "details"), false);
  dismiss.node.props.onClick({ preventDefault() {}, stopPropagation() {} });
  const cleared = view.root();
  assert.equal(locate(cleared, (node) => node.props?.["data-testid"] === "copy-setlist-fallback"), null);
  assert.equal(locate(cleared, (node) => node.props?.["data-testid"] === "copy-setlist-dismiss"), null);
});
