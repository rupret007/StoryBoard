import Link from "next/link";

/**
 * Thumb-sized jumps from Show Day into live lyrics and the private calendar feed.
 * One path at every width: a phone gets the same two full-width links, never a second copy in a sheet.
 */
export function ShowDayLiveTools({
  stageHref,
  attachHref
}: {
  stageHref: string | null;
  attachHref: string;
}) {
  const stageLabel = stageHref ? "Open Stage mode" : "Attach a setlist for Stage mode";
  const stageClass = stageHref ? "sb-btn-primary min-h-11 w-full" : "sb-btn-secondary min-h-11 w-full";

  return (
    <div data-testid="show-day-live-tools" className="min-w-0 space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <Link className={stageClass} href={stageHref ?? attachHref}>{stageLabel}</Link>
        <Link className="sb-btn-secondary min-h-11 w-full" href="/calendar#subscribe-calendar">Subscribe to calendar (.ics)</Link>
      </div>
      <p className="text-xs text-[var(--text-secondary)]">These only open pages in StoryBoard. Nothing is sent.</p>
    </div>
  );
}
