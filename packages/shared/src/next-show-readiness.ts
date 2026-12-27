import { missingLyricsCount } from "./song-lyric-coverage";

/** Matches rehearsal overlap: a gig with no end occupies two hours from its start. */
const SHOW_DAY_DEFAULT_DURATION_MS = 2 * 60 * 60 * 1000;

function parsedInstant(value: string | null | undefined) {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/**
 * When a show is still happening. Recorded `endsAt` wins. Otherwise use a curfew
 * that is not earlier than the start. Manager chat, holds, and manual creates
 * often leave both unset, so those shows stay up for two hours after start.
 */
export function showDayEffectiveEndMs(event: { startsAt?: string | null; endsAt?: string | null; curfewAt?: string | null }) {
  const start = parsedInstant(event.startsAt);
  if (start == null) return null;
  const ends = parsedInstant(event.endsAt);
  if (ends != null) return ends;
  const curfew = parsedInstant(event.curfewAt);
  if (curfew != null && curfew >= start) return curfew;
  return start + SHOW_DAY_DEFAULT_DURATION_MS;
}

/** En dash. A failed or missing read, never a zero. */
export const READINESS_UNKNOWN = "-";

export const LYRICS_HREF = "/operations?tab=music";

export type ReadinessTone = "ready" | "attention" | "unknown";

export type ReadinessPill = {
  id: "setlist" | "lyrics" | "deal";
  label: string;
  ariaLabel: string;
  tone: ReadinessTone;
  href: string | null;
};

export type NextShowReadinessModel = {
  eventId: string;
  title: string;
  /** Recorded start of the show, so Home can name it however far away it is. */
  startsAt: string | null;
  timezone: string | null;
  venueName: string | null;
  setlistId: string | null;
  showDayHref: string;
  stageHref: string | null;
  pills: readonly [ReadinessPill, ReadinessPill, ReadinessPill];
};

export type ReadinessShow = {
  id: string;
  artistId: string;
  title?: string | null;
  startsAt: string;
  endsAt?: string | null;
  curfewAt?: string | null;
  status: string;
  timezone?: string | null;
  locationName?: string | null;
};

const CONFIRMED_DEAL = new Set(["accepted", "completed", "confirmed"]);
const INACTIVE_DEAL = new Set(["cancelled", "canceled", "declined"]);
const OPEN_DEAL_RANK: Record<string, number> = {
  negotiating: 4,
  proposed: 3,
  pending: 2,
  draft: 1
};
const OPEN_DEAL_LABEL: Record<string, string> = {
  negotiating: "Deal negotiating",
  proposed: "Deal proposed",
  pending: "Deal pending",
  draft: "Deal draft"
};

export function settledData<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

export function pickNextShowForReadiness<T extends ReadinessShow>(
  shows: readonly T[],
  artistId: string | null | undefined,
  now = new Date()
): T | null {
  if (!artistId) return null;
  const nowMs = now.getTime();
  const upcoming = shows.filter((show) => {
    if (show.artistId !== artistId) return false;
    if (show.status === "cancelled" || show.status === "completed") return false;
    if (!cleanId(show.id)) return false;
    const ends = showDayEffectiveEndMs(show);
    return ends != null && ends >= nowMs;
  }).sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt) || left.id.localeCompare(right.id));
  return upcoming.find((show) => show.status === "confirmed") ?? upcoming[0] ?? null;
}

export function showReadinessTiming(show: unknown): { endsAt: string | null; curfewAt: string | null } {
  if (!isRecord(show)) return { endsAt: null, curfewAt: null };
  return {
    endsAt: typeof show.endsAt === "string" ? show.endsAt : null,
    curfewAt: typeof show.curfewAt === "string" ? show.curfewAt : null
  };
}

/** Gigs that have already started. The picker keeps one only while its Show Day window is still open. */
export function inProgressReadinessShows(events: unknown, artistId: string, now = new Date()): ReadinessShow[] {
  if (!artistId || !Array.isArray(events)) return [];
  const nowMs = now.getTime();
  const shows: ReadinessShow[] = [];
  for (const row of events) {
    if (!isRecord(row)) continue;
    if (typeof row.type === "string" && row.type !== "gig") continue;
    const id = cleanId(row.id);
    if (!id || typeof row.startsAt !== "string") continue;
    const starts = Date.parse(row.startsAt);
    if (!Number.isFinite(starts) || starts >= nowMs) continue;
    const recordedArtist = typeof row.artistId === "string" && row.artistId.trim() ? row.artistId : artistId;
    shows.push({
      id,
      artistId: recordedArtist,
      title: typeof row.title === "string" ? row.title : "",
      startsAt: row.startsAt,
      status: typeof row.status === "string" ? row.status : "",
      ...showReadinessTiming(row)
    });
  }
  return shows;
}

