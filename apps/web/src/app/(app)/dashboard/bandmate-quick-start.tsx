"use client";

import { formatRecordedShowTime, showDayHref, stageModeHref } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { OPEN_COMMAND_PALETTE_EVENT } from "@/components/mobile/command-palette-items";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

export const BANDMATE_QUICK_START_STORAGE_KEY = "storyboard:bandmate-quick-start:dismissed";
const changeEvent = "storyboard-bandmate-quick-start";
const MODE_EVENT = "storyboard-bandmate-mode";
const GIG_CLEAR_EVENT = "storyboard-bandmate-gig-clear";
const MODE_PREFIX = "storyboard:bandmate-mode:v1:";
const GIG_PREFIX = "storyboard:bandmate-gig:";
const SCOPE_KEY = "bandduder:offline-scope";
export const BANDMATE_STALE_AFTER_MS = 15 * 60 * 1000;
const clockListeners = new Set<() => void>();

const paths = [
  {
    href: "/booking-inbox",
    title: "Review a venue outreach draft",
    detail: "Booking Inbox"
  },
  {
    href: "/calendar#subscribe-calendar",
    title: "Check upcoming gigs and subscribe",
    detail: "iPhone .ics calendar"
  },
  {
    href: "/operations?tab=music",
    title: "Open a setlist in Stage Mode",
    detail: "Inline lyrics and wake lock"
  }
] as const;

export type BandmateMode = "full" | "bandmate";

export type BandmateShowFields = {
  artistId: string;
  eventId: string;
  title: string;
  startsAt: string | null;
  timezone: string | null;
  venueName: string | null;
  loadInAt: string | null;
  setlistId: string | null;
  setlistName: string | null;
  setlistAssigned?: boolean;
};

export type BandmateShowSnapshot = {
  artistId: string;
  state: "ready" | "empty" | "unavailable";
  generatedAt: string | null;
  show: BandmateShowFields | null;
};

export type BandmateGigModel = {
  state: "ready" | "empty" | "unavailable";
  title: string;
  venue: string;
  date: string;
  loadIn: string;
  setlist: string;
  showHref: string | null;
  setlistHref: string | null;
  generatedAt: string | null;
  fields: { id: "load-in" | "setlist" | "venue" | "date"; label: string; value: string }[];
};

const memoryModes = new Map<string, BandmateMode>();
const unsavedModes = new Set<string>();
const memoryGigs = new Map<string, BandmateShowSnapshot>();
let observedScope: string | null | undefined;

function subscribeQuickStart(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(changeEvent, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(changeEvent, onStoreChange);
  };
}

function subscribeMode(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(MODE_EVENT, onStoreChange);
  window.addEventListener("online", onStoreChange);
  window.addEventListener("offline", onStoreChange);
  window.addEventListener(GIG_CLEAR_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(MODE_EVENT, onStoreChange);
    window.removeEventListener("online", onStoreChange);
    window.removeEventListener("offline", onStoreChange);
    window.removeEventListener(GIG_CLEAR_EVENT, onStoreChange);
  };
}

