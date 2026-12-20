import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PageHeader } from "@storyboard/ui";
import { isValidIanaTimeZone, sampleRecordReason } from "@storyboard/shared";
import { SampleDataBadge } from "@/components/provenance-badge";
import { serverApiFetch, serverBandAccess, serverBandZone } from "@/lib/api-server";
import { calendarMonthRange, calendarMonthWeeks, calendarToday, groupCalendarEvents, isCalendarMonth, shiftCalendarMonth } from "@/lib/calendar";
import type { BandEvent, Venue } from "@/lib/types";
import { CalendarFeedCard, type FeedStatus } from "./calendar-feed-card";

type View = "month" | "agenda";
type CalendarEvent = Pick<BandEvent, "id" | "title" | "type" | "status"> & {
  startsAt: string;
  endsAt: string | null;
  timezone: string | null;
  localDate: string;
  venue: Pick<Venue, "name"> & { city: string | null } | null;
};

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const fullDate = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" });
const monthLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const typeTones: Record<string, string> = {
  gig: "border-blue-400 bg-blue-500/15",
  rehearsal: "border-emerald-400 bg-emerald-500/15",
  studio: "border-violet-400 bg-violet-500/15",
  release: "border-pink-400 bg-pink-500/15",
  promotion: "border-amber-400 bg-amber-500/15",
  travel: "border-cyan-400 bg-cyan-500/15",
  meeting: "border-slate-400 bg-slate-500/15"
};

function eventTime(event: CalendarEvent, withZone = false) {
  const zone = event.timezone?.trim();
  const timeZone = zone && isValidIanaTimeZone(zone) ? zone : "UTC";
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric", minute: "2-digit", timeZone, ...(withZone ? { timeZoneName: "short" } : {})
  }).format(new Date(event.startsAt));
}

function calendarHref(view: View, month: string) {
  return `/calendar?view=${view}&month=${month}`;
}

function eventHref(event: CalendarEvent) {
  return `/operations/events/${encodeURIComponent(event.id)}`;
}

