import { PageHeader } from "@storyboard/ui";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { FansClient } from "./fans-client";

export default async function FansPage({ searchParams }: { searchParams: Promise<{ eventId?: string | string[] }> }) {
  const { eventId } = await searchParams;
  const access = await serverBandAccess();
  const shows = await serverApiFetch<{ id: string; title: string; type: string }[]>("/events", {
    cache: "no-store", artistId: access.artistId
  }).catch(() => null);

  return <div className="min-w-0 space-y-6">
    <PageHeader title="Fans" description="Sending isn't available yet; export to your email tool." />
    <FansClient key={`${access.artistId}:${eventId}`} artistId={access.artistId} canManage={access.canManage}
      shows={shows?.filter((show) => show.type === "gig" || show.id === eventId) ?? null}
      initialEventId={typeof eventId === "string" ? eventId : ""} />
  </div>;
}
