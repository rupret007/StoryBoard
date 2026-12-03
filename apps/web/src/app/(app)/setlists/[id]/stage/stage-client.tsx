"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { Song } from "@/lib/types";
import {
  clampStagePosition, positionFromHash, STAGE_TEXT_SCALE_KEY, STAGE_TEXT_SIZES,
  stepStageTextScale, textScaleFromStorage
} from "./stage-controls";

type StageItem = {
  id: string;
  itemType: string;
  label: string | null;
  transitionNotes: string | null;
  song: Required<Pick<Song, "id" | "title" | "musicalKey" | "bpm" | "durationSeconds" | "leadVocalist" | "notes" | "lyrics">> | null;
};
type StageSetlist = { id: string; name: string; items: StageItem[] };

const textButton = "min-h-11 min-w-11 rounded-lg border border-zinc-500 px-2 font-semibold disabled:opacity-50";
const positionButton = "min-h-14 rounded-lg bg-zinc-100 text-xl font-bold text-black disabled:bg-zinc-800 disabled:text-zinc-400";

function useStageWakeLock() {
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    if (!navigator.wakeLock) return;
    let active = true;
    let pending = false;
    let lock: WakeLockSentinel | undefined;
    async function acquire() {
      if (pending || (lock && !lock.released) || document.visibilityState !== "visible") return;
      pending = true;
      try {
        const sentinel = await navigator.wakeLock.request("screen");
        if (!active) {
          await sentinel.release();
          return;
        }
        lock = sentinel;
        setLocked(!sentinel.released);
        sentinel.addEventListener("release", () => {
          if (active && lock === sentinel) setLocked(false);
        }, { once: true });
      } catch {
        if (active) setLocked(false);
      } finally {
        pending = false;
      }
    }
    void acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", acquire);
      if (lock && !lock.released) void lock.release().catch(() => undefined);
    };
  }, []);
  return locked;
}

function itemTitle(item: StageItem) {
  return (item.itemType === "song" ? item.song?.title : null)
    ?? item.label ?? (item.itemType === "song" ? "Song unavailable" : item.itemType);
}

function StagePerformance({ setlist }: { setlist: StageSetlist }) {
  const count = setlist.items.length;
  const [position, setPosition] = useState(() => positionFromHash(window.location.hash, count));
  const [scale, setScale] = useState(() => {
    try {
      return textScaleFromStorage(localStorage.getItem(STAGE_TEXT_SCALE_KEY));
    } catch {
      return textScaleFromStorage(null);
    }
  });
  const screenOn = useStageWakeLock();
  const item = setlist.items[position - 1]!;
  const song = item.itemType === "song" ? item.song : null;
  const nextSong = setlist.items.slice(position).find((entry) => entry.itemType === "song");
  const nextItem = setlist.items[position];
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
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      // Keep native Space activation on controls reached by keyboard.
      if (event.key === " " && event.target instanceof HTMLElement && event.target.closest("button, a")) return;
      const step = event.key === "ArrowLeft" ? -1 : ["ArrowRight", " ", "PageDown"].includes(event.key) ? 1 : 0;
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

  return <>
    <header className="border-b border-zinc-700 pb-2">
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
      <p className="text-sm text-zinc-300">{screenOn ? "Screen stays on" : "Keep your screen on in phone settings"}</p>
    </header>
    <div key={item.id} className="min-h-0 overflow-y-auto overscroll-contain py-3 [overflow-wrap:anywhere]">
      <section className={item.itemType === "song" ? "space-y-4" : "space-y-3 rounded-xl border border-zinc-600 bg-zinc-900 p-4"}>
        {item.itemType !== "song" && <p className="text-sm font-semibold capitalize text-zinc-300">{item.itemType}</p>}
        <h1 className="text-[2rem] leading-tight font-bold">{itemTitle(item)}</h1>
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
  </>;
}

function moveStagePosition(step: number, count: number, setPosition: (position: number) => void) {
  const current = positionFromHash(window.location.hash, count);
  const next = clampStagePosition(current + step, count);
  if (next === current) return;
  window.history.replaceState(null, "", `#${next}`);
  setPosition(next);
}

export function StageClient({ artistId, id }: { artistId: string | null; id: string }) {
  const router = useRouter();
  const [result, setResult] = useState<StageSetlist | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!artistId) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    let active = true;
    void scopedApiFetch(artistId)<StageSetlist>(`/setlists/${encodeURIComponent(id)}/stage`, {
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

  return <div data-stage-view className="h-dvh bg-zinc-950 text-zinc-50" onClick={(event) => {
    // A tapped control should not consume the next Space from a foot pedal.
    if (event.detail > 0 && event.target instanceof HTMLButtonElement) event.target.blur();
  }}>
    <div className="mx-auto grid h-full max-w-3xl grid-rows-[auto_minmax(0,1fr)_auto] pt-[max(0.5rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
      {result?.items.length ? <StagePerformance setlist={result} /> : <section className="space-y-4">
        <Link className="inline-flex min-h-11 items-center underline" href="/operations?tab=music">Exit stage</Link>
        <h1 className="text-[2rem] font-bold">Stage mode</h1>
        {!artistId || result === null ? <>
          <p role="alert">Couldn't load this setlist</p>
          <button type="button" className={textButton} onClick={() => {
            if (!artistId) router.refresh();
            else {
              setResult(undefined);
              setAttempt(attempt + 1);
            }
          }}>Retry</button>
        </> : <p role="status">{result ? "This setlist has no songs yet" : "Loading setlist…"}</p>}
      </section>}
    </div>
  </div>;
}
