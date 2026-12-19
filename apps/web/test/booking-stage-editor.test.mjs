import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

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
        throw new Error("BookingStageEditor did not settle");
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
    }
  };
}

function sameDeps(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

function mount() {
  const hooks = createHooks();
  const { BookingStageEditor } = loadWebModule("../src/app/(app)/booking/booking-stage-editor.tsx", {
    imports: {
      react: hooks,
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { apiFetch: async () => ({}), ApiHttpError: class ApiHttpError extends Error {} },
      "./booking-conflict-warning": { useBookingConflictLookup: () => undefined }
    }
  });
  return { hooks, BookingStageEditor };
}

function opportunity(patch = {}) {
  return {
    id: "o1", title: "Example Hall show", stage: "hold", updatedAt: "2026-12-01T00:00:00.000Z",
    targetDate: "2027-03-13T00:00:00.000Z", proposedFeeMinor: null, proposedCurrency: null,
    negotiationConditions: null, venue: { name: "Example Hall" }, ...patch
  };
}

const value = (tree) => elements(tree).find(({ type }) => type === "select")?.props.value;

test("confirming the booking elsewhere resyncs the stale stage dropdown instead of showing a disabled, no-longer-available option", () => {
  const { hooks, BookingStageEditor } = mount();
  const props = { opportunity: opportunity(), artistId: "band-a", canManage: true, dateConflicts: undefined, onSaved: () => {} };
  let tree = hooks.render(BookingStageEditor, props);
  hooks.flush();
  assert.equal(value(tree), "hold");

  const confirmed = { ...props, opportunity: opportunity({ stage: "confirmed", updatedAt: "2026-12-02T00:00:00.000Z" }) };
  tree = hooks.render(BookingStageEditor, confirmed);
  hooks.flush();
  tree = hooks.render(BookingStageEditor, confirmed);
  assert.equal(value(tree), "confirmed", "the dropdown must track the booking's real recorded stage, not a stale local selection");
  assert.equal(elements(tree).some(({ props: p }) => p?.children?.[0] === undefined && typeof p?.children === "string" && p.children.includes("no longer available")), false);
});

test("picking a different next stage is not clobbered by an unrelated re-render where the recorded stage has not changed", () => {
  const { hooks, BookingStageEditor } = mount();
  const base = opportunity();
  const props = { opportunity: base, artistId: "band-a", canManage: true, dateConflicts: undefined, onSaved: () => {} };
  let tree = hooks.render(BookingStageEditor, props);
  hooks.flush();
  const select = elements(tree).find(({ type }) => type === "select");
  select.props.onChange({ target: { value: "confirmed" } });
  tree = hooks.render(BookingStageEditor, props);
  hooks.flush();
  assert.equal(value(tree), "confirmed");

  tree = hooks.render(BookingStageEditor, { ...props, opportunity: { ...base } });
  hooks.flush();
  tree = hooks.render(BookingStageEditor, { ...props, opportunity: { ...base } });
  assert.equal(value(tree), "confirmed", "an unrelated re-render must not discard the user's pending stage selection");
});
