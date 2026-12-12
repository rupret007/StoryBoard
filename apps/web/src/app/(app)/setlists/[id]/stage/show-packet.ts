import { formatSetlistDuration, isStrictHttpsUrl, summarizeSetlist, type SetlistSummary } from "@storyboard/shared";

export const stageTapStyle = { minHeight: 44, minWidth: 44 } as const;

export const STAGE_PACKET_STORAGE_PREFIX = "storyboard.stage.showPacket.";

export function stagePacketStorageKey(setlistId: string) {
  return `${STAGE_PACKET_STORAGE_PREFIX}${setlistId}`;
}

export type StageMarkerId = "drums" | "bass" | "guitar-l" | "guitar-r" | "keys" | "lead-vox" | "monitors";

export type StageMarker = { id: StageMarkerId; label: string; x: number; y: number };

export type InputChannel = { id: string; channel: number; source: string; micDi: string; stand: string; notes: string };

export type MonitorMix = { id: string; mix: string; who: string; notes: string };

export const STAGE_PACKET_CHANNEL_LIMIT = 40;
export const STAGE_PACKET_MONITOR_LIMIT = 24;

export type StagePacketLayout = {
  version: 1;
  markers: StageMarker[];
  channels: InputChannel[];
  monitors: MonitorMix[];
  tunings: Record<string, string>;
};

export type StagePacketItem = {
  id: string;
  itemType?: string;
  label?: string | null;
  transitionNotes?: string | null;
  song?: {
    title?: string;
    musicalKey?: string | null;
    bpm?: number | null;
    durationSeconds?: number | null;
    notes?: string | null;
    lyrics?: string | null;
    lyricsUrl?: string | null;
  } | null;
};

export type StagePacketSong = {
  id: string;
  itemType: "song" | "break" | "note";
  order: number;
  title: string;
  key: string | null;
  tuning: string | null;
  bpm: number | null;
  durationSeconds: number | null;
  cue: string | null;
  lyrics: string | null;
  lyricsUrl: string | null;
};

const MARKER_DEFAULTS: readonly StageMarker[] = [
  { id: "drums", label: "Drums", x: 50, y: 18 },
  { id: "bass", label: "Bass", x: 28, y: 36 },
  { id: "keys", label: "Keys", x: 74, y: 36 },
  { id: "guitar-l", label: "Guitar L", x: 18, y: 52 },
  { id: "guitar-r", label: "Guitar R", x: 82, y: 52 },
  { id: "lead-vox", label: "Lead vox", x: 50, y: 66 },
  { id: "monitors", label: "Monitors", x: 50, y: 80 }
];

const CHANNEL_DEFAULTS: readonly Omit<InputChannel, "id" | "channel">[] = [
  { source: "Kick", micDi: "Beta 52", stand: "Short boom", notes: "" },
  { source: "Snare", micDi: "SM57", stand: "Clip", notes: "" },
  { source: "Hat", micDi: "SM81", stand: "Short boom", notes: "" },
  { source: "Rack tom", micDi: "e604", stand: "Clip", notes: "" },
  { source: "Floor tom", micDi: "e604", stand: "Clip", notes: "" },
  { source: "OH L", micDi: "SM81", stand: "Tall boom", notes: "" },
  { source: "OH R", micDi: "SM81", stand: "Tall boom", notes: "" },
  { source: "Bass", micDi: "DI", stand: "—", notes: "XLR from pedalboard" },
  { source: "Guitar L", micDi: "SM57", stand: "Short boom", notes: "Amp mic" },
  { source: "Guitar R", micDi: "SM57", stand: "Short boom", notes: "Amp mic" },
  { source: "Keys L", micDi: "DI", stand: "—", notes: "Stereo left" },
  { source: "Keys R", micDi: "DI", stand: "—", notes: "Stereo right" },
  { source: "Lead vox", micDi: "SM58", stand: "Tall boom", notes: "" },
  { source: "BV Guitar L", micDi: "SM58", stand: "Tall boom", notes: "" },
  { source: "BV Bass", micDi: "SM58", stand: "Tall boom", notes: "" }
];

