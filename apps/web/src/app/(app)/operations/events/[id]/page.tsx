import Link from "next/link";
import { PageHeader } from "@storyboard/ui";
import { serverApiFetch } from "@/lib/api-server";
import type { FanCounts } from "../../../fans/fans-client";
import type { EventDayOfResponse } from "@/lib/types";
import type { MerchItem, MerchSale, MerchSummary } from "../../merch-cards";
import { DayOfClient } from "./day-of-client";

export default async function EventDayOfPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await serverApiFetch<{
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
  const [data, merch, fans] = await Promise.all([
    serverApiFetch<EventDayOfResponse>(`/events/${encodeURIComponent(id)}/day-of`, options),
    Promise.all([
      serverApiFetch<MerchItem[]>("/merch/items", options),
      serverApiFetch<MerchSale[]>(`/merch/sales${eventQuery}`, options),
      serverApiFetch<MerchSummary>(`/merch/summary${eventQuery}`, options)
    ]).then(([items, sales, summary]) => ({ items, sales, summary })).catch(() => null),
    serverApiFetch<FanCounts>(`/fans/summary${eventQuery}`, options).catch(() => null)
  ]);
  return <div className="space-y-6">
    <PageHeader title={data.event.title} description="Run the assigned set from a recorded cursor, keep the show-day checkpoints honest, and record after-show facts without inventing a result." />
    <Link className="text-sm underline" href={`/fans${eventQuery}`}>Fans from this show{fans ? `: ${fans.subscribed + fans.unsubscribed}` : ""}</Link>
    <DayOfClient key={`${artistId}:${id}`} artistId={artistId} initialData={data} accessState={accessState} merch={merch} />
  </div>;
}
