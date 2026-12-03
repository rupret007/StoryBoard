// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
import { venueDayMs, type ProgrammingWindow } from "./venue-season";

export function suggestNextContact({ lastContactedAt, stage, window, cadenceDays = 30, now }: {
  lastContactedAt: Date | null;
  stage?: string | null;
  window: ProgrammingWindow;
  cadenceDays?: number;
  now: Date;
}): Date | null {
  if (["confirmed", "closed", "played", "declined", "do-not-contact"].includes(stage ?? "")) return null;
  const cadence = lastContactedAt ? lastContactedAt.getTime() + cadenceDays * venueDayMs : Infinity;
  const season = window.state === "opens_soon" || window.state === "open_now"
    ? now.getTime() + 7 * venueDayMs : Infinity;
  const suggestion = Math.min(cadence, season);
  return Number.isFinite(suggestion) ? new Date(suggestion) : null;
}
