import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const folder = "../src/app/(app)/setlists/[id]/stage";

function createReact() {
  const states = [];
  const refs = [];
  const effects = [];
  let cursor = 0;
  let refCursor = 0;
  let effectCursor = 0;
  return {
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
      return [states[index], (value) => {
        states[index] = typeof value === "function" ? value(states[index]) : value;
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
    begin() {
      cursor = 0;
      refCursor = 0;
      effectCursor = 0;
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
    cleanup() {
      for (const effect of effects) effect?.cleanup?.();
    }
  };
}

function sameDeps(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

function installWakeLock({ supported = true, fail = false } = {}) {
  const requests = [];
  let attempts = 0;
  const listeners = new Map();
  const windowListeners = new Map();
  const documentStub = {
    visibilityState: "visible",
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); }
  };
  const windowStub = {
    addEventListener(type, fn) { windowListeners.set(type, fn); },
    removeEventListener(type, fn) { if (windowListeners.get(type) === fn) windowListeners.delete(type); }
  };
  const navigatorStub = {};
  if (supported) {
    navigatorStub.wakeLock = {
      request: async (type) => {
        attempts += 1;
        if (fail) throw new Error("wake lock unavailable");
        const sentinel = {
          type,
          released: false,
          releaseCalls: 0,
          onRelease: undefined,
          async release() {
            this.released = true;
            this.releaseCalls += 1;
            this.onRelease?.();
          },
          addEventListener(eventType, fn) {
            if (eventType === "release") this.onRelease = fn;
          }
        };
        requests.push(sentinel);
        return sentinel;
      }
    };
  }
  return { requests, attempts: () => attempts, listeners, windowListeners, documentStub, navigatorStub, windowStub };
}

async function flushMicrotasks() {
  for (let step = 0; step < 6; step += 1) await Promise.resolve();
}

function loadHook(react, environment) {
  return loadWebModule(`${folder}/use-wake-lock.ts`, {
    imports: { react },
    globals: { document: environment.documentStub, navigator: environment.navigatorStub, window: environment.windowStub }
  });
}

async function settle(react, useWakeLock) {
  react.begin();
  useWakeLock(true);
  react.flush();
  await flushMicrotasks();
  react.begin();
  return useWakeLock(true);
}

test("useWakeLock acquires a screen lock and releases it when stage mode closes", async () => {
  const react = createReact();
  const environment = installWakeLock();
  const { useWakeLock, wakeLockLabel } = loadHook(react, environment);
  const view = await settle(react, useWakeLock);
  assert.equal(view.status, "active");
  assert.equal(view.label, "Wake Lock Active");
  assert.equal(wakeLockLabel("active"), "Wake Lock Active");
  assert.equal(environment.requests.length, 1);
  assert.equal(environment.requests[0].type, "screen");
  react.cleanup();
  await flushMicrotasks();
  assert.equal(environment.requests[0].releaseCalls, 1);
  assert.equal(environment.requests[0].released, true);
});

test("useWakeLock re-acquires after the tab is hidden and shown again", async () => {
  const react = createReact();
  const environment = installWakeLock();
  const { useWakeLock } = loadHook(react, environment);
  const active = await settle(react, useWakeLock);
  assert.equal(active.status, "active");
  assert.equal(environment.requests.length, 1);

  environment.documentStub.visibilityState = "hidden";
  environment.listeners.get("visibilitychange")();
  react.begin();
  assert.equal(useWakeLock(true).status, "idle");
  assert.equal(environment.requests.length, 1);

  environment.documentStub.visibilityState = "visible";
  environment.listeners.get("visibilitychange")();
  const again = await settle(react, useWakeLock);
  assert.equal(again.status, "active");
  assert.equal(again.label, "Wake Lock Active");
  assert.equal(environment.requests.length, 2);
});

test("useWakeLock stays idle when the browser rejects the request so the player can tap again", async () => {
  const react = createReact();
  const environment = installWakeLock({ fail: true });
  const { useWakeLock, wakeLockLabel } = loadHook(react, environment);
  const view = await settle(react, useWakeLock);
  assert.equal(view.status, "idle");
  assert.equal(view.label, wakeLockLabel("idle"));
  assert.equal(view.label, "Tap to keep awake");
  assert.equal(environment.attempts(), 1);
  assert.equal(environment.requests.length, 0);
});

test("useWakeLock reports unsupported browsers and does not request a lock", async () => {
  const react = createReact();
  const environment = installWakeLock({ supported: false });
  const { useWakeLock, wakeLockLabel } = loadHook(react, environment);
  const view = await settle(react, useWakeLock);
  assert.equal(view.status, "unsupported");
  assert.equal(view.label, wakeLockLabel("unsupported"));
  assert.equal(view.label, "Unsupported");
  assert.equal(environment.listeners.has("visibilitychange"), false);
  view.request();
  await flushMicrotasks();
  assert.equal(view.status, "unsupported");
});

test("pageshow re-requests the wake lock after a persisted return and drops its listener on close", async () => {
  const react = createReact();
  const environment = installWakeLock();
  const { useWakeLock } = loadHook(react, environment);
  const active = await settle(react, useWakeLock);
  assert.equal(active.status, "active");
  assert.equal(environment.requests.length, 1);
  const pageshow = environment.windowListeners.get("pageshow");
  assert.equal(typeof pageshow, "function");

  pageshow({ persisted: false });
  await flushMicrotasks();
  assert.equal(environment.requests.length, 1, "a visible page with a live lock does not request a second lock");

  pageshow({ persisted: true });
  const restored = await settle(react, useWakeLock);
  assert.equal(restored.status, "active");
  assert.equal(environment.requests.length, 2);
  assert.equal(environment.requests[0].released, true);

  environment.requests[1].released = true;
  pageshow({ persisted: false });
  const reacquired = await settle(react, useWakeLock);
  assert.equal(reacquired.status, "active");
  assert.equal(environment.requests.length, 3);

  react.cleanup();
  assert.equal(environment.windowListeners.has("pageshow"), false);
  assert.equal(environment.listeners.has("visibilitychange"), false);
  const attempts = environment.attempts();
  pageshow({ persisted: true });
  await flushMicrotasks();
  assert.equal(environment.attempts(), attempts);
});

test("the wake lock pill names the live status and the unsupported fallback", () => {
  const { WakeLockPill } = loadWebModule(`${folder}/wake-lock-pill.tsx`, {
    imports: {
      "./use-wake-lock": loadWebModule(`${folder}/use-wake-lock.ts`),
      "./show-packet": loadWebModule(`${folder}/show-packet.ts`)
    }
  });
  const active = renderToStaticMarkup(createElement(WakeLockPill, { status: "active", onRequest() {} }));
  assert.match(active, /Screen awake/);
  assert.match(active, /Wake Lock Active/);
  assert.match(active, /data-testid="wake-lock-status"/);
  const idle = renderToStaticMarkup(createElement(WakeLockPill, { status: "idle", onRequest() {} }));
  assert.match(idle, /Tap to keep awake/);
  assert.match(idle, /min-height:44px/);
  assert.match(idle, /min-width:44px/);
  const unsupported = renderToStaticMarkup(createElement(WakeLockPill, { status: "unsupported", onRequest() {} }));
  assert.match(unsupported, /Unsupported/);
  assert.match(unsupported, /Keep your screen on in phone settings/);
});