function subscribeClock(onStoreChange: () => void) {
  clockListeners.add(onStoreChange);
  const onVisible = () => {
    if (typeof document === "undefined" || document.visibilityState !== "hidden") onStoreChange();
  };
  window.addEventListener("focus", onStoreChange);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    clockListeners.delete(onStoreChange);
    window.removeEventListener("focus", onStoreChange);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

function emitClock() {
  for (const listener of Array.from(clockListeners)) listener();
}

function hideBandmateGigScope(event?: { key?: string | null; newValue?: string | null; storageArea?: Storage | null }) {
  if (event?.storageArea) {
    try {
      if (typeof window !== "undefined" && event.storageArea !== window.localStorage) return;
    } catch {
      return;
    }
  }
  const key = event?.key ?? null;
  if (event && key !== null && key !== SCOPE_KEY && !key.startsWith(GIG_PREFIX)) return;
  memoryGigs.clear();
  // Removing a retired gig key evicts memory but does not revoke the live session.
  if (key === null || key === SCOPE_KEY) observedScope = event?.newValue ?? null;
}

if (typeof window !== "undefined") {
  window.addEventListener(GIG_CLEAR_EVENT, () => memoryGigs.clear());
  window.addEventListener("storage", hideBandmateGigScope);
}

function readDismissed() {
  try {
    return window.localStorage.getItem(BANDMATE_QUICK_START_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function cleanId(value: unknown) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  return trimmed;
}

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function bandmateModeStorageKey(operatorId: string, artistId: string) {
  const operator = cleanId(operatorId);
  const artist = cleanId(artistId);
  if (!operator || !artist) return null;
  return `${MODE_PREFIX}${operator}:${artist}`;
}

export function bandmateGigCacheKey(operatorId: string, artistId: string) {
  const operator = cleanId(operatorId);
  const artist = cleanId(artistId);
  if (!operator || !artist) return null;
  return `storyboard:bandmate-gig:v1:${operator}:${artist}`;
}

export function readBandmateMode(operatorId: string, artistId: string): BandmateMode {
  const key = bandmateModeStorageKey(operatorId, artistId);
  if (!key) return "full";
  if (unsavedModes.has(key) && memoryModes.has(key)) return memoryModes.get(key) ?? "full";
  try {
    const store = storage();
    if (!store) return memoryModes.get(key) ?? "full";
    return store.getItem(key) === "bandmate" ? "bandmate" : "full";
  } catch {
    return memoryModes.get(key) ?? "full";
  }
}

export function writeBandmateMode(operatorId: string, artistId: string, mode: BandmateMode) {
  const key = bandmateModeStorageKey(operatorId, artistId);
  if (!key) return false;
  const next = mode === "bandmate" ? "bandmate" : "full";
  memoryModes.set(key, next);
  let saved = false;
  try {
    const store = storage();
    if (!store) {
      unsavedModes.add(key);
    } else {
      store.setItem(key, next);
      unsavedModes.delete(key);
      saved = true;
    }
  } catch {
    unsavedModes.add(key);
  }
  try {
    window.dispatchEvent(new Event(MODE_EVENT));
  } catch {
    // The in-memory preference still applies for this visit.
  }
  return saved;
}

export function bandmateAuthority(access: { role?: string; canManage: boolean; isOwner: boolean }) {
  return { role: access.role ?? null, canManage: access.canManage === true, isOwner: access.isOwner === true };
}

export function describeBandmateLoadIn(loadInAt?: string | null, timezone?: string | null) {
  if (!loadInAt) return "Load-in unconfirmed";
  const instant = new Date(loadInAt);
  if (!Number.isFinite(instant.getTime())) return "Recorded load-in is invalid";
  return formatRecordedShowTime(loadInAt, timezone);
}

export function describeBandmateDate(startsAt?: string | null, timezone?: string | null) {
  return formatRecordedShowTime(startsAt, timezone);
}

export function authorizedBandmateShowHref(selectedArtistId: string, recordArtistId: string, eventId: string) {
  const selected = cleanId(selectedArtistId);
  const record = cleanId(recordArtistId);
  const id = cleanId(eventId);
  if (!selected || !record || !id || selected !== record) return null;
  return showDayHref(id);
}

export function authorizedBandmateSetlistHref(selectedArtistId: string, recordArtistId: string, setlistId: string) {
  const selected = cleanId(selectedArtistId);
  const record = cleanId(recordArtistId);
  const id = cleanId(setlistId);
  if (!selected || !record || !id || selected !== record) return null;
  return `${stageModeHref(id)}?from=home`;
}

function publicShow(show: BandmateShowFields | null | undefined, artistId: string): BandmateShowFields | null {
  if (!show || show.artistId !== artistId) return null;
  const eventId = cleanId(show.eventId);
  if (!eventId) return null;
  return {
    artistId,
    eventId,
    title: typeof show.title === "string" ? show.title : "",
    startsAt: typeof show.startsAt === "string" ? show.startsAt : null,
    timezone: typeof show.timezone === "string" && show.timezone.trim() ? show.timezone : null,
    venueName: typeof show.venueName === "string" && show.venueName.trim() ? show.venueName : null,
    loadInAt: typeof show.loadInAt === "string" ? show.loadInAt : null,
    setlistId: cleanId(show.setlistId),
    setlistName: typeof show.setlistName === "string" && show.setlistName.trim() ? show.setlistName : null,
    setlistAssigned: show.setlistAssigned === true || Boolean(cleanId(show.setlistId))
  };
}

export function projectBandmateGig(snapshot: BandmateShowSnapshot | null | undefined, artistId: string): BandmateGigModel {
  const selected = cleanId(artistId);
  if (!selected || !snapshot || snapshot.artistId !== selected) {
    return emptyModel("unavailable");
  }
  if (snapshot.state === "empty") return emptyModel("empty", snapshot.generatedAt);
  if (snapshot.state !== "ready") return emptyModel("unavailable", snapshot.generatedAt);
  const show = publicShow(snapshot.show, selected);
  if (!show) return emptyModel("unavailable", snapshot.generatedAt);
  const loadIn = describeBandmateLoadIn(show.loadInAt, show.timezone);
  const setlist = show.setlistId
    ? (show.setlistName ?? "Assigned setlist")
    : show.setlistAssigned ? "Setlist unavailable" : "Setlist not assigned";
  const venue = show.venueName ?? "Venue not recorded";
  const date = describeBandmateDate(show.startsAt, show.timezone);
  return {
    state: "ready",
    title: show.title || "Next show",
    venue,
    date,
    loadIn,
    setlist,
    showHref: authorizedBandmateShowHref(selected, show.artistId, show.eventId),
    setlistHref: show.setlistId ? authorizedBandmateSetlistHref(selected, show.artistId, show.setlistId) : null,
    generatedAt: snapshot.generatedAt,
    fields: [
      { id: "load-in", label: "Load-in", value: loadIn },
      { id: "setlist", label: "Setlist", value: setlist },
      { id: "venue", label: "Venue", value: venue },
      { id: "date", label: "Date", value: date }
    ]
  };
}

function emptyModel(state: "empty" | "unavailable", generatedAt: string | null = null): BandmateGigModel {
  return {
    state,
    title: state === "empty" ? "No confirmed show coming up" : "Show details unavailable",
    venue: "Venue not recorded",
    date: "Date not recorded",
    loadIn: "Load-in unconfirmed",
    setlist: "Setlist not assigned",
    showHref: null,
    setlistHref: null,
    generatedAt,
    fields: []
  };
}

function memoryGig(artistId: string, snapshot: BandmateShowSnapshot): BandmateShowSnapshot {
  return {
    artistId,
    state: snapshot.state,
    generatedAt: snapshot.generatedAt,
    show: snapshot.show ? publicShow(snapshot.show, artistId) : null
  };
}

export function writeBandmateGigCache(operatorId: string, artistId: string, snapshot: BandmateShowSnapshot) {
  const key = bandmateGigCacheKey(operatorId, artistId);
  const operator = cleanId(operatorId);
  const artist = cleanId(artistId);
  if (!key || !operator || !artist || snapshot.artistId !== artist) return false;
  memoryGigs.set(key, memoryGig(artist, snapshot));
  try {
    storage()?.removeItem(key);
  } catch {
    // A leftover persistent copy is ignored even when it cannot be deleted.
  }
  return true;
}

export function readBandmateGigCache(operatorId: string, artistId: string): BandmateShowSnapshot | null {
  const key = bandmateGigCacheKey(operatorId, artistId);
  const artist = cleanId(artistId);
  if (!key || !artist) return null;
  const cached = memoryGigs.get(key);
  if (!cached || cached.artistId !== artist) return null;
  return memoryGig(artist, cached);
}

export function clearBandmateGigMemory(operatorId?: string, artistId?: string) {
  if (!operatorId || !artistId) {
    memoryGigs.clear();
    return;
  }
  const key = bandmateGigCacheKey(operatorId, artistId);
  if (key) memoryGigs.delete(key);
}

export function clearPersistedBandmateGigCopies() {
  const store = storage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key) keys.push(key);
    }
    for (const key of keys) {
      if (key.startsWith(GIG_PREFIX)) store.removeItem(key);
    }
  } catch {
    // Persistent leftovers stay unread; the live selected-band snapshot still wins.
  }
}