const MONITOR_DEFAULTS: readonly Omit<MonitorMix, "id">[] = [
  { mix: "Mix 1", who: "Lead vox", notes: "Vocal, kick, guitar" },
  { mix: "Mix 2", who: "Guitar L", notes: "Guitar, kick, vocal" },
  { mix: "Mix 3", who: "Guitar R", notes: "Guitar, kick, vocal" },
  { mix: "Mix 4", who: "Bass", notes: "Bass, kick, vocal" },
  { mix: "Mix 5", who: "Drums", notes: "Kick, snare, vocal" }
];

function copyMarkers() {
  return MARKER_DEFAULTS.map((marker) => ({ ...marker }));
}

function copyChannels(): InputChannel[] {
  return CHANNEL_DEFAULTS.map((row, index) => ({ id: `starter-ch-${index + 1}`, channel: index + 1, ...row }));
}

function copyMonitors(): MonitorMix[] {
  return MONITOR_DEFAULTS.map((row, index) => ({ id: `starter-mix-${index + 1}`, ...row }));
}

function clip(value: unknown, max: number) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function rowId(value: unknown, fallback: string) {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim().slice(0, 40);
  return trimmed || fallback;
}

function renumberChannels(rows: InputChannel[]) {
  return rows.slice(0, STAGE_PACKET_CHANNEL_LIMIT).map((row, index) => ({ ...row, channel: index + 1 }));
}

function newRowId(prefix: string) {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export function defaultShowPacketLayout(): StagePacketLayout {
  return { version: 1, markers: copyMarkers(), channels: copyChannels(), monitors: copyMonitors(), tunings: {} };
}

export function clampStagePercent(value: unknown, fallback: number) {
  const number = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(number)) return fallback;
  return Math.min(92, Math.max(8, Math.round(number)));
}

function markerId(value: unknown): StageMarkerId | null {
  return MARKER_DEFAULTS.some((marker) => marker.id === value) ? value as StageMarkerId : null;
}

function sanitizeMarkers(value: unknown, defaults: StageMarker[]) {
  const saved = new Map<StageMarkerId, { x: unknown; y: unknown }>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!entry || typeof entry !== "object") continue;
      const id = markerId((entry as { id?: unknown }).id);
      if (!id) continue;
      saved.set(id, { x: (entry as { x?: unknown }).x, y: (entry as { y?: unknown }).y });
    }
  }
  return defaults.map((marker) => {
    const next = saved.get(marker.id);
    if (!next) return { ...marker };
    return { ...marker, x: clampStagePercent(next.x, marker.x), y: clampStagePercent(next.y, marker.y) };
  });
}

function sanitizeChannels(value: unknown) {
  if (!Array.isArray(value)) return copyChannels();
  const seen = new Set<string>();
  const rows: InputChannel[] = [];
  value.forEach((entry, index) => {
    if (!entry || typeof entry !== "object" || rows.length >= STAGE_PACKET_CHANNEL_LIMIT) return;
    const record = entry as { id?: unknown; source?: unknown; micDi?: unknown; stand?: unknown; notes?: unknown };
    let id = rowId(record.id, `row-${index + 1}`);
    while (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);
    rows.push({
      id,
      channel: index + 1,
      source: clip(record.source, 80),
      micDi: clip(record.micDi, 80),
      stand: clip(record.stand, 80),
      notes: clip(record.notes, 240)
    });
  });
  return renumberChannels(rows);
}

function sanitizeMonitors(value: unknown) {
  if (!Array.isArray(value)) return copyMonitors();
  const seen = new Set<string>();
  const rows: MonitorMix[] = [];
  value.forEach((entry, index) => {
    if (!entry || typeof entry !== "object" || rows.length >= STAGE_PACKET_MONITOR_LIMIT) return;
    const record = entry as { id?: unknown; mix?: unknown; who?: unknown; notes?: unknown };
    let id = rowId(record.id, `mix-${index + 1}`);
    while (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);
    rows.push({
      id,
      mix: clip(record.mix, 40),
      who: clip(record.who, 80),
      notes: clip(record.notes, 240)
    });
  });
  return rows;
}

