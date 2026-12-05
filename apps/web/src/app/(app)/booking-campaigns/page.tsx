import Link from "next/link";
import { PageHeader } from "@storyboard/ui";
import { pitchTemplateKinds, type BookingTemplateValues } from "@storyboard/shared";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import type { BookingCampaign, BookingMarketSprint, BookingProfileResponse, BookingProspect, Contact, DocumentTemplate } from "@/lib/types";
import { BookingCampaignsClient } from "./booking-campaigns-client";
import { FollowUpsPanel, type FollowUpRow } from "./follow-ups-panel";
import { ShortNoticeCard } from "./short-notice-card";
import { TripRoutesCard, type TripRoutesView } from "./trip-routes-card";
import { OutcomeLearningCard } from "./outcome-learning-card";
import { WeekendBoardCard, type WeekendBoardView } from "./weekend-board-card";

export default async function BookingCampaignsPage({ searchParams }: {
  searchParams?: Promise<{ from?: string | string[] }>;
} = {}) {
  const source = (await searchParams)?.from;
  const fromWeeklyLoop = source === "weekly-loop";
  const firstRunPitch = source === "first-run";
  const firstRunTemplate = source === "first-run-template";
  const showCampaignTools = !firstRunPitch && !firstRunTemplate;
  let campaigns: BookingCampaign[] = [];
  let followUps: FollowUpRow[] | null = null;
  let canManage = false;
  let prospects: BookingProspect[] = [];
  let contacts: Contact[] = [];
  let sprints: BookingMarketSprint[] = [];
  let pitchTemplates: DocumentTemplate[] | undefined;
  let previewValues: BookingTemplateValues | undefined;
  let artistId: string | null = null;
  let isOwner = false;
  let accessState: "manage" | "read_only" | "unavailable" = "unavailable";
  let campaignsLoaded = false;
  let loadError: string | null = null;
  let weekendBoard: WeekendBoardView | null = null;
  let weekendLoadError = false;
  let tripRoutes: TripRoutesView | null = null;
  let tripLoadError = false;
  try {
    const access = await serverBandAccess();
    artistId = access.artistId;
    isOwner = access.isOwner;
    accessState = access.accessState;
    canManage = access.canManage;
    const readOptions = { cache: "no-store", artistId } as const;
    const [campaignRows, prospectRows, contactRows, sprintRows, profileResult, templateResult, followUpRows] =
    await Promise.allSettled([
      firstRunTemplate ? [] : serverApiFetch<BookingCampaign[]>("/booking-campaigns", readOptions),
      showCampaignTools ? serverApiFetch<BookingProspect[]>("/booking-prospects", readOptions) : [],
      showCampaignTools ? serverApiFetch<Contact[]>("/contacts", readOptions) : [],
      showCampaignTools ? serverApiFetch<BookingMarketSprint[]>("/market-sprints", readOptions) : [],
      access.canManage ? serverApiFetch<BookingProfileResponse>("/booking-profile", readOptions) : null,
      access.canManage ? Promise.all(pitchTemplateKinds.map((kind) =>
        serverApiFetch<DocumentTemplate[]>(`/document-templates?kind=${kind}`, readOptions)
      )) : [],
      showCampaignTools ? serverApiFetch<FollowUpRow[]>("/booking-campaigns/follow-ups", readOptions) : null
    ]);
    if (showCampaignTools) {
      try {
        weekendBoard = await serverApiFetch<WeekendBoardView>("/weekend-board", readOptions);
      } catch {
        weekendLoadError = true;
      }
      try {
        tripRoutes = await serverApiFetch<TripRoutesView>("/trip-routes", readOptions);
      } catch {
        tripLoadError = true;
      }
    }
    if (followUpRows.status === "fulfilled") followUps = followUpRows.value;
    campaignsLoaded = campaignRows.status === "fulfilled";
    if (campaignRows.status === "fulfilled") campaigns = campaignRows.value;
    if (prospectRows.status === "fulfilled") prospects = prospectRows.value;
    if (contactRows.status === "fulfilled") contacts = contactRows.value;
    if (sprintRows.status === "fulfilled") sprints = sprintRows.value;
    if (templateResult.status === "fulfilled") pitchTemplates = templateResult.value.flat();
    if (profileResult.status === "fulfilled" && profileResult.value) {
      const { profile } = profileResult.value;
      previewValues = {
        artistName: access.artistName,
        bookingPitch: profile?.bookingPitch ?? "",
        pressKitUrl: profile?.pressKitUrl ?? "",
        contactName: "Example Booker",
        prospectName: "Example Hall",
        market: "Example City",
        openDates: "Open dates we can offer: Fri, Dec 11; Sat, Dec 12.",
        bandFacts: "We play indie rock, are based in Example City, and typically draw around 150 people.",
        liveVideoUrl: "https://example.com/live"
      };
    }
    const supportingDataLoadFailed = [prospectRows, contactRows, sprintRows].some(
      (result) => result.status === "rejected"
    );
    loadError = !campaignsLoaded
      ? "Pitch campaigns could not be loaded. Campaign creation and changes are disabled until you refresh."
      : firstRunPitch && !pitchTemplates
      ? "Your pitch template could not be loaded. Refresh to try again."
      : supportingDataLoadFailed
      ? "Some campaign data could not be loaded. Refresh before making changes that depend on missing prospects, contacts, or market sprints."
      : null;
  } catch {
    loadError = "Your campaign permissions could not be verified. Changes are disabled until you refresh.";
  }
  return (
    <div className="space-y-8">
      <PageHeader
        title={firstRunPitch ? "First pitch draft" : firstRunTemplate ? "Review your pitch template" : "Pitch campaigns"}
        description={firstRunPitch ? "Use your template to start a message you can edit later." : firstRunTemplate
          ? "Read the example and save a template to reuse in your draft."
          : "Write booking pitches, choose who to contact, and review each message."}
        actions={firstRunPitch || firstRunTemplate ? <Link href="/setup" className="sb-btn-secondary">Back to Get started</Link> : null}
      />
      {showCampaignTools ? <WeekendBoardCard board={weekendBoard} loadError={weekendLoadError} /> : null}
      {showCampaignTools ? <TripRoutesCard trips={tripRoutes} loadError={tripLoadError} /> : null}
      {showCampaignTools ? <ShortNoticeCard key={`short-${artistId ?? "unverified"}`} artistId={artistId} canManage={canManage} /> : null}
      {followUps ? <FollowUpsPanel artistId={artistId} canManage={canManage} rows={followUps} /> : null}
      {showCampaignTools ? <OutcomeLearningCard key={`outcomes-${artistId ?? "unverified"}`} artistId={artistId} /> : null}
      <BookingCampaignsClient
        key={`${artistId ?? "unavailable"}:${typeof source === "string" ? source : "campaigns"}`}
        artistId={artistId}
        isOwner={isOwner}
        pitchTemplates={pitchTemplates}
        previewValues={previewValues}
        initialCampaigns={campaigns}
        qualifiedProspects={prospects.filter((prospect) => prospect.status === "qualified")}
        contacts={contacts}
        sprints={sprints}
        accessState={accessState}
        campaignsLoaded={campaignsLoaded}
        loadError={loadError}
        lockDraftOnly={fromWeeklyLoop || firstRunPitch}
        firstRunPitch={firstRunPitch}
        firstRunTemplate={firstRunTemplate}
      />
    </div>
  );
}
