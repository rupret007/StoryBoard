import { isValidIanaTimeZone } from "@storyboard/shared";
import type { BandEventStatus, BandEventType } from "../generated/prisma/enums";

/**
 * RFC 5545 text escaping and 75-octet line folding follow the approach in
 * blindpassasjer/gigboy `server/lib/ics.ts` (Apache-2.0). StoryBoard owns the
 * feed rules: date-only shows stay `VALUE=DATE` on the stored UTC calendar
 * day, timed shows are converted to UTC instants, and deal terms stay out.
 */

export type CalendarFeedVenue = {
  name: string;
  city: string;
  addressLine?: string | null;
  region?: string | null;
};

export type CalendarFeedEvent = {
  id: string;
  type: BandEventType;
  status: BandEventStatus;
  title: string;
  startsAt: Date | null;
  allDay?: boolean;
  endsAt: Date | null;
  timezone?: string | null;
  updatedAt: Date;
  locationName: string | null;
  address?: string | null;
  loadInAt?: Date | null;
  doorsAt?: Date | null;
  setAt?: Date | null;
  curfewAt?: Date | null;
  venue: CalendarFeedVenue | null;
};

const statuses: Record<BandEventStatus, string> = {
  draft: "TENTATIVE", hold: "TENTATIVE", confirmed: "CONFIRMED",
  completed: "CONFIRMED", cancelled: "CANCELLED"
};

const scheduleFields = [
  ["loadInAt", "Load-in"],
  ["doorsAt", "Doors"],
  ["setAt", "Set time"],
  ["curfewAt", "Curfew"]
] as const;

function escapeText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/[,;]/g, "\\$&")
    // eslint-disable-next-line no-control-regex -- RFC 5545 excludes control characters other than tabs.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function fold(line: string): string {
  let folded = "";
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      folded += "\r\n ";
      bytes = 1;
    }
    folded += char;
    bytes += size;
  }
  return folded;
}

const utc = (instant: Date) => instant.toISOString().replace(/[-:]|\.\d{3}/g, "");

/** Date markers are UTC calendar days. Converting them through a US zone would show the previous day. */
const calendarDay = (instant: Date) => utc(instant).slice(0, 8);

function zoneOf(timezone: string | null | undefined): string | null {
  const zone = timezone?.trim() ?? "";
  return zone && isValidIanaTimeZone(zone) ? zone : null;
}

function formatWhen(instant: Date, zone: string | null): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone ?? "UTC",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short"
  }).format(instant);
}

function unique(parts: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(part);
  }
  return result;
}

/** Street addresses belong on gigs. Rehearsals and other events keep a linked venue's name and city only. */
function streetAddress(event: CalendarFeedEvent): string {
  if (event.type !== "gig") return "";
  return event.address?.trim() || event.venue?.addressLine?.trim() || "";
}

function place(event: CalendarFeedEvent): string | null {
  const address = streetAddress(event);
  if (event.venue) {
    const parts = unique([event.venue.name.trim(), address, event.venue.city.trim(), event.venue.region?.trim() ?? ""].filter(Boolean));
    return parts.length ? parts.join(", ") : null;
  }
  // A typed place is free text and often someone's home, so only gigs publish it.
  if (event.type !== "gig") return null;
  const parts = unique([event.locationName?.trim() ?? "", address].filter(Boolean));
  return parts.length ? parts.join(", ") : null;
}

function scheduleText(event: CalendarFeedEvent): string | null {
  const zone = zoneOf(event.timezone);
  const lines: string[] = [];
  for (const [key, label] of scheduleFields) {
    const value = event[key];
    if (!(value instanceof Date) || Number.isNaN(+value)) continue;
    lines.push(`${label}: ${formatWhen(value, zone)}`);
  }
  if (!lines.length) return null;
  lines.unshift(zone ? `Times are in ${zone}.` : "Times are in UTC.");
  return lines.join("\n");
}

export function renderCalendar(artistName: string, events: CalendarFeedEvent[]): string {
  const lines = [
    "BEGIN:VCALENDAR", "PRODID:-//StoryBoard//Band Calendar//EN", "VERSION:2.0",
    "CALSCALE:GREGORIAN", `X-WR-CALNAME:${escapeText(artistName)} (StoryBoard)`
  ];
  for (const event of events) {
    if (!event.startsAt || Number.isNaN(+event.startsAt)) continue;
    const end = event.endsAt && !Number.isNaN(+event.endsAt) ? event.endsAt : new Date(+event.startsAt + 7_200_000);
    const timeLines = event.allDay
      ? [`DTSTART;VALUE=DATE:${calendarDay(event.startsAt)}`, `DTEND;VALUE=DATE:${calendarDay(new Date(+event.startsAt + 86_400_000))}`]
      : [`DTSTART:${utc(event.startsAt)}`, `DTEND:${utc(end)}`];
    const type = event.type.charAt(0).toUpperCase() + event.type.slice(1);
    const location = place(event);
    const description = scheduleText(event);
    lines.push(
      "BEGIN:VEVENT", `UID:${escapeText(event.id)}@storyboard`, `DTSTAMP:${utc(event.updatedAt)}`,
      ...timeLines, `SUMMARY:${escapeText(event.title.trim().toLowerCase() === event.type ? type : `${event.title} (${type})`)}`
    );
    if (location) lines.push(`LOCATION:${escapeText(location)}`);
    if (description) lines.push(`DESCRIPTION:${escapeText(description)}`);
    lines.push(`STATUS:${statuses[event.status]}`);
    if (event.status === "hold") lines.push("TRANSP:TRANSPARENT");
    lines.push("END:VEVENT");
  }
  return [...lines, "END:VCALENDAR", ""].map(fold).join("\r\n");
}
