"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { OfflineStatus } from "@/components/offline-status";
import { forgetShow, saveShow } from "@/lib/offline-show";
import { scopedApiFetch } from "@/lib/api";
import { formatBandLocalDateTime } from "@/lib/band-local-time";
import { captureBandEvent } from "@/lib/observability/band-events";
import { clearCachedStageSetlist, readCachedStageSetlist, stageLoadFailure, writeCachedStageSetlist, type CachedStageEnvelope, type CachedStageSetlist } from "@/lib/stage-setlist-cache";
import type { Song } from "@/lib/types";
import {
  clampStagePosition, positionFromHash, preservedStageHash, STAGE_TEXT_SCALE_KEY, STAGE_TEXT_SIZES,
  stageTransportStep, stepStageTextScale, textScaleFromStorage
} from "./stage-controls";
import { openableLyricDocUrl, readShowPacket, stagePacketStorageKey, stageRuntimeLabel, stageRuntimeRemaining, stageRuntimeSummary, stageSongs, stageTapStyle, type StagePacketLayout } from "./show-packet";
import { StagePacket } from "./stage-packet";
import { StageSetlist } from "./stage-setlist";
import { useWakeLock } from "./use-wake-lock";
import { WakeLockPill } from "./wake-lock-pill";

type StageItem = {
  id: string;
  itemType: string;
  label: string | null;
  transitionNotes: string | null;
  song: Required<Pick<Song, "id" | "title" | "musicalKey" | "bpm" | "durationSeconds" | "leadVocalist" | "notes" | "lyrics" | "lyricsUrl">> | null;
};
type StageSetlistRecord = CachedStageSetlist;
type StageDrawer = "songs" | "packet" | null;

const textButton = "inline-flex min-h-11 min-w-11 max-w-full items-center justify-center rounded-lg border border-zinc-500 px-2 font-semibold disabled:opacity-50";
const positionButton = "min-h-14 rounded-lg bg-zinc-100 text-xl font-bold text-black disabled:bg-zinc-800 disabled:text-zinc-400";
const overlayStyle = {
  position: "fixed" as const,
  inset: 0,
  zIndex: 40,
  overflowY: "auto" as const,
  overflowX: "hidden" as const,
  background: "#090d16",
  color: "#f8fafc",
  padding: 16,
  boxSizing: "border-box" as const
};

function readStoredPacket(setlistId: string) {
  try {
    return readShowPacket(localStorage.getItem(stagePacketStorageKey(setlistId)));
  } catch {
    return readShowPacket(null);
  }
}

function StagePortal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

function StageOfflineNotice({ savedAt, onRetry }: { savedAt: string; onRetry: () => void }) {
  const when = formatBandLocalDateTime(savedAt);
  const label = when === "Date unavailable" ? "Offline copy" : `Offline copy · saved ${when}`;
  return (
    <div className="mt-2 flex min-w-0 max-w-full flex-wrap items-center gap-2" data-testid="stage-offline-copy" role="status">
      <p className="min-w-0 [overflow-wrap:anywhere] text-sm font-semibold">{label}</p>
      <button type="button" className={textButton} style={stageTapStyle} onClick={onRetry}>Retry</button>
    </div>
  );
}

