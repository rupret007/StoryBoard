import { SurfaceCard } from "@storyboard/ui";
import type { TripRoute, TripRouting } from "@storyboard/shared";

export type TripRoutesView = TripRouting & { timezone: string; truncated: boolean };

const venueHref = (venueId: string) => `/venues?venue=${encodeURIComponent(venueId)}`;

function Route({ route }: { route: TripRoute }) {
  return (
    <li data-testid="trip-route" className="space-y-1 rounded-lg border border-white/10 p-3 text-sm">
      <p className="font-medium">{route.label}: {route.title} at {route.venueName}, {route.city} ({route.kind === "confirmed" ? "confirmed" : "held"})</p>
      {route.openNights.length ? (
        <ul className="space-y-1">
          {route.openNights.map((night) => (
            <li key={night.date}>
              <p>{night.label} is open. {night.reason}.</p>
              {night.venues.length ? (
                <ul className="ml-4 list-disc">
                  {night.venues.map((venue) => (
                    <li key={venue.venueId}><a className="inline-flex min-h-11 min-w-11 max-w-full items-center underline" href={venueHref(venue.venueId)}>{venue.name}</a> · {venue.city}: {venue.reason}</li>
                  ))}
                </ul>
              ) : <p className="ml-4 text-slate-400">No venues of yours near enough. Add venues with a map point or the same city.</p>}
            </li>
          ))}
        </ul>
      ) : <p className="text-slate-400">No open nights next to this date.</p>}
      {route.skipped.length ? <p className="text-xs text-slate-400">Not open: {route.skipped.map((night) => `${night.label} (${night.reason})`).join("; ")}.</p> : null}
    </li>
  );
}

/** Open nights next to confirmed or held dates, with nearby venues. Ideas only: nothing is held, drafted or sent. */
export function TripRoutesCard({ trips, loadError }: { trips: TripRoutesView | null; loadError: boolean }) {
  if (loadError || !trips) {
    return <SurfaceCard><h2 className="text-lg font-semibold">Route a trip</h2><p role="alert" className="text-sm text-rose-200">Trip ideas could not be loaded. Reload to try again.</p></SurfaceCard>;
  }
  return (
    <SurfaceCard>
      <h2 className="text-lg font-semibold">Route a trip</h2>
      <p className="text-sm text-slate-300">
        Open nights within two days of a confirmed or held date, and your venues within 150 miles (or in the same city) to pitch for them.
        These are ideas only. Nothing is held, drafted or sent.
      </p>
      {trips.routes.length ? (
        <ul className="mt-3 space-y-2">{trips.routes.map((route) => <Route key={route.anchorId} route={route} />)}</ul>
      ) : <p className="mt-3 text-sm text-slate-400">No confirmed or held dates with a venue in the next 120 days.</p>}
      {trips.truncated ? <p className="mt-2 text-xs text-amber-200">Only the first 1,000 venues were checked.</p> : null}
      <p className="mt-2 text-xs text-slate-400">Dates are read in {trips.timezone}. Miles are straight-line. Other bands are not shown.</p>
    </SurfaceCard>
  );
}
