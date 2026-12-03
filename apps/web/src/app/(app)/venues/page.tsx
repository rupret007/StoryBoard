import { PageHeader } from "@storyboard/ui";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { Venue } from "@/lib/types";
import { VenuesClient } from "./venues-client";

export default async function VenuesPage({ searchParams }: {
  searchParams?: Promise<{ from?: string | string[]; venue?: string | string[] }>;
} = {}) {
  const query = await searchParams;
  const firstRun = query?.from === "first-run";
  let venues: Venue[] = [];
  let artistId: string | null = null;
  let canManage = false;
  let loadError = "";
  try {
    const access = await serverBandAccess();
    artistId = access.artistId;
    canManage = access.canManage;
    venues = await serverApiFetch<Venue[]>("/venues", { cache: "no-store", artistId });
  } catch {
    loadError = "Venues could not be loaded. Reload to verify your band and try again.";
  }
  return (
    <div className="space-y-8">
      <PageHeader
        title="Venues"
        description="Save places you’d like to play, along with their booking contacts."
      />
      {loadError ? <p role="alert" className="text-sm text-rose-200">{loadError}</p> : (
        <VenuesClient key={artistId ?? "unverified"} artistId={artistId} canManage={canManage} initialVenues={venues} firstRun={firstRun} focusedVenueId={typeof query?.venue === "string" ? query.venue : null} />
      )}
    </div>
  );
}