export function showDayHref(eventId: string) {
  return `/show-day?eventId=${encodeURIComponent(eventId)}`;
}

export function stageModeHref(setlistId: string) {
  return `/setlists/${encodeURIComponent(setlistId)}/stage`;
}

export function buildNextShowReadiness(input: {
  show: { id: string; artistId: string; title?: string | null; startsAt?: string | null; timezone?: string | null; locationName?: string | null };
  event: unknown;
  songs: unknown;
  deals: unknown;
}): NextShowReadinessModel {
  const eventId = cleanId(input.show.id) ?? "";
  const artistId = cleanId(input.show.artistId) ?? "";
  const setlist = readSetlist(input.event, eventId, artistId);
  const bandSongs = readBandSongs(input.songs, artistId);
  const lyricSongs = lyricSource(setlist, bandSongs);
  const setlistId = setlist.state === "songs" || setlist.state === "unreadable" ? setlist.setlistId : null;
  return {
    eventId,
    title: showTitle(input.show.title),
    startsAt: typeof input.show.startsAt === "string" ? input.show.startsAt : null,
    timezone: typeof input.show.timezone === "string" ? input.show.timezone : null,
    venueName: typeof input.show.locationName === "string" && input.show.locationName.trim() ? input.show.locationName : null,
    setlistId,
    showDayHref: showDayHref(eventId),
    stageHref: setlistId ? stageModeHref(setlistId) : null,
    pills: [
      setlistPill(setlist),
      lyricsPill(lyricSongs),
      dealPill(input.deals, eventId, artistId)
    ]
  };
}

type LyricSong = { lyrics?: string | null; lyricsUrl?: string | null };

type SetlistRead =
  | { state: "unknown" }
  | { state: "none" }
  | { state: "unreadable"; setlistId: string }
  | { state: "songs"; setlistId: string; songs: LyricSong[] };

function lyricSource(setlist: SetlistRead, bandSongs: LyricSong[] | null): LyricSong[] | null {
  if (setlist.state === "unknown" || setlist.state === "unreadable") return null;
  if (setlist.state === "songs" && setlist.songs.length > 0) return setlist.songs;
  return bandSongs;
}

function setlistPill(setlist: SetlistRead): ReadinessPill {
  if (setlist.state === "unknown" || setlist.state === "unreadable") {
    return { id: "setlist", label: READINESS_UNKNOWN, ariaLabel: "Setlist status unavailable", tone: "unknown", href: null };
  }
  if (setlist.state === "none") {
    return { id: "setlist", label: "No setlist", ariaLabel: "No setlist", tone: "attention", href: null };
  }
  const count = setlist.songs.length;
  const label = count === 1 ? "1 song" : `${count} songs`;
  if (count === 0) {
    return { id: "setlist", label, ariaLabel: "Setlist has no songs", tone: "attention", href: null };
  }
  return { id: "setlist", label, ariaLabel: `Setlist, ${label}`, tone: "ready", href: null };
}

function lyricsPill(songs: LyricSong[] | null): ReadinessPill {
  if (!songs) {
    return { id: "lyrics", label: READINESS_UNKNOWN, ariaLabel: "Lyrics status unavailable", tone: "unknown", href: null };
  }
  const missing = missingLyricsCount(songs);
  if (missing === 0) {
    return { id: "lyrics", label: "Lyrics ready", ariaLabel: "Lyrics ready", tone: "ready", href: null };
  }
  const label = `${missing} missing lyrics`;
  return { id: "lyrics", label, ariaLabel: label, tone: "attention", href: LYRICS_HREF };
}

