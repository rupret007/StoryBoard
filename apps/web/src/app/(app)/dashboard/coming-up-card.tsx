import type { ReactNode } from "react";
import { formatRecordedShowTime, showDayHref } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import type { DashboardBandWeek } from "@/lib/types";

const row = "flex min-h-11 flex-col justify-center py-2 wrap-anywhere hover:text-[var(--accent)]";
const action = "inline-flex min-h-11 items-center text-[var(--accent)] hover:text-[var(--accent-hover)]";
const awayDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function EventRow({ event, label, href }: {
  event: NonNullable<DashboardBandWeek["nextShow"]>;
  label: string;
  href: string;
}) {
  return (
    <Link href={href} className={row}>
      <span className="text-xs text-[var(--text-muted)]">{label}</span>
      <span className="font-medium">{event.title}</span>
      <span className="text-[var(--text-secondary)]">
        {formatRecordedShowTime(event.startsAt, event.timezone)}
        {event.locationName ? ` · ${event.locationName}` : null}
      </span>
    </Link>
  );
}

export function ComingUpCard({ week, children }: { week: DashboardBandWeek | null; children: ReactNode }) {
  return (
    <section aria-labelledby="coming-up-heading">
      <SurfaceCard>
        <h2 id="coming-up-heading" className="text-lg font-semibold">Coming up</h2>
        {week ? (
          <div className="mt-2 divide-y divide-[var(--border)] text-sm">
            {!week.nextShow && !week.nextRehearsal && week.away.length === 0 ? (
              <div className="pt-2">
                <p className="text-[var(--text-muted)]">Nothing scheduled in the next two weeks.</p>
                <Link className={action} href="/rehearsals">Plan a rehearsal</Link>
              </div>
            ) : null}
            {week.nextShow ? <EventRow event={week.nextShow} label="Next show" href={`/operations/events/${week.nextShow.id}`} /> : null}
            {children ?? (week.nextShow ? (
              <Link className={action} href={showDayHref(week.nextShow.id)}>Show Day</Link>
            ) : null)}
            {week.nextRehearsal ? <EventRow event={week.nextRehearsal} label="Next rehearsal" href="/rehearsals" /> : null}
            {week.away.length > 0 ? (
              <div className="pt-2">
                <h3 className="text-xs text-[var(--text-muted)]">Away</h3>
                <ul>
                  {week.away.map(({ bandMemberId, name, date, recurring }, index) => (
                    <li key={`${bandMemberId}-${date}-${index}`}>
                      <Link href="/calendar" className={row}>
                        <span>{name} - {awayDate.format(new Date(date))}{recurring ? " (recurring)" : ""}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {week.conflicts > 0 ? (
              <Link href="/calendar" className={row}>{week.conflicts} scheduling {week.conflicts === 1 ? "conflict" : "conflicts"}</Link>
            ) : null}
            {week.lowStock.length > 0 ? (
              <div className="pt-2">
                <h3 className="text-xs text-[var(--text-muted)]">Low-stock merch</h3>
                <ul>
                  {week.lowStock.map(({ id, name, variant, onHand }) => (
                    <li key={id}>
                      <Link href="/operations#merch" className={row}>
                        <span>{name}{variant ? ` · ${variant}` : ""} - {onHand} left</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {week.unsettledShows > 0 ? (
              <Link href="/operations?tab=deals" className={row}>
                {week.unsettledShows} {week.unsettledShows === 1 ? "show needs" : "shows need"} settling
              </Link>
            ) : null}
            {week.myOpenTasks > 0 ? (
              <Link href="/tasks" className={row}>{week.myOpenTasks} open {week.myOpenTasks === 1 ? "task" : "tasks"} for you</Link>
            ) : null}
          </div>
        ) : (
          <>
            {children}
            <p role="alert" className="mt-2 text-sm text-[var(--text-muted)]">{"Couldn't load what's coming up. Open the calendar to check your schedule."}</p>
          </>
        )}
      </SurfaceCard>
    </section>
  );
}
