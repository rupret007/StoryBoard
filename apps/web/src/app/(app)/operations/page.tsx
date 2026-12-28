import { bookingSource } from "@/components/booking-source";
import { APP_NAV_LABELS, bandTimeZone, isValidIanaTimeZone, NO_AUTO_PITCH_COPY, parseOpsWorkspaceFocus, parseOpsWorkspaceTab } from "@storyboard/shared";
import { PageHeader } from "@storyboard/ui";
import { serverApiFetch, serverBandZone } from "@/lib/api-server";
import type {
  ArtistProject,
  BandEvent,
  BandMember,
  BookingOpportunity,
  Contact,
  DealOffer,
  DocumentTemplate,
  Expense,
  Invoice,
  ManagerSettings,
  MemberUnavailability,
  MemberUnavailabilityRule,
  Setlist,
  Settlement,
  ShowReadiness,
  Song,
  Venue
} from "@/lib/types";
import { CalendarFeedCard, type FeedStatus } from "../calendar/calendar-feed-card";
import { OperationsClient } from "./operations-client";
import { MerchInventory, type MerchItem } from "./merch-cards";

type OperationsAccessState = "manage" | "read_only" | "unavailable";

async function eventTimeZone(artistId: string) {
  // Use the same clock as Manager event capture, then the band's calendar setting.
  const settings = await serverApiFetch<Pick<ManagerSettings, "timezone">>("/manager/settings", {
    artistId, cache: "no-store"
  }).catch(() => null);
  const zone = settings?.timezone?.trim();
  return zone && isValidIanaTimeZone(zone) ? zone : serverBandZone(artistId);
}

