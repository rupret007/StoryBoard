import Link from "next/link";
import { SurfaceCard } from "@storyboard/ui";
import { formatDealFee, WEEKEND_NIGHT_STATE_LABELS, type WeekendBoard, type WeekendNight } from "@storyboard/shared";
import { bookingStageLabel } from "@/lib/booking-stage-labels";

export type WeekendBoardView = WeekendBoard & { timezone: string; weeks: number };

const STATE_TONES: Record<WeekendNight["state"], string> = {
  booked: "border-blue-400 bg-blue-500/10",
  held: "border-amber-400 bg-amber-500/10",
  offer_pending: "border-violet-400 bg-violet-500/10",
  away: "border-slate-500 bg-slate-500/10",
  open: "border-emerald-400 bg-emerald-500/10"
};

function Offer({ offer }: { offer: WeekendNight["offers"][number] }) {
  const fee = offer.feeMinor !== null ? ` · ${formatDealFee(offer.feeMinor, offer.currency)}` : "";
  const next = offer.move ? ` · Next: ${offer.move.label}` : "";
  const href = offer.dealId ? `/booking-inbox#deal-${encodeURIComponent(offer.dealId)}` : "/booking-inbox";
  return (
    <p data-testid="weekend-offer" className="wrap-anywhere">
      <Link href={href} className="inline-flex min-h-11 items-center underline">Offer: {offer.title}</Link>{fee}{next}
    </p>
  );
}

function Night({ night }: { night: WeekendNight }) {
  return (
    <li data-testid="weekend-night" data-state={night.state} className={`rounded border p-2 text-sm ${STATE_TONES[night.state]}`}>
      <p className="font-medium">{night.label}: {WEEKEND_NIGHT_STATE_LABELS[night.state]}</p>
      {night.gigs.map((gig) => (
        <p key={gig.eventId}><Link href={`/operations/events/${encodeURIComponent(gig.eventId)}`} className="inline-flex min-h-11 min-w-11 max-w-full items-center underline">{gig.title}</Link>{gig.venueName && gig.venueName !== gig.title ? ` at ${gig.venueName}` : ""}</p>
      ))}
      {night.holds.map((hold) => <p key={hold.opportunityId}>{hold.title} ({bookingStageLabel(hold.stage)})</p>)}
      {(night.offers ?? []).map((offer) => <Offer key={offer.dealId || offer.opportunityId || offer.title} offer={offer} />)}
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
        Next {board.weeks} weeks of Friday and Saturday nights for this band: {counts.open} open, {counts.offer_pending ? `${counts.offer_pending} offer pending, ` : ""}{counts.held} held, {counts.booked} booked, {counts.away} with someone away.
        {counts.open ? " Use Last-minute shows below to draft a pitch for an open night." : ""}
      </p>
      {counts.conflicts ? <p className="text-sm text-amber-200">{counts.conflicts === 1 ? "One booked, held or offered night has" : `${counts.conflicts} booked, held or offered nights have`} someone away.</p> : null}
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