export function clearForeignBandmateGigCaches(operatorId: string, artistId: string) {
  const operator = cleanId(operatorId);
  const artist = cleanId(artistId);
  if (!operator || !artist) return;
  const keep = bandmateGigCacheKey(operator, artist);
  for (const key of Array.from(memoryGigs.keys())) {
    if (key !== keep) memoryGigs.delete(key);
  }
  clearPersistedBandmateGigCopies();
}

export function bandmateSnapshotIsStale(generatedAt: string | null, now = Date.now()) {
  if (!generatedAt) return true;
  const time = Date.parse(generatedAt);
  return !Number.isFinite(time) || now - time > BANDMATE_STALE_AFTER_MS;
}

export function msUntilBandmateStale(generatedAt: string | null, now = Date.now()) {
  if (!generatedAt) return 0;
  const time = Date.parse(generatedAt);
  if (!Number.isFinite(time)) return 0;
  return Math.max(0, BANDMATE_STALE_AFTER_MS - (now - time));
}

function onlineNow() {
  try {
    return window.navigator.onLine !== false;
  } catch {
    return true;
  }
}

export function bandSwitchLabel(bands: readonly string[]): string {
  const names = bands.map((name) => name.trim()).filter((name) => name.length > 0);
  if (names.length === 2) return `Switch between ${names[0]} and ${names[1]}`;
  return "Switch bands";
}

