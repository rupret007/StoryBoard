import { PageHeader } from "@storyboard/ui";
import { serverApiFetch, serverBandAccess, serverBandZone } from "@/lib/api-server";
import type { VenueResearch } from "@storyboard/shared";
import type { BookingOpportunity, BookingProfileResponse, Venue } from "@/lib/types";
import { OrganizationsCard, type OrganizationView } from "./organizations-card";
import { VenuePipelineBoard } from "./venue-pipeline-board";
import { VenueTargetsCard } from "./venue-targets-card";
import { VenuesClient } from "./venues-client";

export default async function VenuesPage({ searchParams }: {
  searchParams?: Promise<{ from?: string | string[]; venue?: string | string[] }>;
} = {}) {
  const query = await searchParams;
  const firstRun = query?.from === "first-run";
  let venues: Venue[] = [];
  let research: VenueResearch[] | null = null;
  let hasProfile: boolean | null = null;
  let artistId: string | null = null;
  let canManage = false;
  let artistSlug: string | null = null;
  let loadError = "";
  let organizations: OrganizationView[] | null = null;
  let organizationsLoadError = false;
  let opportunities: BookingOpportunity[] | null = null;
  let opportunitiesLoadError = false;
  let memberships: { artistId: string; artistName: string }[] = [];
  let timeZone: string | null = null;
  try {
    const access = await serverBandAccess();
    artistId = access.artistId;
    canManage = access.canManage;
    artistSlug = access.artistSlug;
    memberships = access.memberships;
    const options = { cache: "no-store", artistId } as const;
    const [venueRows, researchRows, bookingProfile, zone] = await Promise.all([
      serverApiFetch<Venue[]>("/venues", options),
      serverApiFetch<VenueResearch[]>("/venues/research", options).catch(() => null),
      serverApiFetch<BookingProfileResponse>("/booking-profile", options).catch(() => null),
      serverBandZone(artistId)
    ]);
    timeZone = zone;
    venues = venueRows;
    research = researchRows;
    hasProfile = bookingProfile ? !!bookingProfile.profile : null;
    try {
      organizations = await serverApiFetch<OrganizationView[]>("/booking-organizations", options);
    } catch {
      organizationsLoadError = true;
    }
    try {
      opportunities = await serverApiFetch<BookingOpportunity[]>("/booking-opportunities", options);
    } catch {
      opportunitiesLoadError = true;
    }
  } catch {
    loadError = "Venues could not be loaded. Reload to verify your band and try again.";
  }
  return (
    <div className="space-y-8">
      <PageHeader
        title="Venues"
        description="Rooms you’d like to play and the people who book them. Open a venue to see its contact, apply link, and notes. Venues marked Sample data are examples, not real rooms."
      />
      {loadError ? <p role="alert" className="text-sm text-rose-200">{loadError}</p> : (
        <>
          <VenuePipelineBoard key={`pipeline-${artistId ?? "unverified"}`} venues={venues} opportunities={opportunities} opportunitiesLoadError={opportunitiesLoadError} memberships={memberships} currentArtistId={artistId} timeZone={timeZone} />
          <VenueTargetsCard key={`targets-${artistId ?? "unverified"}`} artistId={artistId} canManage={canManage} />
          <OrganizationsCard key={`orgs-${artistId ?? "unverified"}`} artistId={artistId} canManage={canManage} organizations={organizations} venues={venues.map((venue) => ({ id: venue.id, name: venue.name, city: venue.city }))} loadError={organizationsLoadError} />
          <VenuesClient key={artistId ?? "unverified"} artistId={artistId} artistSlug={artistSlug} canManage={canManage} initialVenues={venues} research={research} hasProfile={hasProfile} firstRun={firstRun} focusedVenueId={typeof query?.venue === "string" ? query.venue : null} />
        </>
      )}
    </div>
  );
}