function StagePerformance({
  setlist,
  layout,
  onLayout,
  drawer,
  onDrawer,
  wake,
  savedForOffline,
  offlineSavedAt,
  onRetry,
  reportProblem,
  exitHref
}: {
  setlist: StageSetlistRecord;
  layout: StagePacketLayout;
  onLayout: (layout: StagePacketLayout) => void;
  drawer: StageDrawer;
  onDrawer: (drawer: StageDrawer) => void;
  wake: ReturnType<typeof useWakeLock>;
  savedForOffline: boolean;
  offlineSavedAt: string | null;
  onRetry: () => void;
  reportProblem: ReactNode;
  exitHref: string;
}) {
  const count = setlist.items.length;
  const itemKey = setlist.items.map((entry) => entry.id).join("\n");
  const [position, setPosition] = useState(() => positionFromHash(window.location.hash, count));
  const [scale, setScale] = useState(() => {
    try {
      return textScaleFromStorage(localStorage.getItem(STAGE_TEXT_SCALE_KEY));
    } catch {
      return textScaleFromStorage(null);
    }
  });
  const [trackedItems, setTrackedItems] = useState(itemKey);
  const place = trackedItems === itemKey ? position : positionFromHash(window.location.hash, count);
  if (trackedItems !== itemKey) {
    setTrackedItems(itemKey);
    setPosition(place);
  }
  const item = setlist.items[place - 1]!;
  const song = item.itemType === "song" ? item.song : null;
  const nextSong = setlist.items.slice(place).find((entry) => entry.itemType === "song");
  const nextItem = setlist.items[place];
  const songs = stageSongs(setlist.items, layout.tunings);
  const runtime = stageRuntimeLabel(stageRuntimeSummary(songs));
  const remaining = stageRuntimeRemaining(songs, place - 1);
  const chips = [
    song?.musicalKey && `Key ${song.musicalKey}`,
    song?.bpm && `${song.bpm} BPM`,
    song?.leadVocalist && `Lead ${song.leadVocalist}`
  ].filter(Boolean);

  useEffect(() => {
    function syncPosition() {
      setPosition(positionFromHash(window.location.hash, count));
    }
    function onKey(event: KeyboardEvent) {
      if (document.querySelector("dialog[open]")) return;
      const step = stageTransportStep({
        key: event.key,
        defaultPrevented: event.defaultPrevented,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        target: event.target instanceof Element ? event.target : null
      });
      if (!step) return;
      event.preventDefault();
      if (!event.repeat) moveStagePosition(step, count, setPosition);
    }
    window.addEventListener("hashchange", syncPosition);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("hashchange", syncPosition);
      window.removeEventListener("keydown", onKey);
    };
  }, [count]);

  function resizeText(step: number) {
    const next = stepStageTextScale(scale, step);
    setScale(next);
    try {
      localStorage.setItem(STAGE_TEXT_SCALE_KEY, String(next));
    } catch {
      // The size still applies for this visit when storage is blocked.
    }
  }

  function toggleDrawer(next: Exclude<StageDrawer, null>) {
    onDrawer(drawer === next ? null : next);
  }

  return <>
    <header className="min-w-0 border-b border-zinc-700 pb-2">
      <div className="flex items-center justify-between gap-2">
        <Link className="inline-flex min-h-11 min-w-0 items-center underline" href={exitHref}>Exit stage</Link>
        <p className="font-semibold tabular-nums" aria-live="polite">{place} / {count}</p>
        <div className="flex gap-1">
          <button type="button" className={textButton} aria-label="Decrease text size" disabled={scale === 0} onClick={() => resizeText(-1)}>A-</button>
          <button type="button" className={textButton} aria-label="Increase text size" disabled={scale === STAGE_TEXT_SIZES.length - 1} onClick={() => resizeText(1)}>A+</button>
        </div>
      </div>
      {offlineSavedAt ? <StageOfflineNotice savedAt={offlineSavedAt} onRetry={onRetry} /> : <OfflineStatus kind="setlist" saved={savedForOffline} />}
      <p className="truncate font-medium" title={setlist.name}>{setlist.name}</p>
      <p className="truncate text-zinc-200">{nextSong ? `Next song · ${itemTitle(nextSong)}` : nextItem ? `Next · ${itemTitle(nextItem)}` : "End of set"}</p>
      <div className="mt-2 flex max-w-full flex-wrap items-center gap-2">
        <WakeLockPill status={wake.status} onRequest={wake.request} />
        <button type="button" className={textButton} style={stageTapStyle} aria-expanded={drawer === "songs"} onClick={() => toggleDrawer("songs")}>Setlist</button>
        <button type="button" className={textButton} style={stageTapStyle} aria-expanded={drawer === "packet"} onClick={() => toggleDrawer("packet")}>Show packet</button>
      </div>
      <p className="text-sm text-zinc-300 [overflow-wrap:anywhere]" data-testid="stage-runtime">{runtime}</p>
      {remaining ? <p className="text-sm text-zinc-300 [overflow-wrap:anywhere]" data-testid="stage-runtime-remaining">{remaining}</p> : null}
    </header>
    <div key={item.id} className="min-h-0 overflow-y-auto overscroll-contain py-3 [overflow-wrap:anywhere]">
      <section className={item.itemType === "song" ? "space-y-4 border-l-4 border-[#22d3ee] pl-3" : "space-y-3 rounded-xl border border-[#22d3ee] bg-[#111827] p-4"}>
        {item.itemType !== "song" && <p className="text-sm font-semibold capitalize text-zinc-300">{item.itemType}</p>}
        <h1 className="text-[2rem] leading-tight font-bold">{itemTitle(item)}</h1>
        {item.itemType === "song" ? <StageCurrentSongLyrics song={song} /> : null}
        {chips.length > 0 && <ul className="flex flex-wrap gap-2">
          {chips.map((chip, index) => <li key={index} className="rounded-lg bg-zinc-800 px-3 py-1.5 font-semibold">{chip}</li>)}
        </ul>}
        <div className="space-y-4 leading-relaxed whitespace-pre-wrap" style={{ fontSize: STAGE_TEXT_SIZES[scale] }}>
          {song?.notes && <p>{song.notes}</p>}
          {item.transitionNotes && <p><strong>Transition</strong>{"\n"}{item.transitionNotes}</p>}
          {song?.lyrics && <p>{song.lyrics}</p>}
        </div>
      </section>
      {reportProblem}
    </div>
    <nav aria-label="Setlist position" className="grid grid-cols-2 gap-3 border-t border-zinc-700 pt-2">
      <button type="button" className={positionButton} disabled={place === 1} onClick={() => moveStagePosition(-1, count, setPosition)}>Prev</button>
      <button type="button" className={positionButton} disabled={place === count} onClick={() => moveStagePosition(1, count, setPosition)}>Next</button>
    </nav>
    {drawer === "songs" ? <StagePortal>
      <section className="stage-setlist" style={overlayStyle} aria-label="Setlist lyrics">
        <div className="mx-auto w-full min-w-0 max-w-3xl">
          <button type="button" className={`${textButton} mb-4`} style={stageTapStyle} onClick={() => onDrawer(null)}>Close</button>
          <h2 className="mb-3 text-2xl font-bold">Setlist</h2>
          <StageSetlist
            items={setlist.items}
            layout={layout}
            activeId={item.id}
            currentIndex={place - 1}
            onJump={(index) => {
              moveStagePosition(index + 1 - positionFromHash(window.location.hash, count), count, setPosition);
              onDrawer(null);
            }}
            onLayout={onLayout}
          />
        </div>
      </section>
    </StagePortal> : null}
    {drawer === "packet" ? <StagePortal>
      <section className="stage-packet max-w-full" style={overlayStyle} aria-label="Show packet" data-show-packet="">
        <div className="mx-auto w-full min-w-0 max-w-3xl">
          <button type="button" className={`${textButton} stage-noprint mb-4`} style={stageTapStyle} onClick={() => onDrawer(null)}>Close</button>
          <h2 className="mb-3 text-2xl font-bold [overflow-wrap:anywhere]">{setlist.name}</h2>
          <StagePacket title={setlist.name} songs={songs} layout={layout} onLayout={onLayout} />
        </div>
      </section>
    </StagePortal> : null}
  </>;
}

