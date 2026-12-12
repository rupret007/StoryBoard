/**
 * Band-scoped Stage Mode setlist for a venue with no signal.
 * The key and envelope both include artistId and setlistId. A read for one
 * band never returns another band's setlist. Storage holds the stage fields
 * only — no session, token, or extra account properties.
 */

export const STAGE_SETLIST_CACHE_VERSION = 1;
export const STAGE_SETLIST_CACHE_LIMIT = 200_000;

export type CachedStageSong = {
  id: string;
  title: string;
  musicalKey: string | null;
  bpm: number | null;
  durationSeconds: number | null;
  leadVocalist: string | null;
  notes: string | null;
  lyrics: string | null;
  lyricsUrl: string | null;
};

export type CachedStageItem = {
  id: string;
  itemType: string;
  label: string | null;
  transitionNotes: string | null;
  song: CachedStageSong | null;
};

export type CachedStageSetlist = {
  id: string;
  name: string;
  items: CachedStageItem[];
};

export type CachedStageEnvelope = {
  version: 1;
  artistId: string;
  setlistId: string;
  savedAt: string;
  payload: CachedStageSetlist;
};

const STAGE_SETLIST_CACHE_PREFIX = "storyboard:stage-setlist:v1:";

export function stageSetlistCacheKey(artistId: string, setlistId: string) {
  return `${STAGE_SETLIST_CACHE_PREFIX}${artistId}:${setlistId}`;
}

/** 401/403/404 must not use the cache. Network, abort, and 5xx may. */
export function stageLoadFailure(error: unknown): "deny" | "offline" | "error" {
  const status = httpStatus(error);
  if (status === 401 || status === 403 || status === 404) return "deny";
  if (status !== null && status >= 500 && status <= 599) return "offline";
  const name = errorName(error);
  if (name === "AbortError" || name === "TypeError") return "offline";
  return "error";
}

export function writeCachedStageSetlist(artistId: string, setlistId: string, payload: unknown, now = new Date()) {
  const artist = scopeId(artistId);
  const setlist = scopeId(setlistId);
  const minimal = artist && setlist ? minimalSetlist(payload, setlist) : null;
  if (!artist || !setlist || !minimal) return false;
  let savedAt: string;
  try {
    savedAt = now.toISOString();
  } catch {
    return false;
  }
  if (!Number.isFinite(Date.parse(savedAt))) return false;
  const envelope: CachedStageEnvelope = {
    version: STAGE_SETLIST_CACHE_VERSION,
    artistId: artist,
    setlistId: setlist,
    savedAt,
    payload: minimal
  };
  let serialized: string;
  try {
    serialized = JSON.stringify(envelope);
  } catch {
    return false;
  }
  if (serialized.length > STAGE_SETLIST_CACHE_LIMIT) return false;
  try {
    stageStorage()?.setItem(stageSetlistCacheKey(artist, setlist), serialized);
    return true;
  } catch {
    return false;
  }
}

