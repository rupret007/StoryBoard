import { PageHeader } from "@storyboard/ui";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { NetworkClient, type NetworkList } from "./network-client";

export default async function NetworkPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const params = await searchParams;
  const requested = Array.isArray(params.view) ? params.view[0] : params.view;
  const view = requested === "all" || requested === "suggested" ? requested : "leads";
  let list: NetworkList | null = null;
  let artistId: string | null = null;
  let canManage = false;
  let isOwner = false;
  try {
    const access = await serverBandAccess();
    artistId = access.artistId;
    canManage = access.canManage;
    isOwner = access.isOwner;
    list = await serverApiFetch<NetworkList>(`/networking/connections?view=${view}&limit=50`, {
      cache: "no-store",
      artistId: access.artistId
    });
  } catch {
    list = null;
  }

  return (
    <div className="min-w-0 space-y-6">
      <PageHeader
        eyebrow="Booking"
        title="Network"
        description="Bands, promoters, venue people, and scene folks worth knowing. This creates a draft. Nothing is sent."
      />
      {list && artistId ? (
        <NetworkClient key={`${artistId}:${view}`} artistId={artistId} canManage={canManage} isOwner={isOwner} initial={list} />
      ) : (
        <p role="alert" className="text-sm text-rose-200">
          Network could not be loaded. A missing list is not an empty network.
        </p>
      )}
    </div>
  );
}
