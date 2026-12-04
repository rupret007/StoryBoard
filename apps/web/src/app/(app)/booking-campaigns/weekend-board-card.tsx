import Link from "next/link";
import { SurfaceCard } from "@storyboard/ui";
import type { WeekendBoard, WeekendNight } from "@storyboard/shared";

export type WeekendBoardView = WeekendBoard & { timezone: string; weeks: number };

const STATE_LABELS: Record<WeekendNight["state"], string> = { booked: "Booked", held: "Held", away: "Someone away", open: "Open" };
const STATE_TONES: Record<WeekendNight["state"], string> = {
  booked: "border-blue-400 bg-blue-500/10",
  held: "border-amber-400 bg-amber-500/10",
  away: "border-slate-500 bg-slate-500/10",
  open: "border-emerald-400 bg-emerald-500/10"
};

function Night({ night }: { night: WeekendNight }) {
  return (
    <li data-testid="weekend-night" data-state={night.state} className={`rounded border p-2 text-sm ${STATE_TONES[night.state]}`}>
      <p className="font-medium">{night.label}: {STATE_LABELS[night.state]}</p>
      {night.gigs.map((gig) => (
        <p key={gig.eventId}><Link href={`/operations/events/${encodeURIComponent(gig.eventId)}`} className="underline">{gig.title}</Link>{gig.venueName && gig.venueName !== gig.title ? ` at ${gig.venueName}` : ""}</p>
      ))}
      {night.holds.map((hold) => <p key={hold.opportunityId}>{hold.title} ({hold.stage})</p>)}
      {night.talks.length ? <p className="text-slate-300">In talks: {night.talks.map((talk) => talk.title).join(", ")}</p> : null}
      {night.away.length ? <p className="text-slate-300">Away: {night.away.join(", ")}</p> : null}
      {night.conflict ? <p role="note" className="text-amber-200">Someone is away this night. Check before you confirm.</p> : null}
    </li>
  );
}

/** This band's next Friday and Saturday nights. Read-only. */
export function WeekendBoardCard({ board, loadError }: { board: WeekendBoardView | null; loadError: boolean }) {
  if (loadError || !board) {
    return <SurfaceCard><h2 className="text-lg font-semibold">Weekends</h2><p role="alert" className="text-sm text-rose-200">The weekend board could not be loaded. Reload to try again.</p></SurfaceCard>;
  }
  const { counts } = board;
  return (
    <SurfaceCard>
      <h2 className="text-lg font-semibold">Weekends</h2>
      <p className="text-sm text-slate-300">
        Next {board.weeks} weeks of Friday and Saturday nights for this band: {counts.open} open, {counts.held} held, {counts.booked} booked, {counts.away} with someone away.
        {counts.open ? " Pitch the open ones with a short-notice push below." : ""}
      </p>
      {counts.conflicts ? <p className="text-sm text-amber-200">{counts.conflicts === 1 ? "One booked or held night has" : `${counts.conflicts} booked or held nights have`} someone away.</p> : null}
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {board.weekends.map((weekend) => (
          <li key={weekend.friday}>
            <ul className="space-y-2">{weekend.nights.map((night) => <Night key={night.date} night={night} />)}</ul>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-slate-400">Times are read in {board.timezone}. Other bands are not shown.</p>
    </SurfaceCard>
  );
}
