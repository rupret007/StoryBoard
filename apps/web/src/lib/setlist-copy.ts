import { formatSetlistDuration, summarizeSetlist } from "@storyboard/shared";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const TOKEN = /\b(?:sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|Bearer\s+\S{8,})/i;
const PHONE = /(?:\+?\d{1,3}[\s.-])?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{10,}\b/;
const BIDI = new Set([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);

export type SetlistCopySong = {
  title?: string | null;
  musicalKey?: string | null;
  bpm?: number | null;
  durationSeconds?: number | null;
};

export type SetlistCopyItem = {
  itemType?: string | null;
  label?: string | null;
  song?: SetlistCopySong | null;
};

/** Name and running-order rows already on screen. No ids, notes, lyrics, or people. */
export type SetlistCopyInput = {
  name?: string | null;
  items?: readonly SetlistCopyItem[] | null;
};

function isControl(code: number) {
  return code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

function leaks(value: string) {
  return EMAIL.test(value) || TOKEN.test(value) || PHONE.test(value) || /mailto:|sms:/i.test(value);
}

/** C0/C1/CR/LF become spaces, matching show-calendar field cleaning. Bidi marks are dropped. */
function cleanCopyField(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value) return null;
  let cleaned = "";
  let packed = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (isControl(code)) {
      cleaned += " ";
      continue;
    }
    if (BIDI.has(code)) continue;
    cleaned += char;
    packed += char;
  }
  const text = cleaned.replace(/\s+/g, " ").trim();
  if (!text || leaks(text) || leaks(packed)) return null;
  return text;
}

function recordedSeconds(duration: number | null | undefined) {
  if (typeof duration !== "number" || !Number.isInteger(duration) || duration <= 0) return null;
  return duration;
}

function songLine(order: number, item: SetlistCopyItem) {
  const title = cleanCopyField(item.song?.title) ?? cleanCopyField(item.label) ?? "Song";
  const meta: string[] = [];
  const key = cleanCopyField(item.song?.musicalKey);
  if (key) meta.push(key);
  const bpm = item.song?.bpm;
  if (typeof bpm === "number" && Number.isInteger(bpm) && bpm >= 20 && bpm <= 400) meta.push(`${bpm} BPM`);
  const seconds = recordedSeconds(item.song?.durationSeconds);
  if (seconds != null) meta.push(formatSetlistDuration(seconds));
  return meta.length ? `${order}. ${title} — ${meta.join(" · ")}` : `${order}. ${title}`;
}

function markerLine(item: SetlistCopyItem) {
  const kind = item.itemType === "note" ? "Note" : "Break";
  const fallback = item.itemType === "note" ? "Note" : "Set break";
  const label = cleanCopyField(item.label) ?? fallback;
  return `— ${kind}: ${label} —`;
}

function totalLine(items: readonly SetlistCopyItem[]) {
  const counted = items.filter((item) => {
    const itemType = item?.itemType;
    return itemType == null || itemType === "song" || itemType === "break" || itemType === "note";
  });
  const summary = summarizeSetlist(counted.map((item, index) => {
    const itemType = item?.itemType === "break" || item?.itemType === "note" ? item.itemType : "song";
    return {
      id: String(index),
      itemType,
      song: itemType === "song" ? { durationSeconds: recordedSeconds(item?.song?.durationSeconds) } : null
    };
  }));
  if (summary.songCount === 0) return "No songs";
  if (summary.knownDurationSongCount === 0) {
    return `Total runtime not recorded · ${summary.songCount} song${summary.songCount === 1 ? "" : "s"}`;
  }
  const clock = formatSetlistDuration(summary.totalSongDurationSeconds);
  if (summary.unknownDurationSongCount === 0) return `Total runtime ${clock}`;
  const missing = summary.unknownDurationSongCount;
  return `Total runtime ${clock} known · ${missing} duration${missing === 1 ? "" : "s"} missing`;
}

/** Plain text for the device clipboard. Recorded setlist rows only. Nothing is sent. */
export function formatSetlistCopyText(setlist: SetlistCopyInput | null | undefined) {
  const name = cleanCopyField(setlist?.name) ?? "Setlist";
  const items = Array.isArray(setlist?.items) ? setlist.items.filter((item) => item && typeof item === "object") : [];
  const lines = [name, ""];
  let songOrder = 0;
  for (const item of items) {
    if (item.itemType === "break" || item.itemType === "note") {
      lines.push(markerLine(item));
      continue;
    }
    if (item.itemType != null && item.itemType !== "song") continue;
    songOrder += 1;
    lines.push(songLine(songOrder, item));
  }
  lines.push("");
  lines.push(totalLine(items));
  return lines.join("\n");
}