export function readCachedStageSetlist(artistId: string, setlistId: string): CachedStageEnvelope | null {
  const artist = scopeId(artistId);
  const setlist = scopeId(setlistId);
  if (!artist || !setlist) return null;
  let raw: string | null;
  try {
    raw = stageStorage()?.getItem(stageSetlistCacheKey(artist, setlist)) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  if (raw.length > STAGE_SETLIST_CACHE_LIMIT) {
    try {
      stageStorage()?.removeItem(stageSetlistCacheKey(artist, setlist));
    } catch {
      // The oversized value is still unreadable.
    }
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return envelopeFrom(parsed, artist, setlist);
}

export function clearCachedStageSetlist(artistId: string, setlistId: string) {
  const artist = scopeId(artistId);
  const setlist = scopeId(setlistId);
  if (!artist || !setlist) return;
  try {
    stageStorage()?.removeItem(stageSetlistCacheKey(artist, setlist));
  } catch {
    // Private mode and blocked storage leave the screen on the error state.
  }
}

/** Drop every cached stage setlist. Other localStorage keys stay. Safe when storage throws or is missing. */
export function clearAllCachedStageSetlists() {
  try {
    const storage = stageStorage();
    if (!storage || typeof storage.key !== "function") return;
    const keys: string[] = [];
    const total = storage.length;
    if (typeof total !== "number" || !Number.isFinite(total) || total < 0) return;
    for (let index = 0; index < total; index += 1) {
      const key = storage.key(index);
      if (typeof key === "string" && key.startsWith(STAGE_SETLIST_CACHE_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      try {
        storage.removeItem(key);
      } catch {
        // One blocked key does not keep the rest of the cache.
      }
    }
  } catch {
    // Private mode, SSR, and blocked storage still finish sign-out.
  }
}

function stageStorage(): Storage | null {
  try {
    const storage = globalThis.localStorage;
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function" || typeof storage.removeItem !== "function") return null;
    return storage;
  } catch {
    return null;
  }
}

function hasAsciiControl(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function scopeId(value: unknown) {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) return null;
  if (hasAsciiControl(value)) return null;
  return value;
}

function httpStatus(error: unknown) {
  if (!error || typeof error !== "object" || !("status" in error)) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && Number.isInteger(status) ? status : null;
}

function errorName(error: unknown) {
  if (!error || typeof error !== "object" || !("name" in error)) return "";
  const name = (error as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textOrNull(value: unknown) {
  if (value == null) return null;
  return typeof value === "string" ? value : undefined;
}

function numberOrNull(value: unknown) {
  if (value == null) return null;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function minimalSong(value: unknown): CachedStageSong | null | undefined {
  if (value == null) return null;
  if (!isRecord(value)) return undefined;
  const id = scopeId(value.id);
  if (!id || typeof value.title !== "string") return undefined;
  const musicalKey = textOrNull(value.musicalKey);
  const bpm = numberOrNull(value.bpm);
  const durationSeconds = numberOrNull(value.durationSeconds);
  const leadVocalist = textOrNull(value.leadVocalist);
  const notes = textOrNull(value.notes);
  const lyrics = textOrNull(value.lyrics);
  const lyricsUrl = textOrNull(value.lyricsUrl);
  if (musicalKey === undefined || bpm === undefined || durationSeconds === undefined || leadVocalist === undefined || notes === undefined || lyrics === undefined || lyricsUrl === undefined) return undefined;
  return { id, title: value.title, musicalKey, bpm, durationSeconds, leadVocalist, notes, lyrics, lyricsUrl };
}

function minimalItem(value: unknown): CachedStageItem | null {
  if (!isRecord(value)) return null;
  const id = scopeId(value.id);
  if (!id || typeof value.itemType !== "string" || value.itemType.length === 0) return null;
  const label = textOrNull(value.label);
  const transitionNotes = textOrNull(value.transitionNotes);
  const song = minimalSong(value.song);
  if (label === undefined || transitionNotes === undefined || song === undefined) return null;
  return { id, itemType: value.itemType, label, transitionNotes, song };
}

function minimalSetlist(value: unknown, setlistId: string): CachedStageSetlist | null {
  if (!isRecord(value) || value.id !== setlistId || typeof value.name !== "string" || !Array.isArray(value.items)) return null;
  const items: CachedStageItem[] = [];
  for (const item of value.items) {
    const minimal = minimalItem(item);
    if (!minimal) return null;
    items.push(minimal);
  }
  return { id: setlistId, name: value.name, items };
}

function envelopeFrom(value: unknown, artistId: string, setlistId: string): CachedStageEnvelope | null {
  if (!isRecord(value) || value.version !== STAGE_SETLIST_CACHE_VERSION) return null;
  if (value.artistId !== artistId || value.setlistId !== setlistId) return null;
  if (typeof value.savedAt !== "string" || !Number.isFinite(Date.parse(value.savedAt))) return null;
  const payload = minimalSetlist(value.payload, setlistId);
  if (!payload) return null;
  return { version: 1, artistId, setlistId, savedAt: value.savedAt, payload };
}