export function BandmateQuickStart({ bands = [] }: { bands?: readonly string[] }) {
  const dismissed = useSyncExternalStore(subscribeQuickStart, readDismissed, () => false);
  const [storageError, setStorageError] = useState(false);
  const switchLabel = bandSwitchLabel(bands);
  if (dismissed) return null;

  function dismiss() {
    try {
      window.localStorage.setItem(BANDMATE_QUICK_START_STORAGE_KEY, "true");
      window.dispatchEvent(new Event(changeEvent));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }

  function openBands() {
    window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT));
  }

  return (
    <div data-testid="bandmate-quick-start" className="min-w-0">
      <SurfaceCard className="border-[var(--accent)]/50 bg-[var(--accent-muted)]">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="sb-kicker">10-second start</p>
            <h2 id="bandmate-quick-start-title" className="text-lg font-semibold">Quick Start for Bandmates</h2>
          </div>
          <button type="button" className="sb-btn-ghost min-h-11 shrink-0" aria-label="Dismiss quick start" onClick={dismiss}>Dismiss</button>
        </div>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Four things to try. Drafts stay drafts until someone approves them.
        </p>
        <ol className="mt-3 grid min-w-0 gap-2 sm:grid-cols-2">
          {paths.map((path) => (
            <li key={path.href} className="min-w-0">
              <Link href={path.href} className="sb-btn-secondary h-auto min-h-11 w-full whitespace-normal text-left">
                <span className="min-w-0">
                  <span className="block">{path.title}</span>
                  <span className="block text-xs font-normal text-[var(--text-muted)]">{path.detail}</span>
                </span>
              </Link>
            </li>
          ))}
          <li className="min-w-0">
            <button type="button" className="sb-btn-secondary h-auto min-h-11 w-full whitespace-normal text-left" onClick={openBands}>
              <span className="min-w-0">
                <span className="block [overflow-wrap:anywhere]">{switchLabel}</span>
                <span className="block text-xs font-normal text-[var(--text-muted)]">Open the band list</span>
              </span>
            </button>
          </li>
        </ol>
        {storageError ? <p role="status" className="mt-2 text-sm">This browser could not save your dismissal.</p> : null}
      </SurfaceCard>
    </div>
  );
}

export function BandmateModeToggle({ operatorId, artistId }: { operatorId: string; artistId: string }) {
  const mode = useSyncExternalStore(
    subscribeMode,
    () => readBandmateMode(operatorId, artistId),
    () => "full" as const
  );
  const [storageError, setStorageError] = useState(false);
  const next = mode === "bandmate" ? "full" : "bandmate";
  return (
    <div className="shrink-0">
      <button
        type="button"
        id="bandmate-mode-toggle"
        data-testid="bandmate-mode-toggle"
        className="sb-btn-secondary min-h-11 min-w-11"
        onClick={() => setStorageError(!writeBandmateMode(operatorId, artistId, next))}
      >
        {mode === "bandmate" ? "Full view" : "Bandmate mode"}
      </button>
      {storageError ? <p role="status" className="mt-1 text-sm">This browser could not save Bandmate mode.</p> : null}
    </div>
  );
}

