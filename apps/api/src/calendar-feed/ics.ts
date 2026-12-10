import type { BandEventStatus, BandEventType } from "../generated/prisma/enums";

type FeedEvent = {
  id: string;
  type: BandEventType;
  status: BandEventStatus;
  title: string;
  startsAt: Date | null;
  allDay?: boolean;
  endsAt: Date | null;
  updatedAt: Date;
  locationName: string | null;
  venue: { name: string; city: string } | null;
};

const statuses: Record<BandEventStatus, string> = {
  draft: "TENTATIVE", hold: "TENTATIVE", confirmed: "CONFIRMED",
  completed: "CONFIRMED", cancelled: "CANCELLED"
};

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
const day = (instant: Date) => utc(instant).slice(0, 8);

export function renderCalendar(artistName: string, events: FeedEvent[]): string {
  const lines = [
    "BEGIN:VCALENDAR", "PRODID:-//StoryBoard//Band Calendar//EN", "VERSION:2.0",
    "CALSCALE:GREGORIAN", `X-WR-CALNAME:${escapeText(artistName)} (StoryBoard)`
  ];
  for (const event of events) {
    if (!event.startsAt) continue;
    const timeLines = event.allDay
      ? [`DTSTART;VALUE=DATE:${day(event.startsAt)}`, `DTEND;VALUE=DATE:${day(new Date(+event.startsAt + 86_400_000))}`]
      : [`DTSTART:${utc(event.startsAt)}`, `DTEND:${utc(event.endsAt ?? new Date(+event.startsAt + 7_200_000))}`];
    const type = event.type.charAt(0).toUpperCase() + event.type.slice(1);
    const location = event.venue
      ? [event.venue.name, event.venue.city].filter(Boolean).join(", ")
      : event.locationName;
    lines.push(
      "BEGIN:VEVENT", `UID:${escapeText(event.id)}@storyboard`, `DTSTAMP:${utc(event.updatedAt)}`,
      ...timeLines, `SUMMARY:${escapeText(event.title.trim().toLowerCase() === event.type ? type : `${event.title} (${type})`)}`
    );
    if (location) lines.push(`LOCATION:${escapeText(location)}`);
    lines.push(`STATUS:${statuses[event.status]}`);
    if (event.status === "hold") lines.push("TRANSP:TRANSPARENT");
    lines.push("END:VEVENT");
  }
  return [...lines, "END:VCALENDAR", ""].map(fold).join("\r\n");
}
