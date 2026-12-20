import Link from "next/link";
import { Badge, EmptyState, MetricStat, PageHeader, SurfaceCard } from "@storyboard/ui";
import { TrackMoneyViewed } from "@/components/track-money-viewed";
import { publicApiBaseUrl } from "@/lib/api";
import { serverApiFetch } from "@/lib/api-server";
import { moneyText, type MoneyRollupResponse } from "@/lib/money";

const monthName = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const shift = (month: string, by: number) => {
  const date = new Date(`${month}-01T00:00:00.000Z`);
  date.setUTCMonth(date.getUTCMonth() + by);
  return date.toISOString().slice(0, 7);
};

export default async function MoneyPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const current = new Date().toISOString().slice(0, 7);
  const requested = (await searchParams).month;
  const month = requested && /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : current;
  const me = await serverApiFetch<{ currentArtistId: string | null; memberships: { artistId: string; role: string }[] }>("/auth/me", { cache: "no-store" });
  const membership = me.memberships.find((row) => row.artistId === me.currentArtistId) ?? me.memberships[0];
  const rollup = membership && membership.role !== "viewer"
    ? await serverApiFetch<MoneyRollupResponse>(`/show-money/rollup?month=${month}`, { cache: "no-store", artistId: membership.artistId }).catch(() => null)
    : null;
  const money = (minor: number | null) => moneyText(minor, rollup?.currency ?? "USD");
  return (
    <div className="space-y-6">
      {membership ? <TrackMoneyViewed bandId={membership.artistId} /> : null}
      <PageHeader title="Money" description="Choose a show to settle up. BandDuder records money and does not move money." />
      <nav aria-label="Month" className="flex flex-wrap items-center gap-2">
        <Link className="sb-btn-secondary inline-flex min-h-11 items-center" href={`/money?month=${shift(month, -1)}`}>Previous</Link>
        <p className="min-w-0 px-2 text-sm font-semibold">{monthName.format(new Date(`${month}-01T00:00:00.000Z`))}</p>
        <Link className="sb-btn-secondary inline-flex min-h-11 items-center" href={`/money?month=${shift(month, 1)}`}>Next</Link>
      </nav>
      {membership?.role === "owner" ? (
        <a className="sb-btn-secondary min-h-11" href={`${publicApiBaseUrl()}/usage/export.csv?artistId=${encodeURIComponent(membership.artistId)}&month=${month}`}>
          Download this month’s band usage (CSV)
        </a>
      ) : null}
      {!rollup ? (
        <p role="alert" className="text-sm text-[var(--text-secondary)]">
          {membership?.role === "viewer" ? "Profit totals are for band members. Your access is view only." : "Money could not be loaded. Reload to try again."}
        </p>
      ) : (
        <>
          <section aria-label={month === current ? "Month to date" : "Month totals"} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricStat label={month === current ? "Profit to date" : "Profit"} value={money(rollup.profitMinor)} />
            <MetricStat label="Gross" value={money(rollup.grossMinor)} />
            <MetricStat label="Expenses" value={money(rollup.expenseMinor)} />
            <MetricStat label="Commission and cuts" value={money(rollup.splitsMinor)} />
          </section>
          {rollup.incompleteCount || rollup.otherCurrencyCount || rollup.upcomingCount ? (
            <p className="text-sm text-[var(--text-secondary)]">
              Not in the totals: {[
                rollup.upcomingCount ? `${rollup.upcomingCount} upcoming` : "",
                rollup.incompleteCount ? `${rollup.incompleteCount} missing deal terms` : "",
                rollup.otherCurrencyCount ? `${rollup.otherCurrencyCount} in another currency` : ""
              ].filter(Boolean).join(", ")}.
            </p>
          ) : null}
          {rollup.shows.length ? (
            <SurfaceCard className="min-w-0">
              <h2 className="font-semibold">Shows</h2>
              <ul className="mt-2 divide-y divide-[var(--border)]">
                {rollup.shows.map((show) => (
                  <li key={show.eventId}>
                    <Link className="flex min-h-11 min-w-0 flex-wrap items-center justify-between gap-2 py-2 text-sm" href={`/operations/events/${encodeURIComponent(show.eventId)}#money`}>
                      <span className="min-w-0 [overflow-wrap:anywhere]">{show.title} · {show.showDate?.slice(0, 10)}</span>
                      <span className="flex items-center gap-2">
                        <Badge variant={show.basis === "settled" ? "success" : "neutral"}>{show.upcoming ? "Upcoming" : show.basis === "settled" ? "Settled" : show.basis === "projected" ? "Projected" : "Incomplete"}</Badge>
                        <span className="tabular-nums">{moneyText(show.profitMinor, show.currency)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </SurfaceCard>
          ) : <EmptyState title="No booked shows this month" description="Confirmed and completed shows appear here." />}
        </>
      )}
    </div>
  );
}
