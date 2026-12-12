import { resolveStageModeUrl, showDayEffectiveEndMs } from "@/lib/band-manager-view";

/**
 * One Show Day event as a downloadable RFC 5545 calendar file.
 * Venue text is escaped and cannot add properties. Nothing is sent.
 */
export type ShowCalendarEvent = {
  id: string;
  title?: string | null;
  bandName?: string | null;
  startsAt?: string | Date | null;
  endsAt?: string | Date | null;
  curfewAt?: string | Date | null;
  timezone?: string | null;
  loadInAt?: string | Date | null;
  doorsAt?: string | Date | null;
  setAt?: string | Date | null;
  stagePath?: string | null;
  /** Browser origin only. Never a request Host header. */
  appOrigin?: string | null;
  venueName?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
};

export type VenueDirectionsInput = {
  venueName?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
};

const FALLBACK_ZONE = "America/Chicago";
const FALLBACK_FILENAME = "storyboard-show.ics";
const SCHEDULE_FIELDS = [
  ["Load-in", "loadInAt"],
  ["Doors", "doorsAt"],
  ["Set", "setAt"],
  ["Curfew", "curfewAt"]
] as const;

function parseInstant(value: string | Date | null | undefined): Date | null {
  if (value instanceof Date || Object.prototype.toString.call(value) === "[object Date]") {
    const time = (value as Date).getTime();
    return Number.isFinite(time) ? new Date(time) : null;
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time) : null;
}

/** C0, DEL, and C1 cannot become new calendar lines or a forged property. */
function cleanField(value: string | null | undefined): string {
  if (!value) return "";
  let cleaned = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      cleaned += " ";
      continue;
    }
    cleaned += char;
  }
  return cleaned.replace(/\s+/g, " ").trim();
}

function escapeIcsText(value: string): string {
  let escaped = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x5c) {
      escaped += "\\\\";
      continue;
    }
    if (code === 0x0a || code === 0x0d) {
      escaped += "\\n";
      continue;
    }
    if (code === 0x3b) {
      escaped += "\\;";
      continue;
    }
    if (code === 0x2c) {
      escaped += "\\,";
      continue;
    }
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    escaped += char;
  }
  return escaped;
}

function utf8Size(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code <= 0x7f) return 1;
  if (code <= 0x7ff) return 2;
  if (code <= 0xffff) return 3;
  return 4;
}

function foldIcsLine(line: string): string {
  let folded = "";
  let bytes = 0;
  for (const char of line) {
    const size = utf8Size(char);
    if (bytes > 0 && bytes + size > 75) {
      folded += "\r\n ";
      bytes = 1;
    }
    folded += char;
    bytes += size;
  }
  return folded;
}

function formatUtc(instant: Date): string {
  const year = String(instant.getUTCFullYear()).padStart(4, "0");
  const month = String(instant.getUTCMonth() + 1).padStart(2, "0");
  const day = String(instant.getUTCDate()).padStart(2, "0");
  const hour = String(instant.getUTCHours()).padStart(2, "0");
  const minute = String(instant.getUTCMinutes()).padStart(2, "0");
  const second = String(instant.getUTCSeconds()).padStart(2, "0");
  return `${year}${month}${day}T${hour}${minute}${second}Z`;
}

function scheduleZone(timezone: string | null | undefined): string {
  const zone = timezone?.trim() ?? "";
  if (!zone) return FALLBACK_ZONE;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return FALLBACK_ZONE;
  }
}

function formatScheduleInstant(value: string | Date | null | undefined, zone: string): string | null {
  const instant = parseInstant(value);
  if (!instant) return null;
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(instant);
  return formatted.replace(/\u202f/g, " ").replace(/\u00a0/g, " ");
}

function fallbackUidSlug(value: string): string {
  let high = 0x811c9dc5;
  let low = 0x01000193;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    high ^= code;
    high = Math.imul(high, 0x01000193);
    low ^= code + index;
    low = Math.imul(low, 0x01000193);
  }
  const hex = (part: number) => (part >>> 0).toString(16).padStart(8, "0");
  return `h${hex(high)}${hex(low)}`;
}

