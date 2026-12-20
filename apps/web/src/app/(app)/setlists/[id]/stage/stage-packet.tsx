"use client";

import { useState, type PointerEvent } from "react";
import {
  addChannel, addMonitor, formatChannelLine, formatMarkerLine, formatShowPacketText, formatSongBlock,
  isStarterChannelList, isStarterMonitorList, moveStageMarker, nudgeStageMarker, removeChannel,
  removeMonitor, resetShowPacketRoster, stageRuntimeLabel, stageRuntimeSummary, stageTapStyle,
  updateChannel, updateMonitor, type StagePacketLayout, type StagePacketSong
} from "./show-packet";

const textButton = "inline-flex min-h-11 min-w-11 max-w-full items-center justify-center rounded-lg border border-zinc-500 px-3 text-left text-sm font-semibold [overflow-wrap:anywhere]";

export function StagePacket({
  title,
  songs,
  layout,
  onLayout
}: {
  title: string;
  songs: StagePacketSong[];
  layout: StagePacketLayout;
  onLayout: (layout: StagePacketLayout) => void;
}) {
  const [selected, setSelected] = useState<string>(layout.markers[0]?.id ?? "drums");
  const [dragging, setDragging] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const [confirmReset, setConfirmReset] = useState(false);
  const summary = formatShowPacketText({ title, songs, layout });
  const selectedMarker = layout.markers.find((marker) => marker.id === selected) ?? layout.markers[0];

  async function copyText() {
    try {
      await navigator.clipboard.writeText(summary);
      setCopyState("copied");
    } catch {
      setCopyState("manual");
    }
  }

  function pointFromEvent(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((event.clientX - rect.left) / rect.width) * 100,
      y: ((event.clientY - rect.top) / rect.height) * 100
    };
  }

  return (
    <div className="min-w-0 max-w-full overflow-x-hidden" style={{ maxWidth: "100%", overflowX: "hidden", overflowWrap: "anywhere" }} data-testid="show-packet">
      <p className="text-sm [overflow-wrap:anywhere]">Draft only. Copy and print stay on this device. Nothing is sent.</p>
      <p className="mt-2 font-semibold [overflow-wrap:anywhere]" data-testid="show-packet-runtime">{stageRuntimeLabel(stageRuntimeSummary(songs))}</p>
      <div className="stage-noprint mt-3 flex max-w-full flex-wrap gap-2">
        <button type="button" className={textButton} style={stageTapStyle} onClick={() => window.print()}>Print show packet</button>
        <button type="button" className={textButton} style={stageTapStyle} onClick={copyText}>Copy show packet</button>
      </div>
      <p role="status" className="mt-2 text-sm">
        {copyState === "copied" ? "Show packet copied. Nothing was sent." : copyState === "manual" ? "Select and copy the show packet. Nothing was sent." : null}
      </p>
      {copyState === "manual" ? (
        <textarea aria-label="Show packet text" className="box-border mt-2 min-h-11 w-full min-w-0 max-w-full rounded-lg border border-zinc-600 bg-[#090d16] p-3" readOnly value={summary} rows={8} />
      ) : null}

      <section className="mt-5 min-w-0" aria-labelledby="stage-plot-heading">
        <h2 id="stage-plot-heading" className="text-xl font-bold">Stage plot - Starter layout</h2>
        <p className="mt-1 text-sm">These markers are a starter layout. Move them to match this show.</p>
        <svg
          viewBox="0 0 100 100"
          role="img"
          aria-label="Stage plot starter layout"
          className="mt-3 h-auto w-full max-w-full touch-none rounded-lg bg-[#111827]"
          onPointerDown={(event) => {
            const id = event.target instanceof Element ? event.target.getAttribute("data-marker") : null;
            if (!id) return;
            setSelected(id);
            setDragging(id);
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!dragging) return;
            const point = pointFromEvent(event);
            if (!point) return;
            onLayout(moveStageMarker(layout, dragging, point.x, point.y));
          }}
          onPointerUp={() => setDragging(null)}
          onPointerCancel={() => setDragging(null)}
        >
          <rect x="6" y="6" width="88" height="88" fill="none" stroke="#334155" strokeWidth="0.6" />
          <text x="50" y="97" textAnchor="middle" fill="#94a3b8" fontSize="3.5">Audience</text>
          {layout.markers.map((marker) => (
            <g key={marker.id} data-testid={`stage-marker-${marker.id}`}>
              <circle
                data-marker={marker.id}
                cx={marker.x}
                cy={marker.y}
                r="6"
                fill={marker.id === selected ? "#22d3ee" : "#0f172a"}
                stroke="#22d3ee"
                strokeWidth="0.7"
              />
              <text x={marker.x} y={marker.y + 9} textAnchor="middle" fill="#f8fafc" fontSize="3.2" style={{ pointerEvents: "none" }}>{marker.label}</text>
            </g>
          ))}
        </svg>
        <div className="stage-noprint mt-3 flex max-w-full flex-wrap gap-2">
          {layout.markers.map((marker) => (
            <button
              key={marker.id}
              type="button"
              className={textButton}
              style={stageTapStyle}
              aria-pressed={marker.id === selected}
              onClick={() => setSelected(marker.id)}
            >
              {marker.label}
            </button>
          ))}
        </div>
        {selectedMarker ? (
          <div className="stage-noprint mt-3 grid grid-cols-4 gap-2">
            <button type="button" className={textButton} style={stageTapStyle} aria-label={`Move ${selectedMarker.label} left`} onClick={() => onLayout(nudgeStageMarker(layout, selectedMarker.id, -4, 0))}>Left</button>
            <button type="button" className={textButton} style={stageTapStyle} aria-label={`Move ${selectedMarker.label} right`} onClick={() => onLayout(nudgeStageMarker(layout, selectedMarker.id, 4, 0))}>Right</button>
            <button type="button" className={textButton} style={stageTapStyle} aria-label={`Move ${selectedMarker.label} upstage`} onClick={() => onLayout(nudgeStageMarker(layout, selectedMarker.id, 0, -4))}>Up</button>
            <button type="button" className={textButton} style={stageTapStyle} aria-label={`Move ${selectedMarker.label} downstage`} onClick={() => onLayout(nudgeStageMarker(layout, selectedMarker.id, 0, 4))}>Down</button>
          </div>
        ) : null}
        <ul className="mt-3 space-y-1 text-sm [overflow-wrap:anywhere]">
          {layout.markers.map((marker) => <li key={marker.id}>{formatMarkerLine(marker)}</li>)}
        </ul>
      </section>

      <div className="stage-noprint mt-4">
        {confirmReset ? (
          <div role="group" aria-label="Reset starter template" className="grid max-w-full gap-2">
            <p className="text-sm [overflow-wrap:anywhere]">Reset inputs and monitors to the starter template? Custom channel and monitor text on this phone is replaced. Stage plot positions stay.</p>
            <button type="button" className={textButton} style={stageTapStyle} onClick={() => { onLayout(resetShowPacketRoster(layout)); setConfirmReset(false); }}>Reset inputs and monitors</button>
            <button type="button" className={textButton} style={stageTapStyle} onClick={() => setConfirmReset(false)}>Keep my edits</button>
          </div>
        ) : (
          <button type="button" className={textButton} style={stageTapStyle} onClick={() => setConfirmReset(true)}>Reset to starter template</button>
        )}
      </div>

      <section className="mt-5 min-w-0" aria-labelledby="input-list-heading">
        <h2 id="input-list-heading" className="text-xl font-bold">Input list{isStarterChannelList(layout.channels) ? " - Starter template" : ""}</h2>
        <ul className="mt-3 space-y-3">
          {layout.channels.map((row) => (
            <li key={row.id} className="min-w-0 rounded-lg border border-zinc-700 bg-[#111827] p-3" data-testid={`input-channel-${row.channel}`}>
              <p className="font-semibold [overflow-wrap:anywhere]">{formatChannelLine(row)}</p>
              <label className="stage-noprint mt-2 block text-sm font-semibold">
                Source
                <input className="mt-1 box-border min-h-11 w-full min-w-0 max-w-full rounded-lg border border-zinc-600 bg-[#090d16] px-3" style={stageTapStyle} aria-label={`Source for channel ${row.channel}`} value={row.source} maxLength={80} onChange={(event) => onLayout(updateChannel(layout, row.id, "source", event.target.value))} />
              </label>
              <label className="stage-noprint mt-2 block text-sm font-semibold">
                Mic/DI
                <input className="mt-1 box-border min-h-11 w-full min-w-0 max-w-full rounded-lg border border-zinc-600 bg-[#090d16] px-3" style={stageTapStyle} aria-label={`Mic/DI for channel ${row.channel}`} value={row.micDi} maxLength={80} onChange={(event) => onLayout(updateChannel(layout, row.id, "micDi", event.target.value))} />
              </label>
              <label className="stage-noprint mt-2 block text-sm font-semibold">
                Stand
                <input className="mt-1 box-border min-h-11 w-full min-w-0 max-w-full rounded-lg border border-zinc-600 bg-[#090d16] px-3" style={stageTapStyle} aria-label={`Stand for channel ${row.channel}`} value={row.stand} maxLength={80} onChange={(event) => onLayout(updateChannel(layout, row.id, "stand", event.target.value))} />
              </label>
              <label className="stage-noprint mt-2 block text-sm font-semibold">
                Notes
                <input className="mt-1 box-border min-h-11 w-full min-w-0 max-w-full rounded-lg border border-zinc-600 bg-[#090d16] px-3" style={stageTapStyle} aria-label={`Notes for channel ${row.channel} ${row.source}`} value={row.notes} maxLength={240} onChange={(event) => onLayout(updateChannel(layout, row.id, "notes", event.target.value))} />
              </label>
              <button type="button" className={`${textButton} stage-noprint mt-2`} style={stageTapStyle} aria-label={`Remove channel ${row.channel}`} onClick={() => onLayout(removeChannel(layout, row.id))}>Remove</button>
            </li>
          ))}
        </ul>
        <button type="button" className={`${textButton} stage-noprint mt-3`} style={stageTapStyle} onClick={() => onLayout(addChannel(layout))}>Add channel</button>
      </section>

      <section className="mt-5" aria-labelledby="monitor-heading">
        <h2 id="monitor-heading" className="text-xl font-bold">Monitor mixes{isStarterMonitorList(layout.monitors) ? " - Starter template" : ""}</h2>
        <ul className="mt-3 space-y-3">
          {layout.monitors.map((mix) => (
            <li key={mix.id} className="min-w-0 rounded-lg border border-zinc-700 bg-[#111827] p-3">
              <p className="[overflow-wrap:anywhere]">{mix.mix} - {mix.who} - {mix.notes}</p>
              <label className="stage-noprint mt-2 block text-sm font-semibold">
                Mix
                <input className="mt-1 box-border min-h-11 w-full min-w-0 max-w-full rounded-lg border border-zinc-600 bg-[#090d16] px-3" style={stageTapStyle} aria-label={`Mix name for ${mix.mix || "monitor"}`} value={mix.mix} maxLength={40} onChange={(event) => onLayout(updateMonitor(layout, mix.id, "mix", event.target.value))} />
              </label>
              <label className="stage-noprint mt-2 block text-sm font-semibold">
                Who
                <input className="mt-1 box-border min-h-11 w-full min-w-0 max-w-full rounded-lg border border-zinc-600 bg-[#090d16] px-3" style={stageTapStyle} aria-label={`Who for ${mix.mix || "monitor"}`} value={mix.who} maxLength={80} onChange={(event) => onLayout(updateMonitor(layout, mix.id, "who", event.target.value))} />
              </label>
              <label className="stage-noprint mt-2 block text-sm font-semibold">
                Notes
                <input className="mt-1 box-border min-h-11 w-full min-w-0 max-w-full rounded-lg border border-zinc-600 bg-[#090d16] px-3" style={stageTapStyle} aria-label={`Notes for ${mix.mix || "monitor"}`} value={mix.notes} maxLength={240} onChange={(event) => onLayout(updateMonitor(layout, mix.id, "notes", event.target.value))} />
              </label>
              <button type="button" className={`${textButton} stage-noprint mt-2`} style={stageTapStyle} aria-label={`Remove ${mix.mix || "monitor mix"}`} onClick={() => onLayout(removeMonitor(layout, mix.id))}>Remove</button>
            </li>
          ))}
        </ul>
        <button type="button" className={`${textButton} stage-noprint mt-3`} style={stageTapStyle} onClick={() => onLayout(addMonitor(layout))}>Add monitor mix</button>
      </section>

      <section className="mt-5" aria-labelledby="packet-setlist-heading">
        <h2 id="packet-setlist-heading" className="text-xl font-bold">Setlist</h2>
        <div className="mt-3 space-y-3 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
          {songs.map((song) => <p key={song.id}>{formatSongBlock({ ...song, lyrics: null }).join("\n")}{song.lyrics && <span className="stage-noprint">{`\nLyrics: ${song.lyrics}`}</span>}</p>)}
        </div>
      </section>
      <pre className="mt-5 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]" data-testid="show-packet-summary">{summary}</pre>
    </div>
  );
}
