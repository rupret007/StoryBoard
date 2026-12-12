"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { scopedApiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";
import type { Song } from "@/lib/types";
import {
  clampStagePosition, positionFromHash, STAGE_TEXT_SCALE_KEY, STAGE_TEXT_SIZES,
  stageTransportStep, stepStageTextScale, textScaleFromStorage
} from "./stage-controls";
import { openableLyricDocUrl, readShowPacket, stagePacketStorageKey, stageRuntimeLabel, stageRuntimeSummary, stageSongs, stageTapStyle, type StagePacketLayout } from "./show-packet";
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
type StageSetlistRecord = { id: string; name: string; items: StageItem[] };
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

function StagePerformance({
  setlist,
  layout,
  onLayout,
  drawer,
  onDrawer,
  wake
}: {
  setlist: StageSetlistRecord;
  layout: StagePacketLayout;
  onLayout: (layout: StagePacketLayout) => void;
  drawer: StageDrawer;
  onDrawer: (drawer: StageDrawer) => void;
  wake: ReturnType<typeof useWakeLock>;
}) {
  const count = setlist.items.length;
  const [position, setPosition] = useState(() => positionFromHash(window.location.hash, count));
  const [scale, setScale] = useState(() => {
    try {
      return textScaleFromStorage(localStorage.getItem(STAGE_TEXT_SCALE_KEY));
    } catch {
      return textScaleFromStorage(null);
    }
  });
  const item = setlist.items[position - 1]!;
  const song = item.itemType === "song" ? item.song : null;
  const nextSong = setlist.items.slice(position).find((entry) => entry.itemType === "song");
  const nextItem = setlist.items[position];
  const songs = stageSongs(setlist.items, layout.tunings);
  const runtime = stageRuntimeLabel(stageRuntimeSummary(songs));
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
        <Link className="inline-flex min-h-11 items-center underline" href="/operations?tab=music">Exit stage</Link>
        <p className="font-semibold tabular-nums" aria-live="polite">{position} / {count}</p>
        <div className="flex gap-1">
          <button type="button" className={textButton} aria-label="Decrease text size" disabled={scale === 0} onClick={() => resizeText(-1)}>A-</button>
          <button type="button" className={textButton} aria-label="Increase text size" disabled={scale === STAGE_TEXT_SIZES.length - 1} onClick={() => resizeText(1)}>A+</button>
        </div>
      </div>
      <p className="truncate font-medium" title={setlist.name}>{setlist.name}</p>
      <p className="truncate text-zinc-200">{nextSong ? `Next song · ${itemTitle(nextSong)}` : nextItem ? `Next · ${itemTitle(nextItem)}` : "End of set"}</p>
      <div className="mt-2 flex max-w-full flex-wrap items-center gap-2">
        <WakeLockPill status={wake.status} onRequest={wake.request} />
        <button type="button" className={textButton} style={stageTapStyle} aria-expanded={drawer === "songs"} onClick={() => toggleDrawer("songs")}>Setlist</button>
        <button type="button" className={textButton} style={stageTapStyle} aria-expanded={drawer === "packet"} onClick={() => toggleDrawer("packet")}>Show packet</button>
      </div>
      <p className="text-sm text-zinc-300 [overflow-wrap:anywhere]" data-testid="stage-runtime">{runtime}</p>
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
    </div>
    <nav aria-label="Setlist position" className="grid grid-cols-2 gap-3 border-t border-zinc-700 pt-2">
      <button type="button" className={positionButton} disabled={position === 1} onClick={() => moveStagePosition(-1, count, setPosition)}>Prev</button>
      <button type="button" className={positionButton} disabled={position === count} onClick={() => moveStagePosition(1, count, setPosition)}>Next</button>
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
  const href = openableLyricDocUrl(song?.lyricsUrl);
  const lyrics = song?.lyrics?.trim() ?? "";
  if (href) {
    return (
      <a
        data-testid="stage-open-lyric-doc"
        className="inline-flex min-h-[44px] max-w-full items-center rounded-lg border border-zinc-500 px-3 font-semibold underline [overflow-wrap:anywhere]"
        style={stageTapStyle}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
      >
        Open lyric Doc
      </a>
    );
  }
  if (!lyrics) {
    return <p className="text-sm text-zinc-400" data-testid="stage-no-lyrics">No lyrics on file for this song.</p>;
  }
  return null;
}

function itemTitle(item: StageItem) {
  return (item.itemType === "song" ? item.song?.title : null)
    ?? item.label ?? (item.itemType === "song" ? "Song unavailable" : item.itemType);
}

export function StageClient({ artistId, id }: { artistId: string | null; id: string }) {
  const router = useRouter();
  const [result, setResult] = useState<StageSetlistRecord | null>();
  const [attempt, setAttempt] = useState(0);
  const [layout, setLayout] = useState<StagePacketLayout>(() => readShowPacket(null));
  const [drawer, setDrawer] = useState<StageDrawer>(null);
  const skipPersist = useRef(true);
  const wake = useWakeLock(true);
  useEffect(() => {
    captureBandEvent("stage_mode_opened", { surface: "stage", action: "open" });
  }, []);
  useEffect(() => {
    if (!artistId) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let active = true;
    void scopedApiFetch(artistId)<StageSetlistRecord>(`/setlists/${encodeURIComponent(id)}/stage`, {
      cache: "no-store", signal: controller.signal
    }).then((setlist) => {
      if (active) setResult(setlist);
    }).catch(() => {
      if (active) setResult(null);
    }).finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [artistId, id, attempt]);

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

  return <div data-stage-view className="relative h-dvh w-full max-w-full overflow-x-hidden bg-[#090d16] text-zinc-50" style={{ maxWidth: "100%", overflowX: "hidden" }} onClick={(event) => {
    // A tapped control should not consume the next Space from a foot pedal.
    if (event.detail > 0 && event.target instanceof HTMLButtonElement) event.target.blur();
  }}>
    <div className="stage-screen mx-auto grid h-full w-full min-w-0 max-w-3xl grid-rows-[auto_minmax(0,1fr)_auto] pt-[max(0.5rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
      {result?.items.length ? <StagePerformance setlist={result} layout={layout} onLayout={setLayout} drawer={drawer} onDrawer={setDrawer} wake={wake} /> : <section className="space-y-4">
        <Link className="inline-flex min-h-11 items-center underline" href="/operations?tab=music">Exit stage</Link>
        <h1 className="text-[2rem] font-bold">Stage mode</h1>
        <WakeLockPill status={wake.status} onRequest={wake.request} />
        {!artistId || result === null ? <>
          <p role="alert">Couldn't load this setlist</p>
          <button type="button" className={textButton} style={stageTapStyle} onClick={() => {
            if (!artistId) router.refresh();
            else {
              setResult(undefined);
              setAttempt(attempt + 1);
            }
          }}>Retry</button>
        </> : <p role="status">{result ? "This setlist has no songs yet" : "Loading setlist…"}</p>}
        {emptySetlist ? <button type="button" className={textButton} style={stageTapStyle} aria-expanded={drawer === "packet"} onClick={() => setDrawer(drawer === "packet" ? null : "packet")}>Show packet</button> : null}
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
