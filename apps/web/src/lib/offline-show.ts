import type { ShowDayModel } from "@/app/(app)/show-day/show-day-client";
import { clearAllCachedStageSetlists, type CachedStageEnvelope } from "./stage-setlist-cache";

const dataCache = "bandduder-shows-v1";
const scopeKey = "bandduder:offline-scope";
const bandmateGigPrefix = "storyboard:bandmate-gig:";
const maxAge = 24 * 60 * 60 * 1000;

function clearBandmateGigCopies() {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(bandmateGigPrefix)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Sign-out still works when device storage is blocked.
  }
  try {
    window.dispatchEvent(new Event("storyboard-bandmate-gig-clear"));
  } catch {
    // In-memory copies disappear with the page when events cannot fire.
  }
}

type Snapshot = { kind: "packet"; model: ShowDayModel } | { kind: "stage"; setlist: CachedStageEnvelope };
type SavedShow = Snapshot & { scope: string; savedAt: number };

export function clearOfflineShows() {
  try {
    clearAllCachedStageSetlists();
    clearBandmateGigCopies();
    localStorage.removeItem(scopeKey);
    void caches.delete(dataCache).catch(() => {});
  } catch {
    // Sign-out still works when device storage is blocked.
  }
}

export function setOfflineScope(scope: string | null) {
  try {
    if (localStorage.getItem(scopeKey) === scope) return;
    clearOfflineShows();
    if (scope) localStorage.setItem(scopeKey, scope);
  } catch {
    // The live page remains usable without storage.
  }
}

export function showPath() {
  if (location.pathname !== "/show-day") return location.pathname;
  const query = new URLSearchParams(location.search);
  const id = query.get("eventId") || query.get("event");
  return id ? `/show-day?eventId=${encodeURIComponent(id)}` : "/show-day";
}

export function forgetShow(path: string) {
  if (typeof caches !== "undefined") {
    void caches.open(dataCache).then((cache) => cache.delete(path)).catch(() => {});
  }
}

async function ensureOfflineReader() {
  const registration = await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  const hasReader = async () => Boolean(await caches.match("/offline-show", { cacheName: "bandduder-reader-v3" }));

  // Registering the same URL can reuse an older worker without checking for a new script.
  if (!registration.installing && !registration.waiting && registration.active?.state === "activated") {
    if (await hasReader()) return true;
    await registration.update();
  }

  // serviceWorker.ready can still point to the previous worker while its replacement prepares its assets.
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) return false;
  while (worker.state !== "activated") {
    if (worker.state === "redundant") return false;
    await new Promise<void>((resolve) => worker.addEventListener("statechange", () => resolve(), { once: true }));
  }
  return hasReader();
}

export async function saveShow(scope: string, path: string, snapshot: Snapshot) {
  try {
    if (typeof window === "undefined" || !window.isSecureContext || !("serviceWorker" in navigator)) return false;
    if (!await ensureOfflineReader()) return false;
    const cache = await caches.open(dataCache);
    if (localStorage.getItem(scopeKey) !== scope) return false;
    // Limit storage even when a shared device visits many different shows.
    const keys = (await cache.keys()).filter((key) => key.url !== new URL(path, location.origin).href);
    for (const key of keys.slice(0, Math.max(0, keys.length - 15))) await cache.delete(key);
    const data: SavedShow = { ...snapshot, scope, savedAt: Date.now() };
    await cache.put(path, Response.json(data));
    return true;
  } catch {
    return false;
  }
}

export async function readOfflineShow(): Promise<SavedShow | null> {
  const path = showPath();
  const cache = await caches.open(dataCache);
  const response = await cache.match(path);
  if (!response) return null;
  const saved: SavedShow = await response.json();
  if (!saved.scope || saved.scope !== localStorage.getItem(scopeKey) ||
      !Number.isFinite(saved.savedAt) || Date.now() - saved.savedAt > maxAge) {
    await cache.delete(path);
    return null;
  }
  if (saved.kind === "stage") {
    const { artistId, setlistId, payload } = saved.setlist;
    if (path !== `/setlists/${encodeURIComponent(setlistId)}/stage` ||
        payload.id !== setlistId || !saved.scope.endsWith(`:${artistId}`)) return null;
  } else if (saved.kind !== "packet" ||
      (path !== "/show-day" && path !== `/show-day?eventId=${encodeURIComponent(saved.model.eventId)}`)) return null;
  return saved;
}
