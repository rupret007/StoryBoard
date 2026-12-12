import { isStrictHttpsUrl } from "@storyboard/shared";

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

export type LyricBadge = "Lyrics" | "Lyric doc" | "No lyrics";

export function songLyricCoverage(song: { lyrics?: string | null; lyricsUrl?: string | null }): {
  hasLyrics: boolean;
  hasDoc: boolean;
  badges: LyricBadge[];
} {
  const hasLyrics = Boolean(song.lyrics?.trim());
  const hasDoc = openableLyricDocUrl(song.lyricsUrl) !== null;
  const badges: LyricBadge[] = [];
  if (hasLyrics) badges.push("Lyrics");
  if (hasDoc) badges.push("Lyric doc");
  if (!badges.length) badges.push("No lyrics");
  return { hasLyrics, hasDoc, badges };
}

export function missingLyricsCount(songs: readonly { lyrics?: string | null; lyricsUrl?: string | null }[]) {
  return songs.filter((song) => {
    const coverage = songLyricCoverage(song);
    return !coverage.hasLyrics && !coverage.hasDoc;
  }).length;
}

export function missingLyricsLabel(count: number): string | null {
  if (!Number.isInteger(count) || count <= 0) return null;
  if (count === 1) return "1 song has no lyrics";
  return `${count} songs have no lyrics`;
}
