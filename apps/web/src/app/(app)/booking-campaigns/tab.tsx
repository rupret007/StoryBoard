import Link from "next/link";
import { PageHeader, SurfaceCard } from "@storyboard/ui";
import { BOOKING_SETUP_HREF, parseBookingFollowUpCadence, pitchTemplateKinds, type BookingFollowUpCadence, type BookingTemplateValues, type OutreachWorkspace } from "@storyboard/shared";
import { serverApiFetch, serverBandAccess, serverBandZone } from "@/lib/api-server";
import type { BookingCampaign, BookingMarketSprint, BookingProfileResponse, BookingProspect, Contact, DocumentTemplate } from "@/lib/types";
import { OutreachPlanner } from "./outreach-planner";
import { BookingCampaignsClient } from "./booking-campaigns-client";
import { FollowUpsPanel, type FollowUpRow } from "./follow-ups-panel";
import { BestDatesCard, type BestDatesView } from "./best-dates-card";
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
  let workspace: OutreachWorkspace | null = null;
  let campaigns: BookingCampaign[] = [];
  let followUps: FollowUpRow[] | null = null;
  let cadence = parseBookingFollowUpCadence({});
  let canManage = false;
  let prospects: BookingProspect[] = [];
  let contacts: Contact[] = [];
  let sprints: BookingMarketSprint[] = [];
  let pitchTemplates: DocumentTemplate[] | undefined;
  let previewValues: BookingTemplateValues | undefined;
  let bookingProfile: BookingProfileResponse | null = null;
  let profileLoadError = false;
  let artistId: string | null = null;
  let isOwner = false;
  let accessState: "manage" | "read_only" | "unavailable" = "unavailable";
  let campaignsLoaded = false;
  let loadError: string | null = null;
  let weekendBoard: WeekendBoardView | null = null;
  let weekendLoadError = false;
  let tripRoutes: TripRoutesView | null = null;
  let tripLoadError = false;
  let bestDates: BestDatesView | null = null;
  let bestDatesLoadError = false;
  try {
    const access = await serverBandAccess();
    artistId = access.artistId;
    isOwner = access.isOwner;
    accessState = access.accessState;
    canManage = access.canManage;
    const readOptions = { cache: "no-store", artistId } as const;
    const [campaignRows, prospectRows, contactRows, sprintRows, profileResult, templateResult, followUpRows, cadenceResult, outreachResult] =
    await Promise.allSettled([
      firstRunTemplate ? [] : serverApiFetch<BookingCampaign[]>("/booking-campaigns", readOptions),
      showCampaignTools ? serverApiFetch<BookingProspect[]>("/booking-prospects", readOptions) : [],
      showCampaignTools ? serverApiFetch<Contact[]>("/contacts", readOptions) : [],
      showCampaignTools ? serverApiFetch<BookingMarketSprint[]>("/market-sprints", readOptions) : [],
      access.canManage ? serverApiFetch<BookingProfileResponse>("/booking-profile", readOptions) : null,
      access.canManage ? Promise.all(pitchTemplateKinds.map((kind) =>
        serverApiFetch<DocumentTemplate[]>(`/document-templates?kind=${kind}`, readOptions)
      )) : [],
      showCampaignTools ? serverApiFetch<FollowUpRow[]>("/booking-campaigns/follow-ups", readOptions) : null,
      showCampaignTools ? serverApiFetch<BookingFollowUpCadence>("/booking-campaigns/follow-ups/cadence", readOptions) : parseBookingFollowUpCadence({}),
      showCampaignTools ? serverApiFetch<OutreachWorkspace>("/booking-outreach/workspace", readOptions) : null
    ]);
    if (outreachResult.status === "fulfilled") workspace = outreachResult.value;
    if (showCampaignTools) {
      try {
        weekendBoard = await serverApiFetch<WeekendBoardView>("/weekend-board", readOptions);
      } catch {
        weekendLoadError = true;
      }
      try {
        bestDates = await serverApiFetch<BestDatesView>("/weekend-board/best-dates", readOptions);
      } catch {
        bestDatesLoadError = true;
      }
      try {
        tripRoutes = await serverApiFetch<TripRoutesView>("/trip-routes", readOptions);
      } catch {
        tripLoadError = true;
      }
    }
    if (followUpRows.status === "fulfilled") followUps = followUpRows.value;
    if (cadenceResult.status === "fulfilled") cadence = parseBookingFollowUpCadence(cadenceResult.value);
    campaignsLoaded = campaignRows.status === "fulfilled";
    if (campaignRows.status === "fulfilled") campaigns = campaignRows.value;
    if (prospectRows.status === "fulfilled") prospects = prospectRows.value;
    if (contactRows.status === "fulfilled") contacts = contactRows.value;
    if (sprintRows.status === "fulfilled") sprints = sprintRows.value;
    if (templateResult.status === "fulfilled") pitchTemplates = templateResult.value.flat();
    profileLoadError = access.canManage && (profileResult.status === "rejected" || !profileResult.value);
    if (profileResult.status === "fulfilled" && profileResult.value) {
      bookingProfile = profileResult.value;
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
      ? "Pitch campaigns could not be loaded. Refresh the page before making changes."
      : firstRunPitch && !pitchTemplates
      ? "Your pitch template could not be loaded. Refresh to try again."
      : supportingDataLoadFailed
      ? "Some leads, contacts, or market lists could not be loaded. Refresh the page before making changes."
      : null;
  } catch {
    loadError = "Could not check your access to pitch campaigns. Refresh the page, then ask a band owner to check your access if the problem continues.";
  }
  const hasHistory = campaigns.some(campaign => campaign.recipients.some(row => row.followUpHistory?.length));
  const followUpTimeZone = artistId && hasHistory ? await serverBandZone(artistId) : null;
  const followUpPanel = followUps ? (
    <FollowUpsPanel key={artistId} artistId={artistId} canManage={canManage} isOwner={isOwner} rows={followUps} cadence={cadence} />
  ) : (
    <SurfaceCard>
      <h3 className="text-lg font-semibold">Campaign follow-ups</h3>
      <p role="alert" className="text-sm text-[var(--warning)]">Follow-ups could not be loaded. Refresh the page to see which venues are due.</p>
    </SurfaceCard>
  );
  // The campaign panel already lists these conversations with their next step.
  const followUpByRecipient = new Map(followUps?.map(row => [row.recipientId, row]));
  const listedRecipients = new Set(followUps?.filter((row) =>
    row.due || row.dateCheck || row.reason === "manual_send_reported" || row.reason === "reply_tracking_unavailable"
  ).map((row) => row.recipientId));
  const listedProspects = campaigns.flatMap((campaign) => campaign.recipients
    .filter((row) => listedRecipients.has(row.id))
    .map((row) => row.prospect.id));

  return (
    <div className="min-w-0 space-y-8 [overflow-wrap:anywhere]">
      <PageHeader
        title={firstRunPitch ? "First pitch draft" : firstRunTemplate ? "Review your pitch template" : "Pitch campaigns"}
        description={firstRunPitch ? "Start a draft you can edit later. Nothing is sent." : firstRunTemplate
          ? "Review the example and save a template for future drafts."
          : "Check replies and review pitch drafts. Nothing is sent automatically."}
        actions={firstRunPitch || firstRunTemplate
          ? <Link href={BOOKING_SETUP_HREF} className="sb-btn-secondary">Back to Get started</Link>
          : canManage && !loadError ? <a href="#new-campaign" className="sb-btn-secondary">New campaign draft</a> : null}
      />
      {showCampaignTools && artistId && (
        <>
          <OutreachPlanner key={artistId} workspace={workspace} artistId={artistId} canManage={canManage} listedProspects={listedProspects}>
            {followUpPanel}
          </OutreachPlanner>
          <details>
            <summary className="min-h-11 cursor-pointer content-center text-lg font-semibold">
              Plan weekends, trips and last-minute shows
            </summary>
            <div className="mt-3 space-y-5">
              <WeekendBoardCard board={weekendBoard} loadError={weekendLoadError} />
              <TripRoutesCard trips={tripRoutes} loadError={tripLoadError} />
              <ShortNoticeCard key={`short-${artistId}`} artistId={artistId} canManage={canManage} />
            </div>
          </details>
        </>
      )}
      <BookingCampaignsClient
        key={`${artistId ?? "unavailable"}:${typeof source === "string" ? source : "campaigns"}`}
        artistId={artistId}
        isOwner={isOwner}
        pitchTemplates={pitchTemplates}
        previewValues={previewValues}
        bookingProfile={bookingProfile}
        profileLoadError={profileLoadError}
        initialCampaigns={campaigns.map(campaign => ({
          ...campaign,
          followUpTimeZone,
          recipients: campaign.recipients.map(row => {
            const followUp = followUpByRecipient.get(row.id);
            if (followUp?.reason === "opted_out") return { ...row, followUpOptedOut: true };
            // A legacy approval could expire for the whole batch when just one venue replied.
            // Use this venue's current schedule, including a paused or future date.
            if (followUp?.due || followUp?.reason === "not_due" || followUp?.reason === "check_dates") {
              return { ...row, followUpSchedulable: true };
            }
            return row;
          })
        }))}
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
      {showCampaignTools && artistId && (
        <>
          <BestDatesCard key={`best-${artistId}`} slate={bestDates} loadError={bestDatesLoadError} artistId={artistId} canManage={canManage} />
          <details>
            <summary className="min-h-11 cursor-pointer content-center text-lg font-semibold">Past pitch results</summary>
            <OutcomeLearningCard key={`outcomes-${artistId}`} artistId={artistId} />
          </details>
        </>
      )}
    </div>
  );
}