function MonthGrid({ month, label, today, groups }: {
  month: string;
  label: string;
  today: string;
  groups: Map<string, CalendarEvent[]>;
}) {
  return (
    <table aria-label={`${label} calendar`} className="w-full table-fixed border-collapse border border-[var(--border)] text-left">
      <thead className="bg-[var(--surface-2)] text-xs text-[var(--text-secondary)]">
        <tr>{weekdays.map((day) => <th key={day} scope="col" aria-label={day} className="p-1 text-center sm:p-2">{day.slice(0, 3)}</th>)}</tr>
      </thead>
      <tbody>
        {calendarMonthWeeks(month).map((week) => (
          <tr key={week[0]!.toISOString()}>
            {week.map((date) => {
              const key = date.toISOString().slice(0, 10);
              const currentMonth = key.startsWith(`${month}-`);
              const events = groups.get(key) ?? [];
              return (
                <td key={date.toISOString()} aria-label={fullDate.format(date)} className="border border-[var(--border)] p-0.5 align-top sm:h-28 sm:p-1">
                  <Link
                    href={`${calendarHref("agenda", month)}#${key}`}
                    className="flex min-h-11 w-full min-w-0 flex-col overflow-hidden rounded-md px-0.5 py-1 sm:hidden"
                    aria-label={events.length ? `${fullDate.format(date)}. ${events.map((event) => event.title).join(", ")}` : fullDate.format(date)}
                  >
                    <span aria-current={key === today ? "date" : undefined} className={`inline-flex min-w-5 justify-center rounded-full px-0.5 text-xs leading-5 ${key === today ? "bg-[var(--accent)] font-semibold text-[var(--on-accent)]" : currentMonth ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"}`}>{date.getUTCDate()}</span>
                    {events.length ? <span className="truncate text-xs font-medium text-[var(--text-primary)]">{events.length === 1 ? events[0]!.title : `${events.length} events`}</span> : null}
                  </Link>
                  <div className="hidden sm:block">
                    <span aria-current={key === today ? "date" : undefined} className={`inline-flex min-w-5 justify-center rounded-full px-0.5 text-xs leading-5 ${key === today ? "bg-[var(--accent)] font-semibold text-[var(--on-accent)]" : currentMonth ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"}`}>{date.getUTCDate()}</span>
                    <div className="space-y-0.5">
                      {events.slice(0, 3).map((event) => {
                        const time = eventTime(event);
                        const detail = `${event.title}, ${event.type}, ${time}, ${event.status}`;
                        return (
                          <Link key={event.id} href={eventHref(event)} aria-label={detail} title={detail}
                            className={`block min-h-11 min-w-0 rounded border-l-2 px-1 py-1 text-xs leading-tight ${typeTones[event.type] ?? ""}`}>
                            <time dateTime={event.startsAt} className="block truncate text-[var(--text-secondary)]">{time}</time>
                            <span className={`block truncate font-medium ${event.status === "cancelled" ? "line-through" : ""}`}>{event.title}</span>
                          </Link>
                        );
                      })}
                      {events.length > 3 ? <Link href={`${calendarHref("agenda", month)}#${key}`} aria-label={`${events.length - 3} more events on ${fullDate.format(date)}`} className="inline-flex min-h-11 items-center truncate text-xs text-[var(--accent)] hover:underline">+{events.length - 3} more</Link> : null}
                    </div>
                  </div>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Agenda({ groups, sampleReason }: { groups: Map<string, CalendarEvent[]>; sampleReason: string | null }) {
  return (
    <div className="space-y-5">
      {[...groups].map(([date, events]) => (
        <section key={date} id={date} className="scroll-mt-24">
          <h3 className="mb-2 text-sm font-semibold">{fullDate.format(new Date(date))}</h3>
          <ul className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface-1)]">
            {events.map((event) => (
              <li key={event.id}>
                <Link href={eventHref(event)} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm hover:bg-[var(--surface-2)]">
                  <time dateTime={event.startsAt} className="text-xs tabular-nums text-[var(--text-secondary)]">{eventTime(event, true)}</time>
                  <span className={`rounded border-l-2 px-1.5 py-0.5 text-xs capitalize ${typeTones[event.type] ?? ""}`}>{event.type}</span>
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{event.title}</span>
                  {event.venue ? <span className="min-w-0 text-[var(--text-secondary)] [overflow-wrap:anywhere]">{[event.venue.name, event.venue.city].filter(Boolean).join(", ")}</span> : null}
                  {event.status === "cancelled" ? <span className="text-xs text-[var(--text-muted)]">Cancelled</span> : null}
                </Link>
                {sampleReason ? <div className="px-3 pb-2.5"><SampleDataBadge reason={sampleReason} /></div> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export default async function CalendarPage({ searchParams }: {
  searchParams: Promise<{ view?: string | string[]; month?: string | string[] }>;
}) {
  const params = await searchParams;
  const band = await serverBandAccess().catch(() => null);
  const zone = band ? await serverBandZone(band.artistId) : null;
  const today = calendarToday(new Date(), zone);
  const month = isCalendarMonth(params.month) ? params.month : today.slice(0, 7);
  const view: View = params.view === "month" ? "month" : "agenda";
  const { from, to } = calendarMonthRange(month);
  const label = monthLabel.format(new Date(from));
  const previous = shiftCalendarMonth(month, -1);
  const next = shiftCalendarMonth(month, 1);
  const [events, feed] = band ? await Promise.all([
    serverApiFetch<CalendarEvent[]>(`/events/calendar?from=${from}&to=${to}`, { artistId: band.artistId, cache: "no-store" }).catch(() => null),
    serverApiFetch<FeedStatus>("/calendar-feed", { artistId: band.artistId, cache: "no-store" }).catch(() => null)
  ]) : [null, null];
  const groups = groupCalendarEvents(events ?? []);
  const sampleReason = band ? sampleRecordReason({ artistSlug: band.artistSlug, artistId: band.artistId }) : null;

  return (
    <div className="space-y-4">
      <PageHeader title="Calendar" description="Every show, rehearsal, and hold this band has on the books. Open an event to see its details, the venue, and what still needs doing." />
      {band ? <CalendarFeedCard key={`${band.operatorId}:${band.artistId}`} artistId={band.artistId} initialStatus={feed} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {isCalendarMonth(previous) ? <Link href={calendarHref(view, previous)} aria-label="Previous month" className="sb-btn-ghost min-h-11 min-w-11 justify-center px-2"><ChevronLeft className="size-4" aria-hidden /></Link> : null}
          <h2 className="min-w-28 text-center text-base font-semibold sm:text-lg">{label}</h2>
          {isCalendarMonth(next) ? <Link href={calendarHref(view, next)} aria-label="Next month" className="sb-btn-ghost min-h-11 min-w-11 justify-center px-2"><ChevronRight className="size-4" aria-hidden /></Link> : null}
        </div>
        <nav aria-label="Calendar view" className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-0.5">
          {(["month", "agenda"] as const).map((option) => (
            <Link key={option} href={calendarHref(option, month)} aria-current={view === option ? "page" : undefined}
              className={`inline-flex min-h-11 items-center rounded-md px-2 text-sm font-medium sm:px-3 ${view === option ? "bg-[var(--accent-muted)] text-[var(--accent)]" : "text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"}`}>{option === "month" ? "Month" : "Agenda"}</Link>
          ))}
        </nav>
      </div>
      {events === null ? <p role="alert" className="text-sm text-[var(--text-secondary)]">The band calendar could not be loaded. Reload this page to try again.</p> : (
        <>
          {view === "month" ? <MonthGrid month={month} label={label} today={today} groups={groups} /> : <Agenda groups={groups} sampleReason={sampleReason} />}
          {!events.length ? <div className="space-y-2 rounded-xl border border-dashed border-[var(--border-strong)] p-6 text-center">
            <p className="font-medium">Nothing on the calendar for {label}</p>
            <Link href="/operations?tab=events#ops-add-event" className="inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline">Add a show</Link>
          </div> : null}
        </>
      )}
    </div>
  );
}
