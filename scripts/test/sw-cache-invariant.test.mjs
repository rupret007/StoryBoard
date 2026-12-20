import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync("apps/web/public/sw.js", "utf8");
const origin = "https://band.invalid";
const reader = "/offline-show";
const asset = "/_next/static/reader.js";

async function verify(script, online = false) {
  const listeners = {};
  const writes = [];
  const lookups = [];
  const requests = [];
  const cache = {
    addAll: async keys => writes.push(...keys),
    add: async key => writes.push(key),
    put: async (key, response) => {
      assert.equal(response, shell, "only the public reader response can be stored");
      writes.push(key);
    }
  };
  const shell = new Response('<script src="' + asset + '"></script>', { headers: { "content-type": "text/html" } });
  vm.runInNewContext(script, {
    URL, Request, Response,
    self: { location: { origin }, addEventListener: (name, fn) => { listeners[name] = fn; }, skipWaiting() {} },
    caches: {
      open: async () => cache,
      match: async key => { lookups.push(key); return shell; }
    },
    fetch: async (url, options) => {
      requests.push([url, options]);
      if (url === reader) return shell;
      if (online) return new Response("private", { headers: { "set-cookie": "session=private" } });
      throw Error("offline");
    }
  });
  let pending;
  listeners.install({ waitUntil: task => { pending = task; } });
  await pending;
  assert.deepEqual(writes, [asset, reader], "unexpected cache writes");
  assert.equal(requests.length, 1);
  const [[url, options]] = requests;
  assert.equal(url, reader);
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.equal(options.method ?? "GET", "GET");
  for (const [path, mode = "navigate", method = "GET", expected] of [
    ["/show-day", "navigate", "GET", reader], ["/setlists/123/stage", "navigate", "GET", reader],
    [asset, "cors", "GET", asset], ["/api/private"], ["/dashboard"], ["/setlists/1/stage/edit"],
    ["/show-day?_rsc=1", "cors"], ["/setlists/1/stage", "cors"], ["/show-day", "navigate", "POST"],
    [asset, "cors", "PUT"], ["https://external.invalid/show-day"], ["https://external.invalid" + asset],
    ["/_next/static/private.html"], ["/_next/data/page.json"], ["/api/x.js", "cors"]
  ]) {
    const request = { url: new URL(path, origin).href, mode, method, headers: new Headers({ cookie: "session=private" }) };
    requests.length = lookups.length = 0;
    pending = undefined;
    await listeners.fetch({ request, respondWith: task => { pending = task; }, waitUntil: task => { pending = task; } });
    await pending;
    assert.equal(requests.length, expected ? 1 : 0, path);
    assert.deepEqual(lookups, expected && !online ? [expected === asset ? request : reader] : [], path);
    assert.deepEqual(writes, [asset, reader], "no runtime cache writes");
  }
}

test("offline fallbacks never persist signed-in HTML, RSC, cookies or API data", async () => {
  await verify(source);
  await verify(source, true);
});
test("reject a worker that precaches an API response", async () => {
  await assert.rejects(verify(source.replace("await cache.addAll", 'await cache.add("/api/private"); await cache.addAll')),
    /unexpected cache writes/);
});
