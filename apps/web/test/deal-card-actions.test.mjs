import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule } from "./component-harness.mjs";

const NOW = new Date("2026-12-12T18:00:00.000Z");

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
        throw new Error("Deal card actions did not settle");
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

function FixedDate(...args) {
  if (args.length === 0) return new Date(NOW);
  return new Date(...args);
}
FixedDate.now = () => NOW.getTime();
FixedDate.parse = Date.parse;
FixedDate.UTC = Date.UTC;

const textOf = (node) => elements(node).flatMap(({ props }) => [props?.children].flat()).filter((child) => typeof child === "string").join("");

function deal(patch = {}) {
  return {
    id: "deal-1",
    title: "Email pat\u200B@example.com",
    stage: "offer",
    targetDate: "2026-12-12T00:00:00.000Z",
    venue: { name: "Example Hall", city: "Dallas" },
    approvals: [{ id: "approval-1" }],
    ...patch
  };
}

function mount({ clipboard }) {
  const hooks = createHooks();
  const { DealCardActions } = loadWebModule("../src/app/(app)/booking/deal-card-actions.tsx", {
    imports: { react: hooks },
    globals: {
      Date: FixedDate,
      navigator: { clipboard },
      setTimeout(fn) { return fn; },
      clearTimeout() {}
    }
  });
  return { hooks, DealCardActions };
}

test("deal copy is a 44px read and the workspace links are tap targets", async () => {
  let written = "";
  const { hooks, DealCardActions } = mount({
    clipboard: { writeText: async (value) => { written = value; } }
  });
  const offer = deal();
  let tree = hooks.render(DealCardActions, { opportunity: offer, artistId: "band-a", canManage: true });
  hooks.flush();
  const copy = elements(tree).find(({ props }) => props?.["data-testid"] === "copy-deal-summary-deal-1");
  assert.equal(textOf(copy), "Copy deal summary");
  assert.match(copy.props.className, /min-h-11/);
  const next = elements(tree).find(({ props }) => props?.["data-testid"] === "booking-open-next-deal-1");
  const review = elements(tree).find(({ props }) => props?.["data-testid"] === "booking-review-result-deal-1");
  assert.match(next.props.className, /min-h-11/);
  assert.match(next.props.className, /inline-flex/);
  assert.equal(next.props.className.includes("text-xs"), false);
  assert.match(review.props.className, /min-h-11/);
  assert.equal(review.props.href, "/approvals#approval-approval-1");
  copy.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(written, /\[redacted\]/);
  assert.equal(written.includes("pat@"), false);
  assert.equal(written.includes("@"), false);
  assert.match(written, /Dec 12/);
  assert.equal(written.includes("Dec 11"), false);
  tree = hooks.render(DealCardActions, { opportunity: offer, artistId: "band-a", canManage: true });
  assert.equal(textOf(elements(tree).find(({ props }) => props?.["data-testid"] === "copy-deal-summary-status-deal-1")), "Copied");

  const denied = mount({ clipboard: { writeText: async () => { throw new Error("denied"); } } });
  let fallback = denied.hooks.render(denied.DealCardActions, { opportunity: offer, artistId: "band-a", canManage: false });
  denied.hooks.flush();
  elements(fallback).find(({ props }) => props?.["data-testid"] === "copy-deal-summary-deal-1").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  fallback = denied.hooks.render(denied.DealCardActions, { opportunity: offer, artistId: "band-a", canManage: false });
  const manual = elements(fallback).find(({ props }) => props?.["data-testid"] === "copy-deal-fallback-deal-1");
  assert.match(manual.props.value, /Deal summary/);
  assert.equal(manual.props.value.includes("@"), false);
  denied.hooks.render(denied.DealCardActions, { opportunity: offer, artistId: "band-b", canManage: false });
  denied.hooks.flush();
  const cleared = denied.hooks.render(denied.DealCardActions, { opportunity: offer, artistId: "band-b", canManage: false });
  assert.equal(elements(cleared).find(({ props }) => props?.["data-testid"] === "copy-deal-fallback-deal-1"), undefined);

  const hold = mount({ clipboard: { writeText: async () => {} } });
  const held = hold.hooks.render(hold.DealCardActions, { opportunity: deal({ stage: "hold", approvals: [] }), artistId: "band-a", canManage: true });
  assert.equal(elements(held).find(({ props }) => props?.["data-testid"] === "booking-open-next-deal-1"), undefined);
  assert.equal(elements(held).find(({ props }) => props?.["data-testid"] === "booking-review-result-deal-1"), undefined);
});

test("a pitched booking points to replies by name", () => {
  const { hooks, DealCardActions } = mount({});
  const tree = hooks.render(DealCardActions, { opportunity: deal({ stage: "outreach" }), artistId: "band-a", canManage: true });
  const next = elements(tree).find(({ props }) => props?.["data-testid"] === "booking-open-next-deal-1");
  assert.equal(next.props.href, "/booking?tab=replies");
  assert.equal(textOf(next), "Open replies");
});

test("a confirmed booking uses the checklist’s show link or opens the linked event directly", () => {
  const { hooks, DealCardActions } = mount({});
  const booked = deal({ stage: "confirmed", event: { id: "friday" } });
  function nextLink(opportunity) {
    const tree = hooks.render(DealCardActions, { opportunity, artistId: "band-a", canManage: true });
    return elements(tree).find(({ props }) => props?.["data-testid"] === "booking-open-next-deal-1");
  }

  assert.equal(nextLink({ ...booked, tasks: [{ id: "load-in" }] }), undefined);
  assert.equal(nextLink({ ...booked, tasks: [] }).props.href, "/operations/events/friday");
  assert.equal(nextLink({ ...booked, event: null }).props.href, "/operations");
});
