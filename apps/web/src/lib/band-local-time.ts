/** Band-local dates. Central is the fallback when a show has no usable IANA zone. */
export const BAND_SHOW_TIME_ZONE = "America/Chicago";

export function safeTimeZone(timeZone: string | null | undefined, fallback = BAND_SHOW_TIME_ZONE) {
  const zone = timeZone?.trim() || fallback;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return fallback;
  }
}

function instantOf(value: string | Date | null | undefined) {
  if (value == null || value === "") return null;
  const instant = value instanceof Date ? value : new Date(value);
  return Number.isFinite(instant.getTime()) ? instant : null;
}

export function formatBandLocalDate(value: string | Date | null | undefined, timeZone?: string | null) {
  const instant = instantOf(value);
  if (!instant) return "Date unavailable";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: safeTimeZone(timeZone)
  }).format(instant);
}

export function formatBandLocalDateTime(value: string | Date | null | undefined, timeZone?: string | null) {
  const instant = instantOf(value);
  if (!instant) return "Date unavailable";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: safeTimeZone(timeZone)
  }).format(instant);
}

type ShowZoneEvent = {
  type?: string | null;
  status?: string | null;
  startsAt?: string | null;
  timezone?: string | null;
};

/** Timezone of the next confirmed gig, otherwise Central. */
export function nextBandShowTimeZone(events: readonly ShowZoneEvent[] | null | undefined, now: Date) {
  const upcoming = (events ?? [])
    .filter((event) => event?.type === "gig" && event.status === "confirmed" && event.startsAt && Number.isFinite(Date.parse(event.startsAt)) && Date.parse(event.startsAt) >= now.getTime())
    .sort((a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!) || String(a.timezone ?? "").localeCompare(String(b.timezone ?? "")));
  return safeTimeZone(upcoming[0]?.timezone);
}