function dealPill(deals: unknown, eventId: string, artistId: string): ReadinessPill {
  const rows = dealRows(deals, eventId, artistId);
  if (!rows) {
    return { id: "deal", label: READINESS_UNKNOWN, ariaLabel: "Deal status unavailable", tone: "unknown", href: null };
  }
  let bestOpen = 0;
  let openLabel = "";
  for (const status of rows) {
    if (CONFIRMED_DEAL.has(status)) {
      return { id: "deal", label: "Deal confirmed", ariaLabel: "Deal confirmed", tone: "ready", href: null };
    }
    const rank = OPEN_DEAL_RANK[status] ?? 0;
    if (rank > bestOpen) {
      bestOpen = rank;
      openLabel = OPEN_DEAL_LABEL[status] ?? "";
    }
  }
  if (openLabel) {
    return { id: "deal", label: openLabel, ariaLabel: openLabel, tone: "attention", href: null };
  }
  return { id: "deal", label: "No active deal", ariaLabel: "No active deal", tone: "attention", href: null };
}

function dealRows(deals: unknown, eventId: string, artistId: string): string[] | null {
  if (!Array.isArray(deals)) return null;
  const statuses: string[] = [];
  for (const deal of deals) {
    if (!isRecord(deal)) continue;
    if (!sameArtist(deal.artistId, artistId)) continue;
    const event = isRecord(deal.event) ? deal.event : null;
    if (event && !sameArtist(event.artistId, artistId)) continue;
    const linked = cleanId(deal.eventId) ?? (event ? cleanId(event.id) : null);
    if (linked !== eventId) continue;
    const status = normalizeStatus(deal.status);
    if (!status || INACTIVE_DEAL.has(status)) {
      statuses.push(status || "inactive");
      continue;
    }
    statuses.push(status);
  }
  return statuses;
}

function readBandSongs(songs: unknown, artistId: string): LyricSong[] | null {
  if (!Array.isArray(songs)) return null;
  const active: LyricSong[] = [];
  for (const song of songs) {
    if (!isRecord(song) || song.active === false) continue;
    if (!sameArtist(song.artistId, artistId)) continue;
    active.push({
      lyrics: typeof song.lyrics === "string" ? song.lyrics : null,
      lyricsUrl: typeof song.lyricsUrl === "string" ? song.lyricsUrl : null
    });
  }
  return active;
}

function readSetlist(event: unknown, eventId: string, artistId: string): SetlistRead {
  if (!isRecord(event)) return { state: "unknown" };
  if (cleanId(event.id) && cleanId(event.id) !== eventId) return { state: "unknown" };
  if (!sameArtist(event.artistId, artistId)) return { state: "unknown" };
  const nested = isRecord(event.setlist) ? event.setlist : null;
  if (nested && !sameArtist(nested.artistId, artistId)) return { state: "unknown" };
  const fromEvent = cleanId(event.setlistId);
  const fromSet = nested ? cleanId(nested.id) : null;
  if (fromEvent && fromSet && fromEvent !== fromSet) return { state: "unknown" };
  const setlistId = fromSet ?? fromEvent;
  if (!setlistId) return { state: "none" };
  if (!nested || !Array.isArray(nested.items)) return { state: "unreadable", setlistId };
  return { state: "songs", setlistId, songs: setlistSongs(nested.items, artistId) };
}

function setlistSongs(items: readonly unknown[], artistId: string): LyricSong[] {
  const songs: LyricSong[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const itemType = typeof item.itemType === "string" ? item.itemType : "";
    if (itemType === "break" || itemType === "note") continue;
    if (itemType && itemType !== "song") continue;
    if (!itemType && !isRecord(item.song)) continue;
    const song = isRecord(item.song) ? item.song : null;
    if (song && !sameArtist(song.artistId, artistId)) continue;
    songs.push({
      lyrics: song && typeof song.lyrics === "string" ? song.lyrics : null,
      lyricsUrl: song && typeof song.lyricsUrl === "string" ? song.lyricsUrl : null
    });
  }
  return songs;
}

function sameArtist(value: unknown, artistId: string) {
  if (typeof value !== "string" || !value.trim()) return true;
  return value === artistId;
}

function normalizeStatus(value: unknown) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replaceAll("_", " ").replace(/\s+/g, " ");
}

function showTitle(value: string | null | undefined) {
  if (typeof value !== "string") return "";
  let cleaned = "";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    cleaned += code <= 31 || code === 127 ? " " : value.charAt(index);
  }
  const collapsed = cleaned.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!collapsed || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(collapsed)) return "";
  return collapsed;
}

function cleanId(value: unknown) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) return null;
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index);
    if (code <= 31 || code === 127) return null;
  }
  return trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