export default async function OperationsPage({
  searchParams
}: {
  searchParams: Promise<{ tab?: string; event?: string; focus?: string; planBand?: string | string[] }>;
}) {
  const params = await searchParams;
  const source = await bookingSource(params.planBand);
  if (source?.notice) return source.notice;
  const tab = parseOpsWorkspaceTab(params.tab);
  let events: BandEvent[] = [];
  let readiness: ShowReadiness[] = [];
  let songs: Song[] = [];
  let setlists: Setlist[] = [];
  let projects: ArtistProject[] = [];
  let deals: DealOffer[] = [];
  let invoices: Invoice[] = [];
  let expenses: Expense[] = [];
  let settlements: Settlement[] = [];
  let templates: DocumentTemplate[] = [];
  let members: BandMember[] = [];
  let contacts: Contact[] = [];
  let venues: Venue[] = [];
  let bookings: BookingOpportunity[] = [];
  let eventsAvailable = false;
  let readinessAvailable = false;
  let songsAvailable = false;
  let setlistsAvailable = false;
  let bookingsAvailable = false;
  let projectsAvailable = false;
  let dealsAvailable = false;
  let invoicesAvailable = false;
  let accessState: OperationsAccessState = "unavailable";
  let isOwner = false;
  let currentOperatorId: string | null = null;

  // Resolve one band before loading its editors. A later band switch must not
  // pair one band's running order with another band's write context.
  const [meResult] = await Promise.allSettled([
    source?.session ?? serverApiFetch<{
      operator: { id: string };
      currentArtistId: string | null;
      memberships: { artistId: string; role: string }[];
    }>("/auth/me", { cache: "no-store" })
  ]);
  let artistId: string | null = null;
  if (meResult.status === "fulfilled") {
    const me = meResult.value;
    currentOperatorId = me.operator.id;
    artistId = me.currentArtistId && me.memberships.some((membership) => membership.artistId === me.currentArtistId)
      ? me.currentArtistId
      : me.memberships[0]?.artistId ?? null;
    const role = me.memberships.find((membership) => membership.artistId === artistId)?.role;
    isOwner = role === "owner";
    accessState = role === "owner" || role === "member" ? "manage" : role === "viewer" ? "read_only" : "unavailable";
  }
  const readOptions = { cache: "no-store" as const, ...(artistId ? { artistId } : {}) };

  const [
    eventRows,
    readinessRows,
    songRows,
    setlistRows,
    projectRows,
    dealRows,
    invoiceRows,
    expenseRows,
    settlementRows,
    templateRows,
    memberRows,
    contactRows,
    venueRows,
    bookingRows,
    timeOffRows,
    timeOffRuleRows,
    merchRows,
    calendarFeedRows,
    zoneResult
  ] = await Promise.allSettled([
    serverApiFetch<BandEvent[]>("/events", readOptions),
    serverApiFetch<ShowReadiness[]>("/events/readiness?days=120", readOptions),
    serverApiFetch<Song[]>("/songs", readOptions),
    serverApiFetch<Setlist[]>("/setlists", readOptions),
    serverApiFetch<ArtistProject[]>("/projects", readOptions),
    serverApiFetch<DealOffer[]>("/deals", readOptions),
    serverApiFetch<Invoice[]>("/invoices", readOptions),
    serverApiFetch<Expense[]>("/expenses", readOptions),
    serverApiFetch<Settlement[]>("/settlements", readOptions),
    serverApiFetch<DocumentTemplate[]>("/document-templates", readOptions),
    serverApiFetch<BandMember[]>("/manager/members", readOptions),
    serverApiFetch<Contact[]>("/contacts", readOptions),
    serverApiFetch<Venue[]>("/venues", readOptions),
    serverApiFetch<BookingOpportunity[]>("/booking-opportunities", readOptions),
    artistId ? serverApiFetch<MemberUnavailability[]>(`/members/unavailability?from=${new Date().toISOString().slice(0, 10)}`, readOptions) : null,
    artistId ? serverApiFetch<MemberUnavailabilityRule[]>("/time-off/rules", readOptions) : null,
    artistId ? serverApiFetch<MerchItem[]>("/merch/items", readOptions) : Promise.resolve(null),
    artistId && tab === "events" ? serverApiFetch<FeedStatus>("/calendar-feed", readOptions) : Promise.resolve(null),
    artistId ? eventTimeZone(artistId) : null
  ]);

  if (eventRows.status === "fulfilled") {
    events = eventRows.value;
    eventsAvailable = true;
  }
  if (readinessRows.status === "fulfilled") {
    readiness = readinessRows.value;
    readinessAvailable = true;
  }
  if (songRows.status === "fulfilled") {
    songs = songRows.value;
    songsAvailable = true;
  }
  if (setlistRows.status === "fulfilled") {
    setlists = setlistRows.value;
    setlistsAvailable = true;
  }
  if (projectRows.status === "fulfilled") {
    projects = projectRows.value;
    projectsAvailable = true;
  }
  if (dealRows.status === "fulfilled") {
    deals = dealRows.value;
    dealsAvailable = true;
  }
  if (invoiceRows.status === "fulfilled") {
    invoices = invoiceRows.value;
    invoicesAvailable = true;
  }
  if (expenseRows.status === "fulfilled") expenses = expenseRows.value;
  if (settlementRows.status === "fulfilled") settlements = settlementRows.value;
  if (templateRows.status === "fulfilled") templates = templateRows.value;
  if (memberRows.status === "fulfilled") members = memberRows.value;
  if (contactRows.status === "fulfilled") contacts = contactRows.value;
  if (venueRows.status === "fulfilled") venues = venueRows.value;
  if (bookingRows.status === "fulfilled") {
    bookings = bookingRows.value;
    bookingsAvailable = true;
  }

  const dataLoadFailed = [
    eventRows,
    readinessRows,
    songRows,
    setlistRows,
    projectRows,
    dealRows,
    invoiceRows,
    expenseRows,
    settlementRows,
    templateRows,
    memberRows,
    contactRows,
    venueRows
  ].some((result) => result.status === "rejected");
  if (dataLoadFailed) accessState = "unavailable";

  const loadError = meResult.status === "rejected"
    ? "Your operations permissions could not be verified. Changes are disabled until you refresh."
    : dataLoadFailed
      ? "Some operations data could not be loaded. Changes are disabled so incomplete records are not used. Refresh to try again."
      : null;

  return (
    <div className="space-y-8">
      <PageHeader
        title={tab === "music" ? APP_NAV_LABELS["/operations?tab=music"] : tab === "projects" ? "Projects" : tab === "deals" ? "Deals" : APP_NAV_LABELS["/operations"]}
        description={tab === "events" ? "Your gigs, setlists, and show money." : NO_AUTO_PITCH_COPY}
      />
      <OperationsClient
        artistId={artistId}
        currentOperatorId={currentOperatorId}
        eventTimeZones={{
          defaultZone: bandTimeZone(zoneResult.status === "fulfilled" ? zoneResult.value : null),
          choices: Intl.supportedValuesOf("timeZone")
        }}
        initialTab={tab}
        focusEventId={params.event?.trim() || null}
        focusField={parseOpsWorkspaceFocus(params.focus)}
        eventsAvailable={eventsAvailable}
        readinessAvailable={readinessAvailable}
        setlistsAvailable={setlistsAvailable}
        songsAvailable={songsAvailable}
        bookingsAvailable={bookingsAvailable}
        projectsAvailable={projectsAvailable}
        dealsAvailable={dealsAvailable}
        invoicesAvailable={invoicesAvailable}
        initialEvents={events}
        timeOffRules={timeOffRuleRows.status === "fulfilled" ? timeOffRuleRows.value : null}
        timeOffRows={timeOffRows.status === "fulfilled" ? timeOffRows.value : null}
        initialReadiness={readiness}
        initialSongs={songs}
        initialSetlists={setlists}
        initialBookings={bookings}
        initialProjects={projects}
        initialDeals={deals}
        initialInvoices={invoices}
        initialExpenses={expenses}
        initialSettlements={settlements}
        initialTemplates={templates}
        members={members}
        contacts={contacts}
        venues={venues}
        accessState={accessState}
        isOwner={isOwner}
        loadError={loadError}
      >
        {artistId && tab === "events" ? (
          <CalendarFeedCard
            key={`${currentOperatorId ?? ""}:${artistId}`}
            artistId={artistId}
            initialStatus={calendarFeedRows.status === "fulfilled" ? calendarFeedRows.value : null}
          />
        ) : null}
        {artistId ? <a href="#merch" className="sb-btn-secondary min-h-11 w-fit">Merch inventory</a> : null}
      </OperationsClient>
      {artistId ? <MerchInventory key={artistId} artistId={artistId} canManage={accessState === "manage"}
        items={merchRows.status === "fulfilled" ? merchRows.value : null} /> : null}
    </div>
  );
}