export function BandmateGigView({
  model,
  stale,
  offline
}: {
  model: BandmateGigModel;
  stale: boolean;
  offline: boolean;
}) {
  return (
    <section
      data-testid="bandmate-gig-view"
      data-generated-at={model.generatedAt ?? ""}
      aria-labelledby="bandmate-gig-heading"
      className="min-w-0 max-w-full wrap-anywhere"
    >
      <SurfaceCard padding="none" className="p-[14px]">
        <p className="sb-kicker">Next show</p>
        <h2 id="bandmate-gig-heading" className="text-lg font-semibold [overflow-wrap:anywhere]">{model.title}</h2>
        {model.state === "ready" && (offline || stale) ? (
          <p role="status" className="mt-2 text-sm text-[var(--warning)]">
            {offline
              ? "You are offline. Showing saved show details. This copy may be stale."
              : "These show details may be stale. Refresh when you are back online."}
          </p>
        ) : null}
        {model.state === "unavailable" ? (
          <p role="alert" className="mt-3 text-sm text-[var(--text-secondary)]">
            Show details could not be loaded. Refresh Home to check this band again.
          </p>
        ) : null}
        {model.state === "empty" ? (
          <p className="mt-3 text-sm text-[var(--text-secondary)]">Shows lists any dates still being worked out.</p>
        ) : null}
        {model.state === "ready" ? (
          <dl className="mt-2 grid min-w-0 gap-3">
            {model.fields.map((field) => (
              <div key={field.id} className="min-w-0">
                <dt className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">{field.label}</dt>
                <dd
                  data-testid={`bandmate-${field.id}`}
                  className="mt-1 text-base leading-tight font-semibold text-[var(--text-primary)] [overflow-wrap:anywhere]"
                >
                  {field.value}
                  <div>
            {field.id === "load-in" && model.setlistHref ? (
              <Link href={model.setlistHref} className="sb-btn-primary mt-2 min-h-11">
                Open setlist
              </Link>
            ) : null}
                  </div>
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {model.state === "ready" ? (
          <div className="mt-4 flex min-w-0 flex-wrap gap-2">
            {model.showHref ? (
              <Link href={model.showHref} className="sb-btn-secondary min-h-11">
                Open show
              </Link>
            ) : null}
          </div>
        ) : null}
        <p className="mt-3 text-sm text-[var(--text-secondary)]">
          Viewing this show does not approve or send anything.
        </p>
      </SurfaceCard>
    </section>
  );
}

export function BandmateHome({
  operatorId,
  artistId,
  artistName = "",
  snapshot,
  permissionDenied = false,
  children
}: {
  operatorId: string;
  artistId: string;
  artistName?: string;
  snapshot: BandmateShowSnapshot | null;
  permissionDenied?: boolean;
  children: ReactNode;
}) {
  const mode = useSyncExternalStore(
    subscribeMode,
    () => readBandmateMode(operatorId, artistId),
    () => "full" as const
  );
  const online = useSyncExternalStore(subscribeMode, onlineNow, () => true);
  const hydrated = useSyncExternalStore(subscribeMode, () => true, () => false);
  useEffect(() => {
    if (!hydrated || window.location?.hash !== "#bandmate-mode-toggle") return;
    // App Router scrolls to the fragment but does not consistently move focus.
    const frame = window.requestAnimationFrame(() => {
      const current = document.activeElement;
      if (!current || current === document.body || current.tagName === "MAIN") {
        document.getElementById("bandmate-mode-toggle")?.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [hydrated]);

  const scopeLost = useSyncExternalStore(subscribeMode, () => observedScope !== undefined && observedScope !== operatorId + ":" + artistId, () => false);

  useEffect(() => {
    clearForeignBandmateGigCaches(operatorId, artistId);
    if (permissionDenied || scopeLost) {
      clearBandmateGigMemory(operatorId, artistId);
      clearPersistedBandmateGigCopies();
      return;
    }
    if (snapshot && snapshot.artistId === artistId && snapshot.state !== "unavailable") {
      writeBandmateGigCache(operatorId, artistId, snapshot);
    }
  }, [operatorId, artistId, snapshot, permissionDenied, scopeLost]);

  const hideGig = permissionDenied || scopeLost;
  const live = !hideGig && snapshot && snapshot.artistId === artistId ? snapshot : null;
  const cached = !hideGig && (!live || live.state === "unavailable")
    ? readBandmateGigCache(operatorId, artistId) : null;
  const source = live && live.state !== "unavailable" ? live : cached;
  const generatedAt = source?.generatedAt ?? snapshot?.generatedAt ?? null;
  // React compares snapshots with Object.is. A raw wall clock changes during render.
  const aged = useSyncExternalStore(subscribeClock, () => bandmateSnapshotIsStale(generatedAt), () => false);

  useEffect(() => {
    const wait = msUntilBandmateStale(generatedAt);
    const timer = window.setTimeout(() => emitClock(), wait + 25);
    return () => window.clearTimeout(timer);
  }, [generatedAt]);

  const unavailable = projectBandmateGig({ artistId, state: "unavailable", generatedAt: null, show: null }, artistId);
  const usingCache = Boolean(cached && source === cached);
  const model = hideGig
    ? unavailable
    : projectBandmateGig(source ?? { artistId, state: "unavailable", generatedAt: null, show: null }, artistId);
  const stale = !hideGig && model.state === "ready" && (usingCache || aged || !online);
  const body = scopeLost || mode === "bandmate"
    ? <BandmateGigView model={hideGig ? unavailable : model} stale={stale} offline={!hideGig && !online} />
    : children;

  return (
    <div data-home-snapshot={snapshot?.generatedAt ?? ""} data-home-ready={hydrated} data-bandmate-view={mode === "bandmate"} className="min-w-0 space-y-3 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-xl font-semibold">Home</h1>
        <p title={artistName} className="min-w-0 flex-1 truncate text-sm text-[var(--text-secondary)]">{artistName}</p>
        <BandmateModeToggle operatorId={operatorId} artistId={artistId} />
      </div>
      {body}
    </div>
  );
}
