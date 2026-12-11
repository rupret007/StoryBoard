import { formatSetlistDuration, summarizeSetlist, type SetlistSummary } from "@storyboard/shared";

export const stageTapStyle = { minHeight: 44, minWidth: 44 } as const;

export const STAGE_PACKET_STORAGE_PREFIX = "storyboard.stage.showPacket.";

export function stagePacketStorageKey(setlistId: string) {
  return `${STAGE_PACKET_STORAGE_PREFIX}${setlistId}`;
}

export type StageMarkerId = "drums" | "bass" | "guitar-l" | "guitar-r" | "keys" | "lead-vox" | "monitors";

export type StageMarker = { id: StageMarkerId; label: string; x: number; y: number };

export type InputChannel = { channel: number; source: string; micDi: string; stand: string; notes: string };

export type MonitorMix = { mix: string; who: string; notes: string };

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

const CHANNEL_DEFAULTS: readonly InputChannel[] = [
  { channel: 1, source: "Kick", micDi: "Beta 52", stand: "Short boom", notes: "" },
  { channel: 2, source: "Snare", micDi: "SM57", stand: "Clip", notes: "" },
  { channel: 3, source: "Hat", micDi: "SM81", stand: "Short boom", notes: "" },
  { channel: 4, source: "Rack tom", micDi: "e604", stand: "Clip", notes: "" },
  { channel: 5, source: "Floor tom", micDi: "e604", stand: "Clip", notes: "" },
  { channel: 6, source: "OH L", micDi: "SM81", stand: "Tall boom", notes: "" },
  { channel: 7, source: "OH R", micDi: "SM81", stand: "Tall boom", notes: "" },
  { channel: 8, source: "Bass", micDi: "DI", stand: "—", notes: "XLR from pedalboard" },
  { channel: 9, source: "Guitar L", micDi: "SM57", stand: "Short boom", notes: "Amp mic" },
  { channel: 10, source: "Guitar R", micDi: "SM57", stand: "Short boom", notes: "Amp mic" },
  { channel: 11, source: "Keys L", micDi: "DI", stand: "—", notes: "Stereo left" },
  { channel: 12, source: "Keys R", micDi: "DI", stand: "—", notes: "Stereo right" },
  { channel: 13, source: "Lead vox", micDi: "SM58", stand: "Tall boom", notes: "" },
  { channel: 14, source: "BV Guitar L", micDi: "SM58", stand: "Tall boom", notes: "" },
  { channel: 15, source: "BV Bass", micDi: "SM58", stand: "Tall boom", notes: "" }
];

const MONITOR_DEFAULTS: readonly MonitorMix[] = [
  { mix: "Mix 1", who: "Lead vox", notes: "Vocal, kick, guitar" },
  { mix: "Mix 2", who: "Guitar L", notes: "Guitar, kick, vocal" },
  { mix: "Mix 3", who: "Guitar R", notes: "Guitar, kick, vocal" },
  { mix: "Mix 4", who: "Bass", notes: "Bass, kick, vocal" },
  { mix: "Mix 5", who: "Drums", notes: "Kick, snare, vocal" }
];

function copyMarkers() {
  return MARKER_DEFAULTS.map((marker) => ({ ...marker }));
}

function copyChannels() {
  return CHANNEL_DEFAULTS.map((row) => ({ ...row }));
}

function copyMonitors() {
  return MONITOR_DEFAULTS.map((mix) => ({ ...mix }));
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

function sanitizeNotes(value: unknown, key: (row: { notes: string }) => string) {
  const notes = new Map<string, string>();
  if (!Array.isArray(value)) return notes;
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || typeof (entry as { notes?: unknown }).notes !== "string") continue;
    notes.set(key(entry as { notes: string }), (entry as { notes: string }).notes.slice(0, 240));
  }
  return notes;
}

function sanitizeChannels(value: unknown, defaults: InputChannel[]) {
  const notes = sanitizeNotes(value, (row) => String((row as { channel?: unknown }).channel ?? ""));
  return defaults.map((row) => ({ ...row, notes: notes.get(String(row.channel)) ?? row.notes }));
}

function sanitizeMonitors(value: unknown, defaults: MonitorMix[]) {
  const notes = sanitizeNotes(value, (row) => String((row as { mix?: unknown }).mix ?? ""));
  return defaults.map((row) => ({ ...row, notes: notes.get(row.mix) ?? row.notes }));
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
    channels: sanitizeChannels(record.channels, base.channels),
    monitors: sanitizeMonitors(record.monitors, base.monitors),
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

export function setSongTuning(layout: StagePacketLayout, songId: string, tuning: string): StagePacketLayout {
  const tunings = { ...layout.tunings };
  const cleaned = tuning.trim().slice(0, 40);
  if (cleaned) tunings[songId] = cleaned;
  else delete tunings[songId];
  return { ...layout, tunings };
}

function clean(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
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
      lyrics: item.song?.lyrics && item.song.lyrics.trim() ? item.song.lyrics : null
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
    "STAGE PLOT",
    ...input.layout.markers.map(formatMarkerLine),
    "",
    "INPUT LIST",
    ...input.layout.channels.map(formatChannelLine),
    "",
    "MONITOR MIXES",
    ...input.layout.monitors.map((mix) => `${mix.mix} — ${mix.who} — ${mix.notes.trim()}`),
    "",
    "Draft only. Nothing is sent."
  ];
  return lines.join("\n");
}
