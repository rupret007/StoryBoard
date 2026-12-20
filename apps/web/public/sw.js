// Only the offline reader and its immutable build assets are public cache
// entries. Never store signed-in HTML, RSC responses, cookies or API requests.
const prefix = "bandduder-reader-";
const version = prefix + "v1";
const reader = "/offline-show";
const isAsset = (url) => url.origin === self.location.origin &&
  url.pathname.startsWith("/_next/static/") && /\.(js|css|woff2)$/.test(url.pathname);

async function prepareReader() {
  const cache = await caches.open(version);
  const response = await fetch(reader, { cache: "reload", credentials: "omit", redirect: "error" });
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) throw Error("Reader unavailable");
  const html = await response.clone().text();
  // Include page chunks referenced in the App Router bootstrap as well as
  // script, stylesheet and font preloads. Publish the HTML last.
  const assets = new Set();
  for (const [path] of html.matchAll(/\/_next\/static\/[\w./%+-]+\.(?:js|css|woff2)\b/g)) {
    if (isAsset(new URL(path, self.location.origin))) assets.add(path);
  }
  if (!assets.size) throw Error("No reader assets");
  await cache.addAll([...assets]);
  await cache.put(reader, response);
}

self.addEventListener("install", (event) => {
  event.waitUntil(prepareReader().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function networkFirst(request, key) {
  try {
    const response = await fetch(request);
    if (response.status < 500) return response;
    return (await caches.match(key, { cacheName: version })) ?? response;
  } catch (error) {
    const saved = await caches.match(key, { cacheName: version });
    if (!saved) throw error;
    return saved;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate" &&
      (url.pathname === "/show-day" || /^\/setlists\/[^/]+\/stage$/.test(url.pathname))) {
    event.respondWith(networkFirst(request, reader));
  } else if (isAsset(url)) {
    event.respondWith(networkFirst(request, request));
  }
});
