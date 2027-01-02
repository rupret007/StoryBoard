import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

function browser() {
  const location = new URL("https://example.test/show-day?event=tonight");
  const storage = new Map();
  const entries = new Map();
  const reader = { available: true, previous: null };
  const registration = {
    active: { state: "activated" },
    installing: null,
    waiting: null,
    update: async () => registration
  };
  const cache = {
    match: async (path) => entries.get(path)?.clone(),
    put: async (path, response) => entries.set(path, response),
    delete: async (path) => entries.delete(path),
    keys: async () => [...entries.keys()].map((path) => new URL(path, location))
  };
  const globals = {
    location, URL, URLSearchParams, Response, Event,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
      key: (index) => [...storage.keys()][index] ?? null,
      get length() { return storage.size; }
    },
    caches: {
      match: async (path, { cacheName }) => {
        if (path !== "/offline-show") return;
        if (reader.previous && cacheName === "bandduder-reader-" + reader.previous) return new Response(reader.previous);
        if (cacheName === "bandduder-reader-v3" && reader.available) return new Response("v3");
      },
      open: async () => cache,
      delete: async () => entries.clear()
    },
    window: { isSecureContext: true, dispatchEvent() {} },
    navigator: { serviceWorker: { register: async () => registration, ready: Promise.resolve(registration) } }
  };
  const offline = loadWebModule("../src/lib/offline-show.ts", { globals });
  offline.setOfflineScope("user:band");
  return { offline, location, entries, reader, globals, registration };
}

const packet = { kind: "packet", model: { eventId: "tonight", title: "Hall" } };

for (const [previous, alreadyInstalling] of [["v1", true], ["v1", false], ["v2", true], ["v2", false]]) {
  test(`a ready ${previous} reader saves the latest packet when v3 ${alreadyInstalling ? "is installing" : "needs an update"}`, async () => {
    const { offline, reader, registration, entries } = browser();
    const path = offline.showPath();
    reader.previous = previous;
    reader.available = false;
    const worker = Object.assign(new EventTarget(), { state: "installing" });
    if (alreadyInstalling) registration.installing = worker;
    registration.update = async () => {
      registration.installing = worker;
      return registration;
    };

    const saved = offline.saveShow("user:band", path, packet);
    await new Promise(setImmediate);
    assert.equal(entries.size, 0);
    assert.equal(registration.installing, worker);
    reader.available = true;
    worker.state = "installed";
    worker.dispatchEvent(new Event("statechange"));
    await new Promise(setImmediate);
    assert.equal(entries.size, 0, previous + " still handles offline reloads");
    registration.installing = null;
    registration.active = worker;
    worker.state = "activated";
    worker.dispatchEvent(new Event("statechange"));
    assert.equal(await saved, true);
    assert.equal((await offline.readOfflineShow()).model.title, "Hall");
  });
}

test("offline packets require the same account, band and event, and expire after a day", async () => {
  const { offline, location, entries } = browser();
  const path = offline.showPath();
  assert.equal(await offline.saveShow("user:band", path, packet), true);
  location.search = "?eventId=tonight";
  assert.equal((await offline.readOfflineShow()).model.title, "Hall");
  location.search = "?eventId=other";
  entries.set(offline.showPath(), entries.get(path));
  assert.equal(await offline.readOfflineShow(), null);
  location.search = "?event=tonight";
  const saved = await entries.get(path).clone().json();
  entries.set(path, Response.json({ ...saved, savedAt: Date.now() - 86400001 }));
  assert.equal(await offline.readOfflineShow(), null);
  assert.equal(entries.has(path), false);
  for (const scope of ["another:band", "user:another"]) {
    offline.setOfflineScope(scope);
    assert.equal(await offline.saveShow("user:band", path, packet), false);
    entries.set(path, Response.json(saved));
    assert.equal(await offline.readOfflineShow(), null);
    assert.equal(entries.has(path), false);
  }
});

test("scope loss clears leftover Bandmate gig copies and keeps the display preference", () => {
  const { offline, globals } = browser();
  globals.localStorage.setItem("storyboard:bandmate-mode:v1:user:band", "bandmate");
  globals.localStorage.setItem("storyboard:bandmate-gig:v1:user:band", "{\"venue\":\"Hall\"}");
  offline.setOfflineScope("user:other");
  assert.equal(globals.localStorage.getItem("storyboard:bandmate-gig:v1:user:band"), null);
  assert.equal(globals.localStorage.getItem("storyboard:bandmate-mode:v1:user:band"), "bandmate");
});

test("logout, 401 cleanup and operator or band changes drop leftover gig copies", () => {
  const { offline, globals } = browser();
  const dispatched = [];
  globals.window.dispatchEvent = (event) => { dispatched.push(event.type); };
  globals.localStorage.setItem("storyboard:bandmate-mode:v1:user:band", "bandmate");
  globals.localStorage.setItem("storyboard:bandmate-gig:v1:user:band", "{\"venue\":\"Hall\"}");
  offline.clearOfflineShows();
  assert.equal(globals.localStorage.getItem("storyboard:bandmate-gig:v1:user:band"), null);
  assert.equal(globals.localStorage.getItem("storyboard:bandmate-mode:v1:user:band"), "bandmate");
  assert.ok(dispatched.includes("storyboard-bandmate-gig-clear"));
  globals.localStorage.setItem("storyboard:bandmate-gig:v1:user:band", "{\"venue\":\"Hall\"}");
  offline.setOfflineScope("another:band");
  assert.equal(globals.localStorage.getItem("storyboard:bandmate-gig:v1:user:band"), null);
  globals.localStorage.setItem("storyboard:bandmate-gig:v1:another:band", "{\"venue\":\"Hall\"}");
  offline.setOfflineScope("another:other");
  assert.equal(globals.localStorage.getItem("storyboard:bandmate-gig:v1:another:band"), null);
  assert.equal(globals.localStorage.getItem("storyboard:bandmate-mode:v1:user:band"), "bandmate");
  const api = readFileSync(new URL("../src/lib/api.ts", import.meta.url), "utf8");
  assert.match(api, /path === "\/auth\/logout"/);
  assert.match(api, /res\.status === 401/);
  const source = readFileSync(new URL("../src/lib/offline-show.ts", import.meta.url), "utf8");
  assert.match(source, /localStorage.removeItem\(scopeKey\)/);
  assert.match(source, /storyboard-bandmate-gig-clear/);
});

test("a missing reader, insecure origin or unsupported browser never reports offline readiness", async () => {
  const { offline, reader, globals, entries } = browser();
  const save = () => offline.saveShow("user:band", offline.showPath(), packet);
  reader.available = false;
  assert.equal(await save(), false);
  reader.available = true;
  globals.window.isSecureContext = false;
  assert.equal(await save(), false);
  globals.window.isSecureContext = true;
  delete globals.navigator.serviceWorker;
  assert.equal(await save(), false);
  assert.equal(entries.size, 0);
});