function moveStagePosition(step: number, count: number, setPosition: (position: number) => void) {
  const current = positionFromHash(window.location.hash, count);
  const next = clampStagePosition(current + step, count);
  if (next === current) return;
  window.history.replaceState(null, "", `#${next}`);
  setPosition(next);
}

export function StageCurrentSongLyrics({ song }: { song: StageItem["song"] }) {
  const [open, setOpen] = useState(false);
  const href = openableLyricDocUrl(song?.lyricsUrl);
  const lyrics = song?.lyrics?.trim() ?? "";
  // Stored lyrics stay in the large stage text. A Doc link would leave this page and drop the wake lock.
  if (lyrics) return null;
  if (!href) {
    return <p className="text-sm text-zinc-400" data-testid="stage-no-lyrics">No lyrics on file for this song.</p>;
  }
  return (
    <div data-testid="stage-lyric-doc-note">
      <button
        type="button"
        className="inline-flex min-h-[44px] max-w-full items-center rounded-lg border border-zinc-500 px-3 font-semibold [overflow-wrap:anywhere]"
        style={stageTapStyle}
        aria-expanded={open}
        aria-controls="stage-current-doc-lyrics"
        onClick={() => setOpen((current) => !current)}
      >
        Show lyrics
      </button>
      {open ? (
        <p id="stage-current-doc-lyrics" className="mt-3 text-sm leading-relaxed text-zinc-300">
          Lyrics are in the Doc; paste them into the song to show them here.
        </p>
      ) : null}
    </div>
  );
}

