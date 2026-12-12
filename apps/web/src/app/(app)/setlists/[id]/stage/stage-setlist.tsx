"use client";

import { useEffect, useRef, useState } from "react";
import {
  setSongTuning, stageRuntimeLabel, stageRuntimeSummary, stageSongs, stageTapStyle,
  type StagePacketItem, type StagePacketLayout
} from "./show-packet";
import { formatSetlistDuration } from "@storyboard/shared";

function clampItemIndex(index: number, length: number) {
  if (length <= 0 || !Number.isFinite(index)) return 0;
  const truncated = Math.trunc(index);
  if (truncated < 0) return 0;
  if (truncated >= length) return length - 1;
  return truncated;
}

export function StageSetlist({
  items,
  layout,
  activeId,
  currentIndex,
  onJump,
  onLayout
}: {
  items: StagePacketItem[];
  layout: StagePacketLayout;
  activeId: string | null;
  currentIndex?: number;
  onJump: (index: number) => void;
  onLayout: (layout: StagePacketLayout) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const rowRef = useRef<HTMLLIElement | null>(null);
  const songs = stageSongs(items, layout.tunings);
  const runtime = stageRuntimeLabel(stageRuntimeSummary(songs));
  const requested = typeof currentIndex === "number" ? currentIndex : songs.findIndex((song) => song.id === activeId);
  const jumpIndex = clampItemIndex(requested, songs.length);
  useEffect(() => {
    const reducedMotion = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    rowRef.current?.scrollIntoView?.({ block: "center", behavior: reducedMotion ? "auto" : "smooth" });
  }, [activeId]);

  return (
    <div className="min-w-0 max-w-full" style={{ maxWidth: "100%", overflowX: "hidden", overflowWrap: "anywhere" }} data-testid="stage-setlist">
      {songs.length > 0 ? (
        <button
          type="button"
          className="mb-3 inline-flex min-h-[44px] max-w-full items-center justify-center rounded-lg border border-zinc-500 px-3 text-left font-semibold [overflow-wrap:anywhere]"
          style={stageTapStyle}
          data-testid="stage-jump-to-current"
          onClick={() => onJump(jumpIndex)}
        >
          Jump to current
        </button>
      ) : null}
      <p className="text-sm font-semibold [overflow-wrap:anywhere]" data-testid="stage-setlist-runtime">{runtime}</p>
      <ol className="mt-3 space-y-3">
        {songs.map((song, index) => {
          const open = openId === song.id;
          const active = activeId === song.id;
          const meta = [
            song.key ? `Key ${song.key}` : null,
            song.tuning ? `Tuning ${song.tuning}` : null,
            song.bpm != null ? `${song.bpm} BPM` : null,
            song.itemType === "song" ? (song.durationSeconds ? formatSetlistDuration(song.durationSeconds) : "duration missing") : null
          ].filter((part): part is string => part !== null);
          return (
            <li
              key={song.id}
              ref={active ? rowRef : undefined}
              aria-current={active ? "true" : undefined}
              className={active ? "min-w-0 rounded-lg border border-[#22d3ee] bg-[#111827] p-3" : "min-w-0 rounded-lg border border-zinc-700 bg-[#111827] p-3"}
              data-active={active ? "true" : "false"}
            >
              <div className="flex max-w-full flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="inline-flex min-h-11 min-w-11 max-w-full items-center rounded-lg border border-zinc-500 px-3 text-left font-semibold [overflow-wrap:anywhere]"
                  style={stageTapStyle}
                  onClick={() => onJump(index)}
                >
                  <span className="[overflow-wrap:anywhere]">{song.itemType === "song" ? `${song.order}. ${song.title}` : song.title}</span>
                  {active ? <span className="font-semibold text-[#22d3ee]" data-testid="stage-current-marker"> · Current</span> : null}
                </button>
                {song.itemType === "song" ? (
                  <button
                    type="button"
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-zinc-500 px-3 font-semibold"
                    style={stageTapStyle}
                    aria-expanded={open}
                    aria-controls={`stage-lyrics-${song.id}`}
                    aria-label={`Lyrics for ${song.title}`}
                    onClick={() => setOpenId(open ? null : song.id)}
                  >
                    Lyrics
                  </button>
                ) : null}
              </div>
              {meta.length ? <p className="mt-2 text-sm text-zinc-300 [overflow-wrap:anywhere]">{meta.join(" · ")}</p> : null}
              {open ? (
                <div id={`stage-lyrics-${song.id}`} className="mt-3 space-y-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {song.cue ? <p><strong>Stage cue</strong>{"\n"}{song.cue}</p> : <p>No stage cue yet.</p>}
                  {song.lyrics ? <p>{song.lyrics}</p> : null}
                  {song.lyricsUrl ? (
                    <a
                      className="inline-flex min-h-11 items-center rounded-lg border border-zinc-500 px-3 font-semibold underline"
                      style={stageTapStyle}
                      href={song.lyricsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open lyric Doc
                    </a>
                  ) : null}
                  <label className="block text-sm font-semibold">
                    Tuning
                    <input
                      className="mt-1 box-border min-h-11 w-full min-w-0 max-w-full rounded-lg border border-zinc-600 bg-[#090d16] px-3"
                      style={stageTapStyle}
                      aria-label={`Tuning for ${song.title}`}
                      value={layout.tunings[song.id] ?? ""}
                      maxLength={40}
                      onChange={(event) => onLayout(setSongTuning(layout, song.id, event.target.value))}
                    />
                  </label>
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