function sanitizeTunings(value: unknown) {
  const tunings: Record<string, string> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return tunings;
  for (const [id, tuning] of Object.entries(value)) {
    if (id === "__proto__" || id === "prototype" || id === "constructor" || id.length > 128) continue;
    if (typeof tuning !== "string") continue;
    const cleaned = tuning.trim().slice(0, 40);
    if (cleaned) tunings[id] = cleaned;
  }
  return tunings;
}

export function normalizeShowPacket(value: unknown): StagePacketLayout {
  const base = defaultShowPacketLayout();
  if (!value || typeof value !== "object") return base;
  const record = value as { markers?: unknown; channels?: unknown; monitors?: unknown; tunings?: unknown };
  return {
    version: 1,
    markers: sanitizeMarkers(record.markers, base.markers),
    channels: sanitizeChannels(record.channels),
    monitors: sanitizeMonitors(record.monitors),
    tunings: sanitizeTunings(record.tunings)
  };
}

export function readShowPacket(raw: string | null) {
  if (!raw) return defaultShowPacketLayout();
  try {
    return normalizeShowPacket(JSON.parse(raw));
  } catch {
    return defaultShowPacketLayout();
  }
}

export function moveStageMarker(layout: StagePacketLayout, id: string, x: number, y: number): StagePacketLayout {
  return {
    ...layout,
    markers: layout.markers.map((marker) => marker.id === id
      ? { ...marker, x: clampStagePercent(x, marker.x), y: clampStagePercent(y, marker.y) }
      : marker)
  };
}

export function nudgeStageMarker(layout: StagePacketLayout, id: string, dx: number, dy: number) {
  const marker = layout.markers.find((item) => item.id === id);
  if (!marker) return layout;
  return moveStageMarker(layout, id, marker.x + dx, marker.y + dy);
}

export function setChannelNotes(layout: StagePacketLayout, channel: number, notes: string): StagePacketLayout {
  return {
    ...layout,
    channels: layout.channels.map((row) => row.channel === channel ? { ...row, notes: notes.slice(0, 240) } : row)
  };
}

export function updateChannel(layout: StagePacketLayout, id: string, field: "source" | "micDi" | "stand" | "notes", value: string): StagePacketLayout {
  const max = field === "notes" ? 240 : 80;
  return {
    ...layout,
    channels: layout.channels.map((row) => row.id === id ? { ...row, [field]: value.slice(0, max) } : row)
  };
}

export function addChannel(layout: StagePacketLayout): StagePacketLayout {
  if (layout.channels.length >= STAGE_PACKET_CHANNEL_LIMIT) return layout;
  return {
    ...layout,
    channels: renumberChannels([...layout.channels, { id: newRowId("ch"), channel: 0, source: "", micDi: "", stand: "", notes: "" }])
  };
}

export function removeChannel(layout: StagePacketLayout, id: string): StagePacketLayout {
  return { ...layout, channels: renumberChannels(layout.channels.filter((row) => row.id !== id)) };
}

export function updateMonitor(layout: StagePacketLayout, id: string, field: "mix" | "who" | "notes", value: string): StagePacketLayout {
  const max = field === "notes" ? 240 : field === "mix" ? 40 : 80;
  return {
    ...layout,
    monitors: layout.monitors.map((row) => row.id === id ? { ...row, [field]: value.slice(0, max) } : row)
  };
}

export function addMonitor(layout: StagePacketLayout): StagePacketLayout {
  if (layout.monitors.length >= STAGE_PACKET_MONITOR_LIMIT) return layout;
  return {
    ...layout,
    monitors: [...layout.monitors, { id: newRowId("mix"), mix: `Mix ${layout.monitors.length + 1}`, who: "", notes: "" }]
  };
}