function itemTitle(item: StageItem) {
  return (item.itemType === "song" ? item.song?.title : null)
    ?? item.label ?? (item.itemType === "song" ? "Song unavailable" : item.itemType);
}

function rememberStageSong(previous: StageSetlistRecord | null, next: StageSetlistRecord) {
  if (!previous?.items.length) return;
  try {
    const hash = preservedStageHash(window.location.hash, previous.items, next.items);
    if (!hash || window.location.hash === hash) return;
    window.history.replaceState(null, "", hash);
  } catch {
    // The song already on screen stays put when history is blocked.
  }
}

export function StageClient({ artistId, id, saved, scope, reportProblem, exitHref = "/operations?tab=music" }: {
  artistId: string | null;
  id: string;
  saved?: CachedStageEnvelope;
  scope: string | null;
  reportProblem?: ReactNode;
  exitHref?: string;
}) {
  const router = useRouter();
  const [result, setResult] = useState<StageSetlistRecord | null | undefined>(saved?.payload);
  const [savedForOffline, setSavedForOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [offlineSavedAt, setOfflineSavedAt] = useState<string | null>(saved?.savedAt ?? null);
  const [layout, setLayout] = useState<StagePacketLayout>(() => readShowPacket(null));
  const [drawer, setDrawer] = useState<StageDrawer>(null);
  const skipPersist = useRef(true);
  const displayed = useRef<StageSetlistRecord | null>(null);
  displayed.current = result ?? null;
  const wake = useWakeLock(true);
  useEffect(() => {
    captureBandEvent("stage_mode_opened", { surface: "stage", action: "open" });
  }, []);
  useEffect(() => {
    if (!artistId) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let active = true;
    const path = `/setlists/${encodeURIComponent(id)}/stage`;
    void scopedApiFetch(artistId)<StageSetlistRecord>(path, {
      cache: "no-store", signal: controller.signal
    }).then((setlist) => {
      if (!active) return;
      rememberStageSong(displayed.current, setlist);
      setSavedForOffline(false);
      const written = writeCachedStageSetlist(artistId, id, setlist);
      const copy = written && readCachedStageSetlist(artistId, id);
      if (scope && copy) {
        void saveShow(scope, path, { kind: "stage", setlist: copy }).then((ok) => {
          if (active) setSavedForOffline(ok);
        });
      } else if (scope) {
        clearCachedStageSetlist(artistId, id);
        forgetShow(path);
      }
      setOfflineSavedAt(null);
      setResult(setlist);
    }).catch((error: unknown) => {
      if (!active) return;
      const failure = stageLoadFailure(error);
      if (failure === "deny") {
        forgetShow(path);
        clearCachedStageSetlist(artistId, id);
        setOfflineSavedAt(null);
        setResult(null);
        return;
      }
      if (failure === "offline") {
        const cached = readCachedStageSetlist(artistId, id);
        if (cached) {
          setOfflineSavedAt(cached.savedAt);
          setResult((current) => current?.items.length ? current : cached.payload);
          return;
        }
        if (displayed.current?.items.length) return;
      }
      setOfflineSavedAt(null);
      setResult(null);
    }).finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [artistId, id, attempt, scope]);

  useEffect(() => {
    if (!offlineSavedAt) return;
    const onOnline = () => setAttempt((value) => value + 1);
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [offlineSavedAt]);

  useEffect(() => {
    if (!result?.id) return;
    skipPersist.current = true;
    setLayout(readStoredPacket(result.id));
    setDrawer(null);
  }, [result?.id]);

  useEffect(() => {
    if (!result?.id) return;
    if (skipPersist.current) {
      skipPersist.current = false;
      return;
    }
    try {
      localStorage.setItem(stagePacketStorageKey(result.id), JSON.stringify(layout));
    } catch {
      // The plot still applies for this visit when storage is blocked.
    }
  }, [layout, result?.id]);

  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.detail > 0 && event.target instanceof HTMLButtonElement) event.target.blur();
    }
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  const emptySetlist = result && result.items.length === 0 ? result : null;

  function quietRetry() {
    if (!artistId) router.refresh();
    else setAttempt((value) => value + 1);
  }

  return <div data-stage-view className="relative h-dvh w-full max-w-full overflow-x-hidden bg-[#090d16] text-zinc-50" style={{ maxWidth: "100%", overflowX: "hidden" }} onClick={(event) => {
    // A tapped control should not consume the next Space from a foot pedal.
    if (event.detail > 0 && event.target instanceof HTMLButtonElement) event.target.blur();
  }}>
    <div className="stage-screen mx-auto grid h-full w-full min-w-0 max-w-3xl grid-rows-[auto_minmax(0,1fr)_auto] pt-[max(0.5rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
      {result?.items.length ? <StagePerformance setlist={result} layout={layout} onLayout={setLayout} drawer={drawer} onDrawer={setDrawer} wake={wake} savedForOffline={savedForOffline} offlineSavedAt={offlineSavedAt} onRetry={quietRetry} reportProblem={reportProblem} exitHref={exitHref} /> : <section className="min-w-0 space-y-4">
        <Link className="inline-flex min-h-11 items-center underline" href={exitHref}>Exit stage</Link>
        <h1 className="text-[2rem] font-bold">Stage mode</h1>
        <WakeLockPill status={wake.status} onRequest={wake.request} />
        {offlineSavedAt ? <StageOfflineNotice savedAt={offlineSavedAt} onRetry={quietRetry} /> : emptySetlist ? <OfflineStatus kind="setlist" saved={savedForOffline} /> : null}
        {!artistId || result === null ? <>
          <p role="alert">Couldn't load this setlist</p>
          <button type="button" className={textButton} style={stageTapStyle} onClick={() => {
            if (!artistId) router.refresh();
            else {
              setResult(undefined);
              setOfflineSavedAt(null);
              setAttempt((value) => value + 1);
            }
          }}>Retry</button>
        </> : <p role="status">{result ? "This setlist has no songs yet" : "Loading setlist…"}</p>}
        {emptySetlist ? <button type="button" className={textButton} style={stageTapStyle} aria-expanded={drawer === "packet"} onClick={() => setDrawer(drawer === "packet" ? null : "packet")}>Show packet</button> : null}
        {reportProblem}
      </section>}
    </div>
    {emptySetlist && drawer === "packet" ? <StagePortal>
      <section className="stage-packet max-w-full" style={overlayStyle} aria-label="Show packet" data-show-packet="">
        <div className="mx-auto w-full min-w-0 max-w-3xl">
          <button type="button" className={`${textButton} stage-noprint mb-4`} style={stageTapStyle} onClick={() => setDrawer(null)}>Close</button>
          <StagePacket title={emptySetlist.name} songs={[]} layout={layout} onLayout={setLayout} />
        </div>
      </section>
    </StagePortal> : null}
  </div>;
}
