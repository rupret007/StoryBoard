import { bookingSource } from "@/components/booking-source";
import Link from "next/link";
import { PageHeader } from "@storyboard/ui";
import { ApiHttpError, serverApiFetch } from "@/lib/api-server";
import { JsonLdExport } from "@/components/json-ld-export";
import { opsWorkspaceHref, type MusicEventJsonLd } from "@storyboard/shared";
import { ShowDayLiveTools } from "@/components/show-day-live-tools";
import { assetDownloadUrl, assetKindLabels, type BandFile } from "../../../assets/asset-links";
import type { FanCounts } from "../../../fans/fans-client";
import { showEnd } from "@/lib/show-over";
import type { EventDayOfResponse } from "@/lib/types";
import type { MerchItem, MerchSale, MerchSummary } from "../../merch-cards";
import { DayOfClient } from "./day-of-client";
import type { ShowMoneyResponse } from "@/lib/money";
import { ShowMoneyCard } from "./show-money-card";

export default async function EventDayOfPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ planBand?: string | string[] }>;
}) {
  const source = await bookingSource((await searchParams).planBand);
  if (source?.notice) return source.notice;
  const { id } = await params;
  const me = source?.session ?? await serverApiFetch<{
    currentArtistId: string | null;
    memberships: { artistId: string; role: string }[];
  }>("/auth/me", { cache: "no-store" });
  const artistId = me.currentArtistId && me.memberships.some((membership) => membership.artistId === me.currentArtistId)
    ? me.currentArtistId
    : me.memberships[0]?.artistId ?? null;
  if (!artistId) throw new Error("Show band access could not be verified");
  const role = me.memberships.find((membership) => membership.artistId === artistId)?.role;
  const accessState = role === "owner" || role === "member" ? "manage" : role === "viewer" ? "read_only" : "unavailable";
  const options = { cache: "no-store" as const, artistId };
  const eventQuery = `?eventId=${encodeURIComponent(id)}`;
  const [data, merch, fans, showFiles] = await Promise.all([
    serverApiFetch<EventDayOfResponse>(`/events/${encodeURIComponent(id)}/day-of`, options),
    Promise.all([
      serverApiFetch<MerchItem[]>("/merch/items", options),
      serverApiFetch<MerchSale[]>(`/merch/sales${eventQuery}`, options),
      serverApiFetch<MerchSummary>(`/merch/summary${eventQuery}`, options)
    ]).then(([items, sales, summary]) => ({ items, sales, summary })).catch(() => null),
    serverApiFetch<FanCounts>(`/fans/summary${eventQuery}`, options).catch(() => null),
    Promise.all((["stage_plot", "input_list"] as const).map(async (kind) => {
      const files = await serverApiFetch<BandFile[]>(`/assets?kind=${kind}`, options).catch(() => []);
      return files[0];
    }))
  ]);
  const canExport = data.event.type === "gig" && ["confirmed", "completed", "cancelled"].includes(data.event.status);
  const seo = canExport
    ? await serverApiFetch<MusicEventJsonLd>(`/exports/events/${encodeURIComponent(id)}/music-event.jsonld`, options)
      .then((snippet) => ({ snippet, error: null }))
      .catch((error: unknown) => ({
        snippet: null,
        error: error instanceof ApiHttpError && error.status === 422
          ? error.message
          : "The show export could not be loaded. Reload to try again."
      }))
    : null;
  // Money is for band members, so viewers get no section. A failed load says so. It never renders as zeros.
  const money = data.event.type === "gig" && accessState === "manage"
    ? await serverApiFetch<ShowMoneyResponse>(`/show-money/${encodeURIComponent(id)}`, options).catch(() => "unavailable" as const)
    : null;
  return <div className="space-y-6">
    <PageHeader title={data.event.title} description="Times, the set, and what to write down after the show." />
    {money ? <a href="#money" className="sb-btn-secondary min-h-11">Settle up after the show</a> : null}
    <ShowDayLiveTools
      stageHref={data.event.setlistId ? `/setlists/${encodeURIComponent(data.event.setlistId)}/stage` : null}
      attachHref={showEnd(data).showOver ? null : opsWorkspaceHref({ eventId: id, focus: "details" })}
      calendar={{
        id: data.event.id,
        title: data.event.title,
        startsAt: data.event.startsAt ?? null,
        endsAt: data.event.endsAt ?? null,
        curfewAt: data.event.curfewAt ?? null,
        timezone: data.event.timezone ?? null,
        loadInAt: data.event.loadInAt ?? null,
        doorsAt: data.event.doorsAt ?? null,
        setAt: data.event.setAt ?? null,
        stagePath: data.event.setlistId ? `/setlists/${encodeURIComponent(data.event.setlistId)}/stage` : null,
        venueName: data.event.venue?.name ?? null,
        address: data.event.address?.trim() ? data.event.address : data.event.venue?.addressLine ?? null,
        city: data.event.venue?.city ?? null,
        state: data.event.venue?.region ?? null
      }}
    />
    <Link className="inline-flex min-h-11 items-center text-sm underline" href={`/fans${eventQuery}`}>Fans from this show{fans ? `: ${fans.subscribed + fans.unsubscribed}` : ""}</Link>
    <Link className="ml-3 inline-flex min-h-11 items-center text-sm underline" href="/operations?tab=deals#advance-packet">Open advance packet</Link>
    {showFiles.some(Boolean) && <section className="space-y-2">
      <h2 className="font-semibold">Stage plot &amp; input list</h2>
      <ul className="space-y-1">
        {showFiles.map((file) => file && <li key={file.id} className="[overflow-wrap:anywhere]">
          <a className="inline-flex min-h-11 items-center underline [overflow-wrap:anywhere]" href={assetDownloadUrl(artistId, file.id)}>{assetKindLabels[file.kind]} · {file.title}</a>
        </li>)}
      </ul>
    </section>}
    {seo?.snippet ? <JsonLdExport data={seo.snippet} /> : seo?.error ? (
      <p className="text-sm text-[var(--text-secondary)]">
        Show structured data. {seo.error}{" "}
        <Link href={opsWorkspaceHref({ eventId: id, focus: "details" })} className="inline-flex min-h-11 items-center underline">
          Edit show details
        </Link>
      </p>
    ) : null}
    <DayOfClient key={`${artistId}:${id}`} artistId={artistId} initialData={data} accessState={accessState} merch={merch} showMerch={!money || money === "unavailable"} />
    {money === "unavailable"
      ? <p id="money" role="alert" className="text-sm text-[var(--text-secondary)]">Money for this show could not be loaded. Reload to try again.</p>
      : money ? <ShowMoneyCard key={`money:${artistId}:${id}`} artistId={artistId} canManage={accessState === "manage"} isOwner={role === "owner"} initial={money} merch={merch} loadOut={data.liveRun.wrapUp.available || data.event.status === "completed"} /> : null}
  </div>;
}