export function removeMonitor(layout: StagePacketLayout, id: string): StagePacketLayout {
  return { ...layout, monitors: layout.monitors.filter((row) => row.id !== id) };
}

export function resetShowPacketRoster(layout: StagePacketLayout): StagePacketLayout {
  return { ...layout, channels: copyChannels(), monitors: copyMonitors() };
}

function sameChannelContent(left: InputChannel[], right: InputChannel[]) {
  return left.length === right.length && left.every((row, index) => {
    const other = right[index];
    return !!other && row.source === other.source && row.micDi === other.micDi && row.stand === other.stand && row.notes === other.notes;
  });
}

function sameMonitorContent(left: MonitorMix[], right: MonitorMix[]) {
  return left.length === right.length && left.every((row, index) => {
    const other = right[index];
    return !!other && row.mix === other.mix && row.who === other.who && row.notes === other.notes;
  });
}

export function isStarterChannelList(channels: InputChannel[]) {
  return sameChannelContent(channels, copyChannels());
}

export function isStarterMonitorList(monitors: MonitorMix[]) {
  return sameMonitorContent(monitors, copyMonitors());
}

/** Keeps what is typed, spaces included, so "Drop D" can be entered a key at a time. Display and print trim it. */
export function setSongTuning(layout: StagePacketLayout, songId: string, tuning: string): StagePacketLayout {
  const tunings = { ...layout.tunings };
  const typed = tuning.slice(0, 40);
  if (typed.trim()) tunings[songId] = typed;
  else delete tunings[songId];
  return { ...layout, tunings };
}

