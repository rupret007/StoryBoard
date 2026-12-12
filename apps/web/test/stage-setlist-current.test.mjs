import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const folder = "../src/app/(app)/setlists/[id]/stage";
const packet = loadWebModule(`${folder}/show-packet.ts`);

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
    api: {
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
      useRef(initial) {
        const index = refCursor++;
        if (!(index in refs)) refs[index] = { current: initial };
        return refs[index];
      },
      useEffect(fn, deps) {
        const index = effectCursor++;
        const prev = effects[index];
        const dirty = !prev || !sameDeps(prev.deps, deps);
        effects[index] = { fn, deps, dirty, ran: prev?.ran === true };
      }
    },
    render(draw) {
      let tree;
      for (let attempt = 0; attempt < 25; attempt += 1) {
        cursor = 0;
        refCursor = 0;
        effectCursor = 0;
        rendering = true;
        rerender = false;
        tree = draw();
        rendering = false;
        if (!rerender) return tree;
      }
      throw new Error("Stage setlist did not settle");
    },
    flush() {
      for (const effect of effects) {
        if (!effect || (effect.ran && !effect.dirty)) continue;
        effect.fn();
        effect.dirty = false;
        effect.ran = true;
      }
    }
  };
}

function sameDeps(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

function mount(globals = {}) {
  const hooks = createHooks();
  const { StageSetlist } = loadWebModule(`${folder}/stage-setlist.tsx`, {
    imports: {
      react: hooks.api,
      "./show-packet": packet
    },
    globals
  });
  return {
    render(props) {
      return hooks.render(() => StageSetlist(props));
    },
    flush() {
      hooks.flush();
    }
  };
}

const items = [
  { id: "house", itemType: "song", song: { title: "House Lights Down", durationSeconds: 210 } },
  { id: "retune", itemType: "break", label: "Retune", song: null },
  { id: "second", itemType: "song", song: { title: "Second Wind", durationSeconds: 245 } }
];

function rowRef(tree) {
  const row = elements(tree).find((node) => node.type === "li" && (node.props?.ref || node.ref));
  return row?.props?.ref ?? row?.ref ?? null;
}

test("the active row is current and scrolls into view when the drawer opens or the song changes", () => {
  const layout = packet.defaultShowPacketLayout();
  const view = mount();
  const calls = [];
  const first = view.render({
    items,
    layout,
    activeId: "house",
    currentIndex: 0,
    onJump() {},
    onLayout() {}
  });
  const rows = elements(first).filter((node) => node.type === "li");
  assert.equal(rows.length, 3);
  assert.equal(rows[0].props["aria-current"], "true");
  assert.equal(rows[0].props["data-active"], "true");
  assert.equal(rows[1].props["aria-current"], undefined);
  assert.equal(rows[2].props["aria-current"], undefined);
  const ref = rowRef(first);
  assert.ok(ref, "active row ref");
  ref.current = { scrollIntoView(options) { calls.push(options); } };
  view.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].block, "center");
  assert.equal(calls[0].behavior, "smooth");

  const next = view.render({
    items,
    layout,
    activeId: "second",
    currentIndex: 2,
    onJump() {},
    onLayout() {}
  });
  const nextRows = elements(next).filter((node) => node.type === "li");
  assert.equal(nextRows[0].props["aria-current"], undefined);
  assert.equal(nextRows[2].props["aria-current"], "true");
  const moved = rowRef(next);
  moved.current = { scrollIntoView(options) { calls.push(options); } };
  view.flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].block, "center");
  assert.equal(calls[1].behavior, "smooth");

  const bare = mount();
  const quiet = bare.render({
    items,
    layout,
    activeId: "house",
    onJump() {},
    onLayout() {}
  });
  rowRef(quiet).current = {};
  assert.doesNotThrow(() => bare.flush());
});

test("scrollIntoView uses an instant jump when reduced motion is requested", () => {
  const layout = packet.defaultShowPacketLayout();
  const view = mount({
    window: {
      matchMedia(query) {
        assert.equal(query, "(prefers-reduced-motion: reduce)");
        return { matches: true };
      }
    }
  });
  const calls = [];
  const tree = view.render({
    items,
    layout,
    activeId: "house",
    onJump() {},
    onLayout() {}
  });
  rowRef(tree).current = { scrollIntoView(options) { calls.push(options); } };
  view.flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].block, "center");
  assert.equal(calls[0].behavior, "auto");
});