function uidPart(id: string): string {
  let kept = "";
  for (const char of id) {
    if (/^[A-Za-z0-9._-]$/.test(char)) kept += char;
  }
  if (kept) return kept.slice(0, 200);
  return fallbackUidSlug(id);
}

function summaryText(bandName: string | null | undefined, title: string | null | undefined): string {
  const band = cleanField(bandName);
  const show = cleanField(title);
  if (band && show) return `${band}: ${show}`;
  return show || band || "Show";
}

function placeParts(venue: VenueDirectionsInput): string[] {
  const parts = [venue.venueName, venue.address, venue.city, venue.state].map((part) => cleanField(part));
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (!part) continue;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(part);
  }
  return unique;
}

function descriptionText(event: ShowCalendarEvent, zone: string): string {
  const lines = [`Times are in ${zone}.`];
  for (const [label, key] of SCHEDULE_FIELDS) {
    const when = formatScheduleInstant(event[key], zone);
    if (when) lines.push(`${label}: ${when}`);
  }
  const stage = resolveStageModeUrl(event.stagePath, event.appOrigin);
  if (stage) lines.push(`Stage mode: ${stage}`);
  if (lines.length === 1) return "";
  return lines.join("\n");
}

function filenameSlug(title: string): string {
  const ascii = cleanField(title).normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  return ascii.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "");
}

/** Google Maps search built only from recorded venue fields. Returns null when those fields are empty. */
export function buildVenueDirectionsUrl(venue: VenueDirectionsInput): string | null {
  const query = placeParts(venue).join(", ");
  if (!query) return null;
  return `https://maps.google.com/?q=${encodeURIComponent(query)}`;
}

/** `YYYY-MM-DD-<slug>.ics` in the show zone, or `storyboard-show.ics` when that would not be safe ASCII. */
export function showCalendarFilename(event: Pick<ShowCalendarEvent, "title" | "startsAt" | "timezone">): string {
  const start = parseInstant(event.startsAt);
  if (!start) return FALLBACK_FILENAME;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: scheduleZone(event.timezone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(start);
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const day = `${read("year")}-${read("month")}-${read("day")}`;
  const slug = filenameSlug(event.title ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !slug) return FALLBACK_FILENAME;
  const name = `${day}-${slug}.ics`;
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.ics$/.test(name) ? name : FALLBACK_FILENAME;
}

/**
 * RFC 5545 VCALENDAR for one show. `null` when the start is missing or invalid
 * so the download control can stay hidden. `now` is the DTSTAMP.
 */
export function buildShowCalendarIcs(event: ShowCalendarEvent, now: Date = new Date()): string | null {
  const start = parseInstant(event.startsAt);
  if (!start) return null;
  const ends = parseInstant(event.endsAt);
  // An end before the start is not a real DTEND. Skip it the same way a too-early curfew is skipped.
  const recordedEnd = ends != null && ends.getTime() >= start.getTime() ? ends.toISOString() : null;
  const endMs = showDayEffectiveEndMs({
    startsAt: start.toISOString(),
    endsAt: recordedEnd,
    curfewAt: parseInstant(event.curfewAt)?.toISOString() ?? null
  });
  if (endMs == null) return null;
  const zone = scheduleZone(event.timezone);
  const stamp = parseInstant(now) ?? new Date(0);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//StoryBoard//Show Day//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:storyboard-event-${uidPart(event.id || "")}@storyboard.local`,
    `DTSTAMP:${formatUtc(stamp)}`,
    `DTSTART:${formatUtc(start)}`,
    `DTEND:${formatUtc(new Date(endMs))}`,
    `SUMMARY:${escapeIcsText(summaryText(event.bandName, event.title))}`
  ];
  const location = placeParts(event).join(", ");
  if (location) lines.push(`LOCATION:${escapeIcsText(location)}`);
  const description = descriptionText(event, zone);
  if (description) lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
  lines.push("END:VEVENT", "END:VCALENDAR");
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}