function clean(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function hasLyricDocControlChar(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

/** https lyric docs only. Control characters, credentials, and other schemes stay closed. */
export function openableLyricDocUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string" || hasLyricDocControlChar(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || !isStrictHttpsUrl(trimmed)) return null;
  return trimmed;
}

export function stageSongs(items: StagePacketItem[], tunings: Record<string, string>): StagePacketSong[] {
  let order = 0;
  return items.map((item) => {
    const itemType = item.itemType === "break" || item.itemType === "note" ? item.itemType : "song";
    if (itemType === "song") order += 1;
    const duration = item.song?.durationSeconds;
    const cue = [clean(item.song?.notes), clean(item.transitionNotes)].filter((part): part is string => part !== null).join("\n");
    return {
      id: item.id,
      itemType,
      order: itemType === "song" ? order : 0,
      title: (itemType === "song" ? clean(item.song?.title) : null) ?? clean(item.label) ?? (itemType === "song" ? "Song unavailable" : itemType),
      key: clean(item.song?.musicalKey),
      tuning: clean(tunings[item.id]),
      bpm: typeof item.song?.bpm === "number" && Number.isFinite(item.song.bpm) ? item.song.bpm : null,
      durationSeconds: Number.isInteger(duration) && (duration ?? 0) > 0 ? duration! : null,
      cue: cue || null,
      lyrics: item.song?.lyrics && item.song.lyrics.trim() ? item.song.lyrics : null,
      lyricsUrl: openableLyricDocUrl(item.song?.lyricsUrl)
    };
  });
}

export function stageRuntimeSummary(songs: StagePacketSong[]): SetlistSummary {
  return summarizeSetlist(songs.map((song) => ({
    id: song.id,
    itemType: song.itemType,
    label: song.title,
    song: song.itemType === "song" ? { title: song.title, durationSeconds: song.durationSeconds } : null
  })));
}

export function stageRuntimeLabel(summary: SetlistSummary) {
  const clock = formatSetlistDuration(summary.totalSongDurationSeconds);
  if (summary.timingStatus === "empty") return "Set runtime 0:00";
  if (summary.timingStatus === "timed") return `Set runtime ${clock}`;
  return `Set runtime ${clock} known · ${summary.unknownDurationSongCount} missing`;
}

function clampStageItemIndex(index: number, length: number) {
  if (length <= 0 || !Number.isFinite(index)) return 0;
  const truncated = Math.trunc(index);
  if (truncated < 0) return 0;
  if (truncated >= length) return length - 1;
  return truncated;
}

function recordedSongSeconds(duration: number | null) {
  if (typeof duration !== "number" || !Number.isInteger(duration) || duration <= 0) return null;
  return duration;
}

/** Spoken clock for time still ahead. Never returns a zero clock for an unknown duration. */
function formatRemainingDuration(totalSeconds: number) {
  const bounded = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(bounded / 3600);
  const minutes = Math.floor((bounded % 3600) / 60);
  const seconds = bounded % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

/**
 * Time left from `currentIndex` through the end of the set, including the item on screen.
 * Breaks are not songs. Durations that were never recorded stay out of the clock.
 * One song left reads "Final song · m:ss", or "Last song" when that duration is unknown.
 * An empty set, or a position with no songs left, is null.
 */
export function stageRuntimeRemaining(songs: readonly StagePacketSong[], currentIndex: number): string | null {
  if (!Array.isArray(songs) || songs.length === 0) return null;
  const index = clampStageItemIndex(currentIndex, songs.length);
  const remaining = songs.slice(index).filter((song) => song?.itemType === "song");
  if (!remaining.length) return null;
  let knownSeconds = 0;
  let unknownCount = 0;
  for (const song of remaining) {
    const seconds = recordedSongSeconds(song.durationSeconds);
    if (seconds == null) unknownCount += 1;
    else knownSeconds += seconds;
  }
  if (remaining.length === 1) {
    if (knownSeconds <= 0) return "Last song";
    return `Final song · ${formatSetlistDuration(knownSeconds)}`;
  }
  const countLabel = `${remaining.length} songs left`;
  if (knownSeconds <= 0) return `Remaining · ${countLabel}`;
  const clock = formatRemainingDuration(knownSeconds);
  return unknownCount > 0 ? `Remaining · ~${clock} · ${countLabel}` : `Remaining · ${clock} · ${countLabel}`;
}

export function formatMarkerLine(marker: StageMarker) {
  return `${marker.label} — ${marker.x}% across, ${marker.y}% from upstage`;
}

export function formatChannelLine(row: InputChannel) {
  const notes = row.notes.trim();
  return `Ch ${row.channel} — ${row.source} — ${row.micDi} — ${row.stand}${notes ? ` — ${notes}` : ""}`;
}

export function formatSongBlock(song: StagePacketSong) {
  if (song.itemType !== "song") return [song.title];
  const bits = [`${song.order}. ${song.title}`];
  if (song.key) bits.push(`Key ${song.key}`);
  if (song.tuning) bits.push(`Tuning ${song.tuning}`);
  if (song.bpm != null) bits.push(`${song.bpm} BPM`);
  bits.push(song.durationSeconds ? formatSetlistDuration(song.durationSeconds) : "duration missing");
  const lines = [bits.join(" — ")];
  if (song.cue) lines.push(`Cue: ${song.cue}`);
  if (song.lyrics) lines.push(`Lyrics: ${song.lyrics}`);
  return lines;
}

export function formatShowPacketText(input: { title: string; songs: StagePacketSong[]; layout: StagePacketLayout }) {
  const lines = [
    `SHOW PACKET — ${input.title}`,
    stageRuntimeLabel(stageRuntimeSummary(input.songs)),
    "",
    "SETLIST",
    ...input.songs.flatMap((song) => formatSongBlock(song)),
    "",
    "STAGE PLOT — Starter layout",
    ...input.layout.markers.map(formatMarkerLine),
    "",
    isStarterChannelList(input.layout.channels) ? "INPUT LIST — Starter template" : "INPUT LIST",
    ...input.layout.channels.map(formatChannelLine),
    "",
    isStarterMonitorList(input.layout.monitors) ? "MONITOR MIXES — Starter template" : "MONITOR MIXES",
    ...input.layout.monitors.map((mix) => `${mix.mix} — ${mix.who} — ${mix.notes.trim()}`),
    "",
    "Draft only. Nothing is sent."
  ];
  return lines.join("\n");
}
