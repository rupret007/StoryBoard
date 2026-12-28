import { bookingSource } from "@/components/booking-source";
import { APP_NAV_LABELS, selectOpenBookingWork, type BookingLoop } from "@storyboard/shared";
import { Badge, PageHeader, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { ControlledAutomationLink } from "@/components/controlled-automation-card";
import { BookingTabs, type BookingParams } from "./booking-tabs";
import { FollowUpToday } from "./follow-up-today";
import { bookingActionLink, latestBookedShow } from "@/lib/booking-deal-copy";
import { BookingStatus } from "./booking-status";
import { BookingClient } from "./booking-client";
import { HoldsPanel, type HoldList } from "./holds-panel";
import { ConnectGmailBanner } from "@/components/connect-gmail-banner";
import { serverApiFetch, serverSession } from "@/lib/api-server";
import type {
  BookingOpportunity,
  DashboardInsights,
  Venue
} from "@/lib/types";

export default async function BookingPage({ searchParams }: { searchParams: Promise<BookingParams> }) {
  const params = await searchParams;
  const source = await bookingSource(params.planBand);
  if (source?.notice) return source.notice;
  const { opportunity, tab } = params;
  const me = source?.session ?? await serverSession().catch(() => null);
  const band = me?.memberships.find(({ artistId }) => artistId === me.currentArtistId) ?? me?.memberships[0];
  const artistId = band?.artistId ?? null;
  const artistSlug = band?.artistSlug ?? null;
  const managesBand = band?.role === "owner" || band?.role === "member";
  const email = managesBand ? (
    <ConnectGmailBanner
      key={band.artistId}
      artistId={band.artistId}
      artistName={band.artistName}
      canConnectBand={band.role === "owner"}
      initialStatus={me?.shell?.artistId === band.artistId ? me.shell.gmail : null}
    />
  ) : null;
  if (tab === "replies" || tab === "venues" || tab === "campaigns" || tab === "weekly-loop") {
    return <>{email}<BookingTabs params={params} /></>;
  }
  let opportunities: BookingOpportunity[] = [];
  let venues: Venue[] = [];
  let opportunityRisks: Record<string, "low" | "med" | "high"> = {};
  let accessState: "manage" | "read_only" | "unavailable" = "unavailable";
  let loadError = "";
  let insightsLoadError = false;
  let loop: BookingLoop | null = null;
  let holds: HoldList | null = null;
  let holdsLoadError = false;
  try {
    accessState = managesBand ? "manage" : band?.role === "viewer" ? "read_only" : "unavailable";
    if (!artistId) throw new Error("No band available");
    const readOptions = { artistId, cache: "no-store" as const };
    [loop, opportunities, venues] = await Promise.all([
      serverApiFetch<BookingLoop>("/booking-loop", readOptions).catch(() => null),
      serverApiFetch<BookingOpportunity[]>("/booking-opportunities", readOptions),
      serverApiFetch<Venue[]>("/venues", readOptions)
    ]);
    holds = await serverApiFetch<HoldList>("/booking/holds", readOptions).catch(() => {
      holdsLoadError = true;
      return null;
    });
    const insights = await serverApiFetch<DashboardInsights>("/dashboard/insights", readOptions).catch(() => {
      insightsLoadError = true;
      return null;
    });
    if (insights) {
      opportunityRisks = Object.fromEntries(insights.opportunityRisks.map((r) => [r.opportunityId, r.level]));
    }
  } catch {
    loadError = "Bookings could not be loaded. Reload to try again.";
    accessState = "unavailable";
  }

  const active = opportunities.find(({ id }) => id === opportunity) ?? selectOpenBookingWork(opportunities) ?? latestBookedShow(opportunities);
  const canManage = accessState === "manage";
  const action = active && bookingActionLink(active, canManage);

  return (
    <div className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
      {loadError ? (
        <PageHeader title={APP_NAV_LABELS["/booking"]} description={loadError} actions={<ControlledAutomationLink />} />
      ) : (
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 aria-describedby="booking-summary" className="text-3xl font-semibold tracking-tight md:text-4xl">{APP_NAV_LABELS["/booking"]}</h1>
          <ControlledAutomationLink />
        </header>
      )}
      {!loadError && (active && action ? (
        <SurfaceCard padding="sm">
          <section id="booking-summary" aria-label="Current booking" className="space-y-3">
            <p className="text-xl font-semibold tracking-tight">{active.title}</p>
            <BookingStatus booking={active} />
            {action.detail && <p className="text-sm text-[var(--text-secondary)]">{action.detail}</p>}
            <Link id="current-booking-action" className="sb-btn-primary w-full sm:w-auto" href={action.href}>{action.label}</Link>
          </section>
        </SurfaceCard>
      ) : (
        <div id="booking-summary" className="space-y-1">
          <h2 className="text-lg font-semibold">{opportunities.length ? "No open bookings" : "No bookings yet"}</h2>
          <p className="text-sm text-[var(--text-secondary)]">
            {canManage ? "Enter a venue or pitch in the Title field below." : "An owner or member can add a booking."}
          </p>
        </div>
      ))}
      <BookingTabs params={{}} />
      {email}
      {artistId && <FollowUpToday key={`today-${artistId}`} artistId={artistId} canManage={accessState === "manage"} />}
      {artistId ? <NextBookingActions loop={loop} /> : null}
      {artistId ? (
        <HoldsPanel key={`holds-${artistId}`} artistId={artistId} canManage={accessState === "manage"} holds={holds} opportunities={opportunities} loadError={holdsLoadError} />
      ) : null}
      <BookingClient
        key={`pipeline-${artistId ?? "unavailable"}`}
        artistId={artistId}
        artistSlug={artistSlug}
        accessState={accessState}
        loadError={loadError}
        initialOpportunities={opportunities}
        focusedOpportunityId={typeof opportunity === "string" ? opportunity : null}
        venues={venues}
        opportunityRisks={opportunityRisks}
        insightsLoadError={insightsLoadError}
      />
    </div>
  );
}

function NextBookingActions({ loop }: { loop: BookingLoop | null }) {
  const steps = loop?.steps.filter(({ count }) => count > 0).slice(0, 3) ?? [];
  return (
    <section aria-labelledby="next-booking-actions">
      <SurfaceCard className="min-w-0 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <h2 id="next-booking-actions" className="text-sm font-semibold">Next booking actions</h2>
          <Link href="/booking?tab=weekly-loop" className="sb-btn-secondary min-h-11">See all</Link>
        </div>
        {!loop ? <p className="mt-2 text-sm">Next booking actions could not be loaded.</p> : steps.length > 0 ? (
          <ul className="mt-2 grid gap-2 lg:grid-cols-3">
            {steps.map((step) => {
              const item = "items" in step ? step.items[0] : undefined;
              const target = step.id === "targets" ? loop.targets[0] : undefined;
              return (
                <li key={step.id} className="min-w-0">
                  <Link href={item?.href ?? step.href} className="flex min-h-11 flex-col gap-1 rounded-lg border border-[var(--border)] p-3 text-sm hover:bg-[var(--surface-subtle)]">
                    <span className="flex flex-wrap items-center gap-2 font-medium">{step.title} <Badge variant="neutral">{step.count}</Badge></span>
                    {item ? <><span>{item.label}</span><span className="text-[var(--text-secondary)]">{item.detail}</span></>
                      : <span className="text-[var(--text-secondary)]">{target?.name ?? ("detail" in step ? step.detail : null)}</span>}
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-2 text-sm">
            <Link className="inline-flex min-h-11 items-center text-[var(--accent)] underline" href="/booking?tab=venues">Add targets</Link>
            {" or "}<Link className="inline-flex min-h-11 items-center text-[var(--accent)] underline" href="/booking?tab=campaigns&from=weekly-loop#new-campaign">draft this week&apos;s batch</Link>.
          </p>
        )}
      </SurfaceCard>
    </section>
  );
}
