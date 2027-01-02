"use client";

import { Badge, EmptyState, PageHeader, SurfaceCard } from "@storyboard/ui";
import { HOLD_CONFLICT_PREFIX, SHOW_STALE_WRITE_MESSAGE, afterShowWriteAllowed, CATALOG_NON_VAULT_EMPTY_SETLIST_HINT, CATALOG_NON_VAULT_LIBRARY_INTRO, calendarDateToNoonUtcIso, catalogSourceLabel, catalogWorkspaceUsesVaultFraming, dateTimeLocalToIso, describeWorkspaceCatalogStatus, describeTaskDueDate, equalActiveMemberSplits, eventReadinessNextAction, formatRecordedShowTime, instantToDateTimeLocal, invoicePaymentNextAction, isStrictHttpsUrl, isValidIanaTimeZone, type OpsWorkspaceFocus, type OpsWorkspaceTab, parseCount, parseCurrencyToMinor, sanitizeOperatorHref, settlementWorkspaceNextAction, showPromotionHref } from "@storyboard/shared";
import { APP_NAV_LABELS, BAND_MEMBERS_HREF, parseOpsWorkspaceTab, missingLyricsCount, showControlActionLabel, missingLyricsLabel, songLyricCoverage } from "@storyboard/shared";
import { ConflictWarning } from "./conflict-warning";
import { TimeOff } from "./time-off";
import { LedgerCard } from "./ledger-card";
import { SettlementSheetCard } from "./settlement-sheet-card";
import { PayoutsCard } from "./payouts-card";
import { AdvancePacketCard } from "./advance-packet-card";
import { SettlementRow } from "./settlement-row";
import { MyAvailability } from "./my-availability";
import { CatalogImportForm } from "./catalog-import-form";
import { lineupStepForAccess, type OperationsAccessState } from "./lineup-step";
import { OperationsShowControl } from "./operations-show-control";
import { SetlistBuilder } from "./setlist-builder";
import { BriefcaseBusiness, CalendarDays, ListMusic, Pencil, Plus, Rocket, Save, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { ApiHttpError, apiFetch, publicApiBaseUrl } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";
import type { ArtistProject, BandEvent, BandMember, BookingOpportunity, Contact, DealOffer, DocumentTemplate, Expense, Invoice, MemberUnavailability, MemberUnavailabilityRule, Setlist, Settlement, ShowReadiness, Song, Venue } from "@/lib/types";

type Tab = OpsWorkspaceTab;
type EventTimeZones = { defaultZone: string; choices: string[] };
type ShowEditor = "card" | "details";
type ShowEditorActions = { onEdit: () => void; saveShow: (fields: Record<string, unknown>) => Promise<unknown> };
type Mutate = (path: string, json: unknown, method?: string, signal?: AbortSignal, errorPlacement?: "inline") => Promise<unknown>;

const ACCESS_UNVERIFIED = "Changes are disabled until BandDuder can verify Admin or Manager access. Refresh to check your access.";

function isStaleShowError(err: unknown) {
  return err instanceof ApiHttpError && err.status === 409 && err.message === SHOW_STALE_WRITE_MESSAGE;
}

function isHoldConflict(err: unknown): err is ApiHttpError {
  return err instanceof ApiHttpError && err.status === 409 && err.message.startsWith(HOLD_CONFLICT_PREFIX);
}

function eventVersionFromWrite(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  if ("updatedAt" in result && typeof result.updatedAt === "string") return result.updatedAt;
  if ("event" in result && result.event && typeof result.event === "object" && "updatedAt" in result.event && typeof result.event.updatedAt === "string") {
    return result.event.updatedAt;
  }
  return null;
}
type OpenWorkspace = (tab: Tab, eventId?: string, focus?: OpsWorkspaceFocus) => void;
const tabs: { id: Tab; label: string; icon: typeof CalendarDays }[] = [{ id: "events", label: "Shows", icon: CalendarDays }, { id: "music", label: "Music & setlists", icon: ListMusic }, { id: "projects", label: "Projects", icon: Rocket }, { id: "deals", label: "Deals", icon: BriefcaseBusiness }];

// Tabs update the address in place so switching workspaces keeps unfinished edits.
export function OperationsHeader() {
  const tab = parseOpsWorkspaceTab(useSearchParams().get("tab"));
  const headers = {
    events: { title: APP_NAV_LABELS["/operations"], description: "Your gigs, setlists, and show money." },
    music: { title: APP_NAV_LABELS["/operations?tab=music"], description: "Organize your songs and build setlists for shows." },
    projects: { title: "Projects", description: "Plan projects around target dates and track milestones." },
    deals: { title: "Deals", description: "Track offers, invoices, expenses and show payouts." }
  };
  return <PageHeader eyebrow="" {...headers[tab]} />;
}

function replaceOpsWorkspaceUrl(tab: Tab, eventId?: string, focus?: OpsWorkspaceFocus) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.set("tab", tab);
  if (eventId) url.searchParams.set("event", eventId);
  else url.searchParams.delete("event");
  if (focus) url.searchParams.set("focus", focus);
  else url.searchParams.delete("focus");
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
}

/** The show the API returned instead of saving a second one with the same title and start. */
function repeatedEventId(saved: unknown) {
  return saved && typeof saved === "object" && "alreadyRecorded" in saved && saved.alreadyRecorded && "id" in saved && typeof saved.id === "string" ? saved.id : null;
}

const showNoticeClass = "fixed inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] lg:bottom-4 z-40 mx-auto mb-0 flex max-w-lg items-center gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] p-3 text-sm";

function SavedShowRefresh({ retry }: { retry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 2000);
    return () => window.clearTimeout(timer);
  }, []);
  if (!slow) return null;
  return <div className={showNoticeClass}>
    <p role="status">Show saved. Waiting for this page to refresh before you can save again.</p>
    <button type="button" className="sb-btn-secondary shrink-0" onClick={retry}>Retry refresh</button>
  </div>;
}

export function OperationsClient({ children, artistId, currentOperatorId, eventTimeZones, initialTab = "events", focusEventId = null, focusField = null, eventsAvailable, readinessAvailable, setlistsAvailable, songsAvailable, bookingsAvailable, projectsAvailable, dealsAvailable, invoicesAvailable, initialEvents, timeOffRows, timeOffRules, initialReadiness, initialSongs, initialSetlists, initialBookings, initialProjects, initialDeals, initialInvoices, initialExpenses, initialSettlements, initialTemplates, members, contacts, venues, accessState, isOwner, loadError }: { children?: ReactNode; artistId: string | null; currentOperatorId: string | null; eventTimeZones: EventTimeZones; initialTab?: Tab; focusEventId?: string | null; focusField?: OpsWorkspaceFocus | null; eventsAvailable: boolean; readinessAvailable: boolean; setlistsAvailable: boolean; songsAvailable: boolean; bookingsAvailable: boolean; projectsAvailable: boolean; dealsAvailable: boolean; invoicesAvailable: boolean; initialEvents: BandEvent[]; timeOffRows: MemberUnavailability[] | null; timeOffRules: MemberUnavailabilityRule[] | null; initialReadiness: ShowReadiness[]; initialSongs: Song[]; initialSetlists: Setlist[]; initialBookings: BookingOpportunity[]; initialProjects: ArtistProject[]; initialDeals: DealOffer[]; initialInvoices: Invoice[]; initialExpenses: Expense[]; initialSettlements: Settlement[]; initialTemplates: DocumentTemplate[]; members: BandMember[]; contacts: Contact[]; venues: Venue[]; accessState: OperationsAccessState; isOwner: boolean; loadError: string | null }) {
  const [tab, setTab] = useState<Tab>(initialTab); const [focusEvent, setFocusEvent] = useState<string | null>(focusEventId); const [focus, setFocus] = useState<OpsWorkspaceFocus | null>(focusField); const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const router = useRouter();
  const [showNotice, setShowNotice] = useState({ visit: 0, message: "" });
  const [musicVisited, setMusicVisited] = useState(initialTab === "music");
  const [refreshingOther, startWorkspaceRefresh] = useTransition();
  const [refreshingShow, startShowRefresh] = useTransition();
  const refreshingWorkspace = refreshingShow || refreshingOther;
  const [lastConfirmedArtistId, setLastConfirmedArtistId] = useState(artistId);
  if (artistId && artistId !== lastConfirmedArtistId) setLastConfirmedArtistId(artistId);
  const musicArtistId = artistId ?? lastConfirmedArtistId;
  const showAccess = artistId ? accessState : "unavailable";
  const canManage = showAccess === "manage";
  const ownMember = members.find((member) => currentOperatorId && member.linkedOperatorId === currentOperatorId);
  function openWorkspace(nextTab: Tab, eventId?: string, nextFocus?: OpsWorkspaceFocus) {
    setError("");
    if (tab === "events" && nextTab !== "events") setShowNotice((current) => ({ ...current, visit: current.visit + 1 }));
    setTab(nextTab);
    if (nextTab === "music") setMusicVisited(true);
    setFocusEvent(eventId ?? null);
    setFocus(nextFocus ?? null);
    replaceOpsWorkspaceUrl(nextTab, eventId, nextFocus);
    // Changing the address drops a reload that is still on its way, and the forms would keep what was there before the save.
    if (refreshingWorkspace) reloadWorkspace(nextTab, eventId ?? null, nextFocus ?? null);
  }
  function reloadWorkspace(shownTab = tab, shownEvent = focusEvent, shownFocus = focus) {
    startWorkspaceRefresh(() => refreshWorkspace(shownTab, shownEvent, shownFocus));
  }
  function refreshWorkspace(shownTab: Tab, shownEvent: string | null, shownFocus: OpsWorkspaceFocus | null) {
    // Opening a tab or show changes the address without asking the server. A plain refresh then jumps to the top
    // or reloads the page and drops what was typed, so load the new address in place.
    if (shownTab === initialTab && shownEvent === focusEventId && shownFocus === focusField) router.refresh();
    else router.replace(`${window.location.pathname}${window.location.search}`, { scroll: false });
  }
  async function create(path: string, json: unknown, method = "POST", signal?: AbortSignal, errorPlacement?: "inline") {
    if (!canManage) {
      if (errorPlacement !== "inline") setError(ACCESS_UNVERIFIED);
      throw new Error(ACCESS_UNVERIFIED);
    }
    const showSave = path === "/events" || /^\/events\/[^/]+(?:\/after-show)?$/.test(path);
    if (showSave && showNotice.message) setShowNotice({ ...showNotice, message: "" });
    setBusy(true); setError("");
    try {
      const result = await apiFetch(path, { method, json, artistId: artistId!, ...(signal ? { signal } : {}) });
      if (showSave && !repeatedEventId(result)) {
        startShowRefresh(() => refreshWorkspace(tab, focusEvent, focus));
      } else reloadWorkspace();
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Request failed";
      const stale = isStaleShowError(err);
      if (stale) reloadWorkspace();
      if (showSave && method === "PATCH" && (stale || isHoldConflict(err))) {
        // A new visit has a fresh editor, so it cannot explain the discarded draft.
        setShowNotice((current) => {
          if (current.visit === showNotice.visit) return current;
          const event = initialEvents.find((row) => path === `/events/${row.id}`);
          const fields = json as Pick<BandEvent, "startsAt" | "timezone">;
          const when = fields.startsAt ? ` on ${formatRecordedShowTime(fields.startsAt, fields.timezone)}` : "";
          const title = event?.title ?? "This show";
          const reason = stale ? `A bandmate changed ${title}.` : `${title} has a date conflict${when}.`;
          return { ...current, message: `${reason} Enter your changes again in Shows.` };
        });
      } else if (!stale && errorPlacement !== "inline") setError(saveFailureMessage(err));
      throw err instanceof Error ? err : new Error(message);
    } finally { setBusy(false); }
  }
  return <WorkspaceFeedback error={error} busy={busy}>
    {showNotice.message && <div className={showNoticeClass}>
      <p role="alert" className="min-w-0 [overflow-wrap:anywhere]"><strong>Show not saved.</strong> {showNotice.message}</p>
      <button type="button" className="sb-btn-secondary shrink-0" onClick={() => setShowNotice({ ...showNotice, message: "" })}>Dismiss</button>
    </div>}
    {tab === "events" && refreshingShow && <SavedShowRefresh retry={() => {
      // Reopening Shows interrupts the pending refresh so the retry can start without losing drafts.
      openWorkspace(tab, focusEvent ?? undefined, focus ?? undefined);
    }} />}
    {loadError ? <div role="alert" className="rounded-xl border border-[var(--warning)]/30 bg-[var(--warning)]/10 p-4 text-sm text-[var(--warning)]">{loadError}</div> : null}
    {!loadError && accessState === "read_only" ? <div role="status" className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4 text-sm text-[var(--text-muted)]">You have view-only access. An Admin or Manager must make changes.</div> : null}
    {!loadError && accessState === "unavailable" ? <div role="alert" className="rounded-xl border border-[var(--warning)]/30 bg-[var(--warning)]/10 p-4 text-sm text-[var(--warning)]">Your operations permissions could not be verified. Changes are disabled until you refresh.</div> : null}
    {loadError || accessState === "unavailable" ? <div className="flex flex-wrap items-center gap-3">
      <button type="button" className="sb-btn-secondary" disabled={refreshingWorkspace || busy} onClick={() => reloadWorkspace()}>{refreshingWorkspace ? "Retrying workspace…" : "Retry workspace"}</button>
      <p className="text-xs text-[var(--text-muted)]" role="status">{refreshingWorkspace ? "Loading a fresh view; your unfinished running orders stay in this page." : "Retry here to keep unfinished running orders. A browser reload discards unsaved drafts."}</p>
    </div> : null}
    {tab === "events" ? <OperationsShowControl
      eventsAvailable={eventsAvailable}
      readinessAvailable={readinessAvailable}
      setlistsAvailable={setlistsAvailable}
      bookingsAvailable={bookingsAvailable}
      events={initialEvents}
      readiness={initialReadiness}
      setlists={initialSetlists}
      bookings={initialBookings}
      invoices={initialInvoices}
      settlements={initialSettlements}
      accessState={showAccess}
      onOpenWorkspace={openWorkspace}
    /> : null}
    {children}
    <div className="grid grid-cols-2 gap-2 border-b border-[var(--border)] pb-3 sm:flex sm:flex-wrap" role="tablist">
      {tabs.map(({ id, label, icon: Icon }) => (
        <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "sb-btn-primary" : "sb-btn-secondary"} onClick={(event) => {
          const button = event.currentTarget;
          openWorkspace(id);
          if (id === "deals") {
            window.requestAnimationFrame(() => button.scrollIntoView({ block: "start", inline: "nearest" }));
          }
        }}>
          <Icon className="hidden h-4 w-4 sm:block" aria-hidden />{label}
        </button>
      ))}
    </div>
    {tab === "events" && artistId ? <TimeOff key={`${artistId}:${ownMember?.id ?? ""}`} rows={timeOffRows} rules={timeOffRules} members={members} ownMemberId={ownMember?.id} canManage={canManage} busy={busy} save={create} /> : null}
    <fieldset className="m-0 min-w-0 border-0 p-0" disabled={!canManage} aria-disabled={!canManage}>
      {tab === "events" && members.some((member) => member.active && currentOperatorId && member.linkedOperatorId === currentOperatorId) ? <div className="mb-5"><MyAvailability key={`${artistId}:${currentOperatorId}`} member={members.find((member) => member.active && member.linkedOperatorId === currentOperatorId)!} events={initialEvents} busy={busy} save={create} /></div> : null}
      {/* Two editors save the same show, so the next save waits until the last one is on the page. */}
      {tab === "events" ? <Events accessState={showAccess} key={artistId} eventTimeZones={eventTimeZones} eventsAvailable={eventsAvailable} events={initialEvents} readiness={initialReadiness} members={members} contacts={contacts} venues={venues} setlists={initialSetlists} focusEventId={focusEvent} focusField={focus} busy={busy || refreshingWorkspace} create={create} openWorkspace={openWorkspace} /> : tab === "projects" ? <Projects projectsAvailable={projectsAvailable} projects={initialProjects} busy={busy} create={create} /> : tab === "deals" ? <Deals artistId={artistId} canManage={canManage} dealsAvailable={dealsAvailable} invoicesAvailable={invoicesAvailable} deals={initialDeals} invoices={initialInvoices} expenses={initialExpenses} settlements={initialSettlements} templates={initialTemplates} events={initialEvents} readiness={initialReadiness} projects={initialProjects} members={members} isOwner={isOwner} busy={busy} create={create} focusEventId={focusEvent} focusField={focus} /> : null}
      {musicVisited ? <div hidden={tab !== "music"}>
        <MusicWorkspace key={musicArtistId ?? "unverified-band"} artistId={musicArtistId}
          available={Boolean(artistId) && eventsAvailable && readinessAvailable && songsAvailable && setlistsAvailable}
          songs={initialSongs} setlists={initialSetlists} events={initialEvents} readiness={initialReadiness}
          canManage={canManage} busy={busy} create={create} openWorkspace={openWorkspace} />
      </div> : null}
    </fieldset>
    {tab === "deals" && artistId && <SettlementSheetCard key={`sheet-${artistId}-${focus === "money" ? focusEvent : ""}`} artistId={artistId} canManage={canManage} isOwner={isOwner} initialEventId={focus === "money" ? focusEvent : null} shows={initialEvents} settlements={initialSettlements} onSaved={() => reloadWorkspace()} />}
    {tab === "deals" && artistId && <AdvancePacketCard key={`advance-${artistId}-${focusEvent ?? ""}`} artistId={artistId} canManage={canManage} isOwner={isOwner} shows={initialEvents} initialEventId={focusEvent} />}
    {tab === "deals" && artistId && <LedgerCard key={artistId} artistId={artistId} canManage={canManage} settlements={initialSettlements} />}
    {tab === "deals" && artistId && <PayoutsCard key={`payouts-${artistId}`} artistId={artistId} canManage={canManage} isOwner={isOwner} settlements={initialSettlements} onPayoutChanged={() => reloadWorkspace()} />}
  </WorkspaceFeedback>;
}

function WorkspaceFeedback({ error, busy, children }: { error: string; busy: boolean; children: ReactNode }) {
  const retry = useRef<HTMLElement | null>(null);
  const banner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const control = retry.current;
    if (!banner.current || !control?.isConnected) return;
    const notice = banner.current.getBoundingClientRect();
    const button = control.getBoundingClientRect();
    if (button.top < notice.bottom && button.bottom > notice.top) {
      control.scrollIntoView({ block: "center", inline: "nearest" });
    }
  }, [error]);

  // A phone tap may not focus the button, and disabling it during the save can blur it.
  return <div className="space-y-6"
    onClickCapture={event => {
      if (!busy && event.target instanceof Element) retry.current = event.target.closest("button");
    }}
    onChangeCapture={event => {
      if (!busy && event.target instanceof HTMLSelectElement) retry.current = event.target;
    }}
  >
    {error ? (
      <div ref={banner} role="alert" className="sticky top-20 z-10 rounded-xl border border-[var(--danger)]/30 bg-[var(--surface-1)] p-4 text-sm text-[var(--danger)]">
        {error}
      </div>
    ) : null}
    {children}
  </div>;
}

function saveFailureMessage(error: unknown) {
  if (error instanceof Error && error.message === ACCESS_UNVERIFIED) return ACCESS_UNVERIFIED;
  // A dropped response, timeout or server error can follow a committed write.
  if (!(error instanceof ApiHttpError) || error.status === 408 || error.status >= 500) {
    // Keep a short outage reason, but never pass on a server's instruction to retry an uncertain write.
    const outage = error instanceof ApiHttpError && error.status === 503
      ? error.message.match(/^[A-Za-z ]{1,60} unavailable\./i)?.[0]
      : null;
    const warning = "We couldn’t confirm the save. Check your connection, then refresh and check the list before saving again.";
    return outage ? `${outage} ${warning}` : warning;
  }
  const { message } = error;
  const recovery = /try again|refresh|reload|retry/i.test(message) ? "" : " Try again.";
  return `Couldn’t save your changes. ${message}${recovery}`;
}

function focusSaveError(node: HTMLParagraphElement | null) {
  if (!node || node.closest("details:not([open])")) return;
  node.focus({ preventScroll: true });
  node.scrollIntoView({ block: "center" });
}

const zoneLabels: Record<string, string> = {
  "America/Chicago": "America/Chicago (Central)",
  "America/New_York": "America/New_York (Eastern)",
  "America/Denver": "America/Denver (Mountain)",
  "America/Los_Angeles": "America/Los_Angeles (Pacific)",
  "America/Phoenix": "America/Phoenix",
  UTC: "UTC"
};

function timeZoneOptions(savedZone: string, choices: string[] = []) {
  // A saved alias may be valid even if it isn't in Intl's list of canonical names.
  const zones = new Set([...Object.keys(zoneLabels), savedZone, ...choices]);
  return Array.from(zones, (zone) => <option key={zone} value={zone}>{zoneLabels[zone] ?? zone}</option>);
}

/** The full list is about 420 names and every show has two pickers, so add it only when a picker comes near the screen. */
function useZoneChoices(choices: string[]) {
  const [picker, setPicker] = useState<HTMLSelectElement | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!picker || near) return;
    const watch = new IntersectionObserver((seen) => { if (seen.some((entry) => entry.isIntersecting)) setNear(true); }, { rootMargin: "400px" });
    watch.observe(picker);
    return () => watch.disconnect();
  }, [picker, near]);
  return { setPicker, choices: near ? choices : [] };
}

/**
 * A show has two editors for the same facts. Follow what the other one saved, or the next save here puts the old value
 * back. A value someone has typed and not saved yet stays.
 */
function useRecorded<T extends string | boolean>(recorded: T) {
  const [value, setValue] = useState(recorded);
  const [last, setLast] = useState(recorded);
  if (last !== recorded) {
    setLast(recorded);
    if (value === last) setValue(recorded);
  }
  return [value, setValue] as const;
}

/** With no times, an untouched default zone is not something anyone recorded. Leave it unset, so the show follows the band's zone. */
function zoneToSave(zone: string, bandZone: string, known: boolean) {
  return known || zone !== bandZone ? zone : null;
}

function Events({ eventsAvailable, accessState, eventTimeZones, events, readiness, members, contacts, venues, setlists, focusEventId, focusField, busy, create, openWorkspace }: { eventsAvailable: boolean; accessState: OperationsAccessState; eventTimeZones: EventTimeZones; events: BandEvent[]; readiness: ShowReadiness[]; members: BandMember[]; contacts: Contact[]; venues: Venue[]; setlists: Setlist[]; focusEventId: string | null; focusField: OpsWorkspaceFocus | null; busy: boolean; create: Mutate; openWorkspace: OpenWorkspace }) {
  const [title, setTitle] = useState("");
  const [type, setType] = useState("gig");
  const [startsAt, setStartsAt] = useState("");
  const [timezone, setTimezone] = useState(eventTimeZones.defaultZone);
  const [timeError, setTimeError] = useState("");
  const saveFeedback = useShowFeedback(startsAt, "", timezone);
  const [createdEventId, setCreatedEventId] = useState<string | null>(null);
  // A new object for each repeat, so adding the same show again comes back to the notice.
  const [repeat, setRepeat] = useState<{ eventId: string } | null>(null);
  const createdEvent = events.find((event) => event.id === (createdEventId ?? repeat?.eventId));
  const savedShowId = createdEvent?.type === "gig" ? createdEventId : null;
  const repeatIsListed = Boolean(repeat && events.some((event) => event.id === repeat.eventId));
  const byEvent = new Map(readiness.map((item) => [item.eventId, item]));
  const activeMembers = members.filter((member) => member.active);
  useEffect(() => {
    if (!focusEventId) {
      // The show list can arrive after the browser tries to follow the fragment.
      if (window.location.hash === "#upcoming-shows") {
        const heading = document.getElementById("upcoming-shows");
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView({ block: "start" });
      }
      if (window.location.hash === "#ops-add-event") document.getElementById("ops-add-event")?.scrollIntoView({ block: "start" });
      return;
    }
    const node = document.getElementById(focusField === "setlist" ? `event-setlist-${focusEventId}` : `event-${focusEventId}`);
    // The setlist picker is inside a disclosure that may still be closed on this render.
    const details = node?.closest("details");
    if (details) {
      details.open = true;
      node?.focus({ preventScroll: true });
    }
    node?.scrollIntoView({ block: "center" });
  }, [focusEventId, focusField]);
  useEffect(() => {
    if (!repeat) return;
    // The show card can be taller than a phone, so land on the notice and not on the middle of the card.
    const notice = document.getElementById("repeat-show-notice");
    notice?.focus({ preventScroll: true });
    notice?.scrollIntoView({ block: "center" });
  }, [repeat, repeatIsListed]);
  useEffect(() => {
    // Wait for the refreshed list. Undated and distant shows have no readiness report yet.
    if (!savedShowId) return;
    const step = document.getElementById(`event-next-action-${savedShowId}`)
      ?? document.getElementById(`show-confirmation-${savedShowId}`);
    step?.focus({ preventScroll: true });
    step?.scrollIntoView({ block: "center" });
  }, [savedShowId]);
  async function saveEvent(allowDuplicate = false) {
    setCreatedEventId(null);
    if (!allowDuplicate) setRepeat(null);
    const start = startsAt ? dateTimeLocalToIso(startsAt, timezone) : { ok: true as const, value: null };
    if (!start.ok) return setTimeError(`Starts: ${start.message}`);
    setTimeError("");
    saveFeedback.clear();
    const saved = await create("/events", {
      type, title, startsAt: start.value, timezone: zoneToSave(timezone, eventTimeZones.defaultZone, Boolean(startsAt)), status: "draft", currency: "USD",
      ...(allowDuplicate ? { allowDuplicate: true } : {})
    }, "POST", undefined, "inline").catch(saveFeedback.report);
    if (!saved) return;
    const repeatId = repeatedEventId(saved);
    if (repeatId) {
      setRepeat({ eventId: repeatId });
      openWorkspace("events", repeatId);
      return;
    }
    setRepeat(null);
    if (type === "gig") captureBandEvent("show_created", { status: "draft" });
    setTitle((current) => current === title ? "" : current);
    if (typeof saved === "object" && "id" in saved && typeof saved.id === "string") setCreatedEventId(saved.id);
  }
  async function addEvent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await saveEvent(false);
  }
  const repeatNotice = repeat ? <div className="mt-3 rounded-xl border border-[var(--warning)]/30 bg-[var(--warning)]/10 p-4 text-sm text-[var(--warning)]">
    <p id="repeat-show-notice" role="status" tabIndex={-1}>This show is already on the list. Add another only if you mean to keep a second copy.</p>
    {saveFeedback.alert}
    <button type="button" disabled={busy} className="sb-btn-secondary mt-3 min-h-11" onClick={() => void saveEvent(true)}>Add another with this name and time</button>
  </div> : null;
  const emptyCalendar = eventsAvailable && events.length === 0;
  return <div className={emptyCalendar ? "max-w-2xl" : "grid grid-cols-1 gap-5 lg:grid-cols-[340px_minmax(0,1fr)]"}>
    <SurfaceCard id="ops-add-event" className="order-2 scroll-mt-20 lg:order-1">
      <h2 id={emptyCalendar ? "upcoming-shows" : undefined} tabIndex={-1} className="font-semibold">Add an event</h2>
      <p className="mt-1 text-sm text-[var(--text-muted)]">Add a show, rehearsal or other date. When you confirm a show with a start time and venue, BandDuder prepares promotion drafts for you to approve.</p>
      <form className="mt-5 space-y-4" onSubmit={addEvent} onChange={saveFeedback.clear}>
        <label><span className="sb-label">Event type</span><select className="sb-select mt-1.5" value={type} onChange={(event) => setType(event.target.value)}>{["gig","rehearsal","studio","release","promotion","travel","meeting"].map((value) => <option key={value}>{value}</option>)}</select></label>
        <label><span className="sb-label">Title</span><input required className="sb-input mt-1.5 min-h-11" value={title} onChange={(event) => { setTitle(event.target.value); setRepeat(null); }} /></label>
        <label><span className="sb-label">Starts</span><input type="datetime-local" className="sb-input mt-1.5 min-h-11 min-w-0" value={startsAt} onChange={(event) => { setStartsAt(event.target.value); setTimeError(""); setRepeat(null); }} /></label>
        <label>
          <span className="sb-label">Show timezone</span>
          <select aria-label="Show timezone" className="sb-select mt-1.5 min-h-11" value={timezone} onChange={(event) => {
            setTimezone(event.target.value);
            setTimeError("");
            setRepeat(null);
          }}>
            {timeZoneOptions(eventTimeZones.defaultZone, eventTimeZones.choices)}
          </select>
        </label>
        {timeError ? <p role="alert" className="text-sm text-[var(--danger)]">{timeError} No event was saved.</p> : null}
        {repeatIsListed ? null : repeatNotice}
        {repeat ? null : saveFeedback.alert}
        <button disabled={busy} className="sb-btn-primary min-h-11"><Plus className="h-4 w-4" /> Add event</button>
      </form>
      <ConflictWarning conflicts={createdEvent?.conflicts} />
    </SurfaceCard>
    {!emptyCalendar && <SurfaceCard className="order-1 lg:order-2">
      <h2 id="upcoming-shows" tabIndex={-1} className="font-semibold">Upcoming and active</h2>
      <div className="mt-4 space-y-4">
        {events.map((event) => <EventCard accessState={accessState} eventTimeZones={eventTimeZones} key={event.id} event={event} readiness={byEvent.get(event.id) ?? null} members={activeMembers} everyoneInactive={members.length > 0 && !activeMembers.length} contacts={contacts} venues={venues} setlists={setlists} focusOpen={focusEventId === event.id && (focusField === "setlist" || focusField === "details")} busy={busy} create={create} openWorkspace={openWorkspace}>{repeat?.eventId === event.id ? repeatNotice : null}</EventCard>)}
        {!eventsAvailable ? <p role="alert" className="text-sm text-[var(--warning)]">Events could not be loaded. Refresh to try again.</p> : null}
      </div>
    </SurfaceCard>}
  </div>;
}

function EventCard({ accessState, children, event, eventTimeZones, readiness, members, everyoneInactive, contacts, venues, setlists, focusOpen, busy, create, openWorkspace }: { accessState: OperationsAccessState; children?: ReactNode; event: BandEvent; eventTimeZones: EventTimeZones; readiness: ShowReadiness | null; members: BandMember[]; everyoneInactive: boolean; contacts: Contact[]; venues: Venue[]; setlists: Setlist[]; focusOpen: boolean; busy: boolean; create: Mutate; openWorkspace: OpenWorkspace }) {
  const [detailsOpen, setDetailsOpen] = useState(focusOpen);
  const [rejectedVersion, setRejectedVersion] = useState<string>();
  const [showConflict, setShowConflict] = useState(false);
  // Reset both drafts only when the replacement facts arrive. Ordinary saves
  // must keep corrections typed while the request was in flight.
  const editorKey = rejectedVersion !== event.updatedAt ? rejectedVersion : undefined;
  useEffect(() => {
    if (showConflict && editorKey) document.getElementById(`show-conflict-${event.id}`)?.focus();
  }, [event.id, showConflict, editorKey]);
  // A workspace refresh can replace event while either form still holds an unsaved edit.
  const drafts = useRef<Partial<Record<ShowEditor, { version: string }>>>({});
  const localSave = useRef<{ from: string; to: string } | null>(null);
  useEffect(() => {
    // Include edits made after our PATCH returned but before the workspace caught up.
    // A different version may include a bandmate's write and must not advance a draft.
    const saved = localSave.current;
    if (!saved || saved.to !== event.updatedAt) return;
    for (const pending of Object.values(drafts.current)) {
      if (pending.version === saved.from) pending.version = saved.to;
    }
    localSave.current = null;
  }, [event.updatedAt]);
  function editorActions(editor: ShowEditor): ShowEditorActions {
    return {
      onEdit() {
        const version = drafts.current[editor]?.version ?? event.updatedAt;
        if (version) drafts.current[editor] = { version };
      },
      saveShow: (fields) => saveShow(editor, fields)
    };
  }
  async function saveShow(editor: ShowEditor, fields: Record<string, unknown>) {
    const draft = drafts.current[editor];
    const expectedUpdatedAt = draft?.version ?? event.updatedAt;
    setShowConflict(false);
    try {
      const saved = await create(`/events/${event.id}`, { ...fields, expectedUpdatedAt }, "PATCH", undefined, "inline");
      if (drafts.current[editor] === draft) delete drafts.current[editor];
      const next = eventVersionFromWrite(saved);
      if (next && expectedUpdatedAt) localSave.current = { from: expectedUpdatedAt, to: next };
      return saved;
    } catch (err) {
      if (isStaleShowError(err)) {
        drafts.current = {};
        setRejectedVersion(expectedUpdatedAt);
        setShowConflict(true);
        setDetailsOpen(true);
      }
      throw err;
    }
  }
  useEffect(() => { if (focusOpen) setDetailsOpen(true); }, [focusOpen]);
  const available = members.filter((member) => event.participants.find((participant) => participant.bandMember.id === member.id)?.response === "available").length;
  const next = readiness ? eventReadinessNextAction(event.id, readiness.gaps) : null;
  const nextStep = next ? lineupStepForAccess(next.code, accessState) ?? next.nextAction : readiness?.nextAction;
  return <article id={`event-${event.id}`} className="rounded-xl border border-[var(--border)] p-4">
    <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="font-medium [overflow-wrap:anywhere]">{event.title}</p><p className="mt-1 text-xs capitalize text-[var(--text-muted)] [overflow-wrap:anywhere]">{event.type} · {formatRecordedShowTime(event.startsAt, event.timezone)}{event.venue?.name ? ` · ${event.venue.name}` : event.locationName ? ` · ${event.locationName}` : ""}</p></div><Badge className="shrink-0" variant={event.status === "confirmed" ? "success" : "neutral"}>{event.status}</Badge></div>
    {children}
    {showConflict ? (
      <div id={`show-conflict-${event.id}`} role="alert" tabIndex={-1} className="mt-3 space-y-1 text-sm focus:outline-2 focus:outline-offset-2 focus:outline-[var(--accent)]">
        <p className="text-[var(--warning)]">{SHOW_STALE_WRITE_MESSAGE}</p>
        {editorKey ? (
          <p className="[overflow-wrap:anywhere]">
            {event.timezone && <>Show timezone: {event.timezone}. </>}
            Load-in: {event.loadInAt ? formatRecordedShowTime(event.loadInAt, event.timezone || eventTimeZones.defaultZone) : "Not recorded"}
          </p>
        ) : <p>{busy ? "Loading the latest details…" : "Reload the page to see the latest details."}</p>}
      </div>
    ) : null}
    {event.type === "gig" && (event.status === "confirmed" || event.status === "completed") ? (
      <a className="sb-btn-secondary mt-3 min-h-11" href={showPromotionHref(event.id)}>
        {event.status === "completed" ? "Review show promotion" : "Promote this show"}
      </a>
    ) : null}
    {event.type === "gig" && event.status !== "cancelled" && event.status !== "completed" ? (
      <ShowPromotionNextStep key={editorKey} event={event} eventTimeZones={eventTimeZones} venues={venues} busy={busy} {...editorActions("card")} />
    ) : null}
    <ConflictWarning conflicts={event.conflicts} />
    <p className="mt-3 text-xs text-[var(--text-muted)]">Availability: {available}/{members.length} active members available</p>
    {readiness ? <div className="mt-4 rounded-lg bg-[var(--surface-subtle)] p-3"><div className="flex flex-wrap items-center gap-2"><Badge variant={readiness.status === "ready" ? "success" : readiness.status === "attention" ? "warning" : "danger"}>{readiness.status.replaceAll("_", " ")}</Badge><span className="text-sm font-semibold">{readiness.score}/100</span><span className="text-xs text-[var(--text-muted)]">{readiness.confidenceLabel} confidence</span></div><p className="mt-2 text-sm">{readiness.headline}</p>{nextStep ? <p className="mt-2 text-sm font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]" id={`event-next-action-${event.id}`} tabIndex={-1} data-testid={`event-next-action-${event.id}`}>Next: {nextStep}</p> : null}<div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">{readiness.categories.map((category) => <div key={category.category} className="px-2 py-1.5"><p className="text-xs capitalize text-[var(--text-muted)]">{category.category}</p><p className="text-xs font-medium">{category.score}/{category.maxScore}</p></div>)}</div>{readiness.gaps.length ? <ul className="mt-3 space-y-1.5 text-xs text-[var(--text-muted)]">{readiness.gaps.slice(0, 4).map((gap) => <li key={gap.code}><span className={gap.severity === "high" ? "text-red-300" : "text-[var(--text-secondary)]"}>{gap.title}:</span> {lineupStepForAccess(gap.code, accessState) ?? gap.nextAction}</li>)}</ul> : null}<div className="mt-3 flex flex-wrap gap-2">{readiness.gaps.some((gap) => gap.code === "advance_missing") && event.startsAt ? <button type="button" className="sb-btn-secondary" disabled={busy} onClick={() => void create(`/events/${event.id}/generate-advance`, {}).catch(() => undefined)}>Generate advance checklist</button> : null}{next?.code === "setlist_missing" ? <button type="button" className="sb-btn-secondary" onClick={() => openWorkspace("events", event.id, "setlist")}>Attach a setlist</button> : null}{next?.code === "setlist_duration_incomplete" ? <button type="button" className="sb-btn-secondary" onClick={() => openWorkspace("music")}>Fix song durations</button> : null}{next?.code === "deposit_unpaid" ? <button type="button" className="sb-btn-secondary" onClick={() => openWorkspace("deals", event.id, "money")}>Open invoices</button> : null}{accessState === "manage" && (next?.code === "no_active_lineup" || next?.code === "lineup_all_inactive") ? <a className="sb-btn-secondary" href={BAND_MEMBERS_HREF}>{showControlActionLabel(next.code)}</a> : null}</div></div> : null}
    {event.type === "gig" ? <div className="mt-4 flex flex-wrap gap-2"><a className="sb-btn-secondary w-fit" href={`/show-day?eventId=${encodeURIComponent(event.id)}`}>Show day</a><a className="sb-btn-secondary w-fit" href={`/operations/events/${event.id}`}>Open day-of view</a></div> : null}
    <details className="mt-4 border-t border-[var(--border)] pt-3" open={detailsOpen} onToggle={(toggle) => setDetailsOpen(toggle.currentTarget.open)}><summary className="cursor-pointer text-sm font-medium text-[var(--accent)]">Manage readiness details</summary><EventDetailsEditor key={editorKey} {...editorActions("details")} accessState={accessState} event={event} eventTimeZones={eventTimeZones} members={members} everyoneInactive={everyoneInactive} contacts={contacts} venues={venues} setlists={setlists} busy={busy} create={create} /></details>
  </article>;
}

function gigVenueLabel(event: BandEvent) {
  return event.locationName?.trim() || event.venue?.name.trim() || "";
}

// A late refusal belongs to the submitted schedule, even if the venue changed while saving.
function useShowFeedback(startsAt: string, endsAt: string, timezone: string) {
  const [failure, setFailure] = useState<{ startsAt: string; endsAt: string; timezone: string; error: unknown }>();
  const error = failure?.error;
  const conflict = !!failure && isHoldConflict(error);
  const canOverride = conflict && failure?.startsAt === startsAt && failure.endsAt === endsAt && failure.timezone === timezone;
  const message = !failure ? null : !conflict ? saveFailureMessage(error) : canOverride ? error.message
    : "Show not saved. The previous date had a conflict. Save again to check the new time.";
  return {
    canOverride,
    alert: failure ? (
      <p role="alert" tabIndex={-1} ref={focusSaveError} className={conflict ? "text-sm text-[var(--warning)]" : "text-sm text-[var(--danger)]"}>
        {message}
      </p>
    ) : null,
    clear: () => setFailure(undefined),
    // Stale edits are handled by the event card once the replacement details arrive.
    report: (error: unknown) => setFailure(isStaleShowError(error) ? undefined : { startsAt, endsAt, timezone, error })
  };
}

function ShowPromotionNextStep({ event, eventTimeZones, venues, busy, onEdit, saveShow }: ShowEditorActions & { event: BandEvent; eventTimeZones: EventTimeZones; venues: Venue[]; busy: boolean }) {
  const zoneDefault = event.timezone?.trim() && isValidIanaTimeZone(event.timezone) ? event.timezone : eventTimeZones.defaultZone;
  const [confirmed, setConfirmed] = useRecorded(event.status === "confirmed");
  const [venueId, setVenueId] = useRecorded(event.venueId ?? "");
  const [locationName, setLocationName] = useRecorded(event.locationName ?? "");
  const [startsAt, setStartsAt] = useRecorded(localDateTime(event.startsAt, zoneDefault));
  const [endsAt, setEndsAt] = useRecorded(localDateTime(event.endsAt, zoneDefault));
  const [timezone, setTimezone] = useRecorded(zoneDefault);
  const zones = useZoneChoices(eventTimeZones.choices);
  const [timeError, setTimeError] = useState("");
  const saveFeedback = useShowFeedback(startsAt, endsAt, timezone);
  const ready = event.status === "confirmed" && Boolean(event.startsAt && event.timezone && gigVenueLabel(event));
  if (ready) return null;
  async function saveNextStep(submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    // Moving the show to another zone keeps the hours of the whole day, as Manage readiness details does.
    const moved = timezone !== zoneDefault;
    const rest = (value?: string | null) => moved ? localDateTime(value, zoneDefault) : "";
    const times = convertEventTimes({
      startsAt, endsAt, loadInAt: rest(event.loadInAt), soundcheckAt: rest(event.soundcheckAt), doorsAt: rest(event.doorsAt),
      setAt: rest(event.setAt), curfewAt: rest(event.curfewAt)
    }, timezone);
    if (!times.ok) return setTimeError(times.message);
    setTimeError("");
    setLocationName(locationName.trim());
    try {
      await saveShow({
        status: confirmed ? "confirmed" : event.status,
        venueId: venueId || null,
        locationName: locationName.trim() || null,
        // A time this card does not have is left out, never cleared.
        ...(moved && Object.fromEntries(Object.entries(times.value).filter(([, time]) => time))),
        startsAt: times.value.startsAt,
        endsAt: times.value.endsAt,
        timezone: zoneToSave(timezone, eventTimeZones.defaultZone, Boolean(event.timezone || startsAt || endsAt)),
        ...(saveFeedback.canOverride && { acknowledgeConflicts: true })
      });
      saveFeedback.clear();
    } catch (err) {
      saveFeedback.report(err);
    }
  }
  return <form className="mt-4 space-y-3 rounded-lg bg-[var(--surface-subtle)] p-3" onSubmit={saveNextStep} onChange={() => { onEdit(); saveFeedback.clear(); }} data-testid={`show-promotion-next-${event.id}`}>
    <p id={`show-confirmation-${event.id}`} tabIndex={-1} className="text-sm font-medium">Confirm this show and add the venue to prepare promotion drafts.</p>
    <p className="text-xs text-[var(--text-muted)]">Nothing posts or sends. Drafts wait for your approval.</p>
    <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="min-h-11 min-w-11" checked={confirmed} onChange={(change) => setConfirmed(change.target.checked)} /> This show is confirmed</label>
    <label><span className="sb-label">Venue</span><select aria-label={`Venue for ${event.title}`} className="sb-select mt-1.5 min-h-11" value={venueId} onChange={(change) => setVenueId(change.target.value)}><option value="">No saved venue</option>{venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name} · {venue.city}</option>)}</select></label>
    <label><span className="sb-label">Venue name</span><input aria-label={`Venue name for ${event.title}`} className="sb-input mt-1.5 min-h-11" value={locationName} onChange={(change) => setLocationName(change.target.value)} placeholder="Room, club, or festival stage" /></label>
    <label><span className="sb-label">Starts</span><input aria-label={`Starts for ${event.title}`} type="datetime-local" className="sb-input mt-1.5 min-h-11 min-w-0" value={startsAt} onChange={(change) => { setStartsAt(change.target.value); setTimeError(""); }} /></label>
    <label><span className="sb-label">Ends</span><input aria-label={`Ends for ${event.title}`} type="datetime-local" className="sb-input mt-1.5 min-h-11 min-w-0" value={endsAt} onChange={(change) => { setEndsAt(change.target.value); setTimeError(""); }} /></label>
    <label><span className="sb-label">Show timezone</span><select ref={zones.setPicker} aria-label={`Timezone for ${event.title}`} className="sb-select mt-1.5 min-h-11" value={timezone} onChange={(change) => { setTimezone(change.target.value); setTimeError(""); }}>{timeZoneOptions(zoneDefault, zones.choices)}</select></label>
    {timeError ? <p role="alert" className="text-sm text-red-200">{timeError} No event changes were saved.</p> : null}
    {saveFeedback.alert}
    <button className="sb-btn-primary min-h-11" disabled={busy || !event.updatedAt}>{saveFeedback.canOverride ? "Save despite conflicts" : confirmed ? "Confirm show and prepare drafts" : "Save show details"}</button>
  </form>;
}

function localDateTime(value?: string | null, timezone?: string | null) { if (!value) return ""; const result = instantToDateTimeLocal(value, timezone); return result.ok ? result.value : ""; }
function dollars(value?: number | null) { return value == null ? "" : (value / 100).toFixed(2); }

const eventDateTimeLabels = {
  startsAt: "Event start",
  endsAt: "Event end",
  loadInAt: "Load-in",
  soundcheckAt: "Soundcheck",
  doorsAt: "Doors",
  setAt: "Set time",
  curfewAt: "Curfew"
} as const;

type EventDateTimeName = keyof typeof eventDateTimeLabels;
type EventDateTimeValues = Record<EventDateTimeName, string>;

function initialEventTimeError(event: BandEvent) {
  if (event.timezone && !isValidIanaTimeZone(event.timezone)) return "Pick a timezone such as America/Chicago.";
  for (const [name, label] of Object.entries(eventDateTimeLabels) as [EventDateTimeName, string][]) {
    const value = event[name];
    if (!value) continue;
    const result = instantToDateTimeLocal(value, event.timezone);
    if (!result.ok) return `${label}: ${result.message}`;
  }
  return "";
}

function convertEventTimes(values: EventDateTimeValues, timezone: string) {
  const zone = timezone.trim() || null;
  if (zone && !isValidIanaTimeZone(zone)) return { ok: false as const, message: "Pick a timezone such as America/Chicago." };
  const converted = {} as Record<EventDateTimeName, string | null>;
  for (const [name, label] of Object.entries(eventDateTimeLabels) as [EventDateTimeName, string][]) {
    const value = values[name];
    if (!value) { converted[name] = null; continue; }
    const result = dateTimeLocalToIso(value, zone);
    if (!result.ok) return { ok: false as const, message: `${label}: ${result.message}` };
    converted[name] = result.value;
  }
  if (converted.startsAt && converted.endsAt && new Date(converted.endsAt) <= new Date(converted.startsAt)) {
    return { ok: false as const, message: "Event end must be after the event start." };
  }
  return { ok: true as const, value: converted };
}

function EventDetailsEditor({ onEdit, saveShow, accessState, event, eventTimeZones, members, everyoneInactive, contacts, venues, setlists, busy, create }: ShowEditorActions & { accessState: OperationsAccessState; event: BandEvent; eventTimeZones: EventTimeZones; members: BandMember[]; everyoneInactive: boolean; contacts: Contact[]; venues: Venue[]; setlists: Setlist[]; busy: boolean; create: Mutate }) {
  // A show with no recorded zone reads on the band's clock, so the times shown are the times saved.
  const recordedZone = event.timezone?.trim() || eventTimeZones.defaultZone;
  const [status, setStatus] = useRecorded(event.status);
  const [venueId, setVenueId] = useRecorded(event.venueId ?? "");
  const [locationName, setLocationName] = useRecorded(event.locationName ?? "");
  const [address, setAddress] = useRecorded(event.address ?? "");
  const [contactId, setContactId] = useRecorded(event.contactId ?? "");
  const [setlistId, setSetlistId] = useRecorded(event.setlistId ?? "");
  const [startsAt, setStartsAt] = useRecorded(localDateTime(event.startsAt, recordedZone));
  const [endsAt, setEndsAt] = useRecorded(localDateTime(event.endsAt, recordedZone));
  const [timezone, setTimezone] = useRecorded(recordedZone);
  const zones = useZoneChoices(eventTimeZones.choices);
  const [loadInAt, setLoadInAt] = useRecorded(localDateTime(event.loadInAt, recordedZone));
  const [soundcheckAt, setSoundcheckAt] = useRecorded(localDateTime(event.soundcheckAt, recordedZone));
  const [doorsAt, setDoorsAt] = useRecorded(localDateTime(event.doorsAt, recordedZone));
  const [setAt, setSetAt] = useRecorded(localDateTime(event.setAt, recordedZone));
  const [curfewAt, setCurfewAt] = useRecorded(localDateTime(event.curfewAt, recordedZone));
  const [timeError, setTimeError] = useState(() => initialEventTimeError(event));
  const [guarantee, setGuarantee] = useRecorded(dollars(event.guaranteeMinor));
  const [deposit, setDeposit] = useRecorded(dollars(event.depositMinor));
  const [productionNotes, setProductionNotes] = useRecorded(event.productionNotes ?? "");
  const [stagePlotUrl, setStagePlotUrl] = useRecorded(event.stagePlotUrl ?? "");
  const [inputListUrl, setInputListUrl] = useRecorded(event.inputListUrl ?? "");
  const [techRiderUrl, setTechRiderUrl] = useRecorded(event.techRiderUrl ?? "");
  const saveFeedback = useShowFeedback(startsAt, endsAt, timezone);
  const [afterShowReceipt, setAfterShowReceipt] = useState(event.updatedAt);
  useEffect(() => { setAfterShowReceipt(event.updatedAt); }, [event.updatedAt]);
  const field = (label: string, value: string, setValue: (value: string) => void) => <label><span className="sb-label">{label}</span><input aria-label={`${label} for ${event.title}`} aria-invalid={Boolean(timeError)} type="datetime-local" className="sb-input mt-1.5" value={value} onChange={(change) => { setValue(change.target.value); setTimeError(""); }} /></label>;
  async function saveDetails(submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    const times = convertEventTimes({ startsAt, endsAt, loadInAt, soundcheckAt, doorsAt, setAt, curfewAt }, timezone);
    if (!times.ok) return setTimeError(times.message);
    const guaranteeParsed = parseCurrencyToMinor(guarantee);
    if (!guaranteeParsed.ok) return setTimeError(guaranteeParsed.message);
    const depositParsed = parseCurrencyToMinor(deposit);
    if (!depositParsed.ok) return setTimeError(depositParsed.message);
    setTimeError("");
    setLocationName(locationName.trim());
    try {
      const saved = await saveShow({
        status, venueId: venueId || null, locationName: locationName.trim() || null, address: address || null,
        contactId: contactId || null, setlistId: setlistId || null, ...times.value, timezone: zoneToSave(timezone, eventTimeZones.defaultZone, Boolean(event.timezone || Object.values(times.value).some(Boolean))),
        guaranteeMinor: guaranteeParsed.amountMinor, depositMinor: depositParsed.amountMinor, productionNotes: productionNotes || null,
        stagePlotUrl: stagePlotUrl || null, inputListUrl: inputListUrl || null, techRiderUrl: techRiderUrl || null,
        ...(saveFeedback.canOverride && { acknowledgeConflicts: true })
      });
      saveFeedback.clear();
      const next = eventVersionFromWrite(saved);
      if (next) setAfterShowReceipt(next);
    } catch (err) {
      saveFeedback.report(err);
    }
  }

  return <div className="mt-4 space-y-5">
    <div>
      <p className="sb-label">Recorded lineup availability</p>
      {accessState === "manage" && members.length > 0 ? <p className="mt-1 text-xs text-[var(--text-muted)]">You can record a bandmate’s answer here. The audit records your account as the recorder.</p> : null}
      {members.length ? <div className="mt-2 grid gap-2 sm:grid-cols-2">{members.map((member) => { const response = event.participants.find((participant) => participant.bandMember.id === member.id)?.response ?? "unknown"; return <label key={member.id} className="rounded-lg border border-[var(--border)] p-2"><span className="text-sm">{member.name}</span><select aria-label={`Availability for ${member.name} at ${event.title}`} className="sb-select mt-1.5" value={response} disabled={busy} onChange={(change) => void create(`/events/${event.id}/participants`, { bandMemberId: member.id, response: change.target.value }).catch(() => undefined)}>{["unknown","available","tentative","unavailable"].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>; })}</div> : (
        <p className="mt-2 text-sm text-[var(--text-muted)]">
          {everyoneInactive ? "Every recorded person is inactive." : "No people are recorded yet."}{" "}
          {lineupStepForAccess(everyoneInactive ? "lineup_all_inactive" : "no_active_lineup", accessState) ?? (
            <>Open <a href={BAND_MEMBERS_HREF} className="inline-flex min-h-11 items-center text-[var(--accent)] underline">Band profile</a> and tap {everyoneInactive ? "Reactivate" : "Add member"} for each person who plays. Then come back here to record who is available.</>
          )}
        </p>
      )}
    </div>
    <form className="space-y-4" onSubmit={saveDetails} onChange={() => { onEdit(); saveFeedback.clear(); }}>
      <div className="grid gap-3 sm:grid-cols-2"><label><span className="sb-label">Status</span><select aria-label={`Status for ${event.title}`} className="sb-select mt-1.5" value={status} onChange={(change) => setStatus(change.target.value)}>{["draft","hold","confirmed","completed","cancelled"].map((value) => <option key={value}>{value}</option>)}</select></label><label><span className="sb-label">Venue</span><select aria-label={`Venue for ${event.title}`} className="sb-select mt-1.5" value={venueId} onChange={(change) => setVenueId(change.target.value)}><option value="">No saved venue</option>{venues.map((venue) => <option key={venue.id} value={venue.id}>{venue.name} · {venue.city}</option>)}</select></label><label><span className="sb-label">Location name</span><input aria-label={`Location name for ${event.title}`} className="sb-input mt-1.5" value={locationName} onChange={(change) => setLocationName(change.target.value)} placeholder="Client site, festival stage, or room" /></label><label><span className="sb-label">Address</span><input aria-label={`Address for ${event.title}`} className="sb-input mt-1.5" value={address} onChange={(change) => setAddress(change.target.value)} /></label><label><span className="sb-label">Day-of contact</span><select aria-label={`Day-of contact for ${event.title}`} className="sb-select mt-1.5" value={contactId} onChange={(change) => setContactId(change.target.value)}><option value="">No contact attached</option>{contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.fullName}{contact.role ? ` · ${contact.role}` : ""}</option>)}</select></label><label><span className="sb-label">Setlist</span><select id={`event-setlist-${event.id}`} aria-label={`Setlist for ${event.title}`} className="sb-select mt-1.5" value={setlistId} onChange={(change) => setSetlistId(change.target.value)}><option value="">No setlist attached</option>{setlists.map((setlist) => <option key={setlist.id} value={setlist.id}>{setlist.name} · {setlist.items.length} items · {catalogSourceLabel(setlist.sourceKey)}</option>)}</select></label></div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{field("Event start", startsAt, setStartsAt)}{field("Event end", endsAt, setEndsAt)}<label><span className="sb-label">Show timezone</span><select ref={zones.setPicker} aria-label={`Event timezone for ${event.title}`} aria-invalid={Boolean(timeError)} className="sb-select mt-1.5" value={timezone} onChange={(change) => { setTimezone(change.target.value); setTimeError(""); }}>{timeZoneOptions(recordedZone, zones.choices)}</select><span className="mt-1 block text-xs text-[var(--text-muted)]">Calendar and show times use this timezone even if your phone is set somewhere else.</span></label>{field("Load-in", loadInAt, setLoadInAt)}{field("Soundcheck", soundcheckAt, setSoundcheckAt)}{field("Doors", doorsAt, setDoorsAt)}{field("Set time", setAt, setSetAt)}{field("Curfew", curfewAt, setCurfewAt)}</div>
      <div className="grid gap-3 sm:grid-cols-2"><label><span className="sb-label">Guarantee (USD)</span><input aria-label={`Guarantee for ${event.title}`} className="sb-input mt-1.5" type="number" min="0" step="0.01" value={guarantee} onChange={(change) => setGuarantee(change.target.value)} /></label><label><span className="sb-label">Deposit (USD)</span><input aria-label={`Deposit for ${event.title}`} className="sb-input mt-1.5" type="number" min="0" step="0.01" value={deposit} onChange={(change) => setDeposit(change.target.value)} /></label></div>
      <label><span className="sb-label">Production notes</span><textarea aria-label={`Production notes for ${event.title}`} className="sb-input mt-1.5 min-h-24" value={productionNotes} onChange={(change) => setProductionNotes(change.target.value)} placeholder="Backline, power, PA, stage dimensions, changeover, or known constraints" /></label>
      <div className="grid gap-3 sm:grid-cols-3"><label><span className="sb-label">Stage plot URL</span><input aria-label={`Stage plot URL for ${event.title}`} className="sb-input mt-1.5" type="url" value={stagePlotUrl} onChange={(change) => setStagePlotUrl(change.target.value)} placeholder="https://" /></label><label><span className="sb-label">Input list URL</span><input aria-label={`Input list URL for ${event.title}`} className="sb-input mt-1.5" type="url" value={inputListUrl} onChange={(change) => setInputListUrl(change.target.value)} placeholder="https://" /></label><label><span className="sb-label">Tech rider URL</span><input aria-label={`Tech rider URL for ${event.title}`} className="sb-input mt-1.5" type="url" value={techRiderUrl} onChange={(change) => setTechRiderUrl(change.target.value)} placeholder="https://" /></label></div>
      {timeError ? <p role="alert" tabIndex={-1} ref={focusSaveError} className="text-sm text-[var(--danger)]">{timeError} No event changes were saved. Correct the details and try again.</p> : null}
      {saveFeedback.alert}
      <button className="sb-btn-primary" disabled={busy || !event.updatedAt}>{saveFeedback.canOverride ? "Save despite conflicts" : "Save event details"}</button>
    </form>
    {event.type === "gig" ? <EventAfterShowEditor event={event} expectedUpdatedAt={afterShowReceipt} onReceipt={setAfterShowReceipt} busy={busy} create={create} /> : null}
    {event.type === "gig" ? <EventLogistics event={event} busy={busy} create={create} /> : null}
  </div>;
}

function focusAfterShowError(node: HTMLParagraphElement | null) {
  if (!node) return;
  node.focus({ preventScroll: true });
  // Keep the entered attendance and the rejected save together on a phone.
  node.closest("form")?.scrollIntoView({ block: "center" });
}

function EventAfterShowEditor({ event, expectedUpdatedAt, onReceipt, busy, create }: { event: BandEvent; expectedUpdatedAt: string | undefined; onReceipt: (value: string) => void; busy: boolean; create: Mutate }) {
  const write = afterShowWriteAllowed(event);
  const [attendance, setAttendance] = useState(event.attendance?.toString() ?? "");
  const [grossRevenue, setGrossRevenue] = useState(dollars(event.grossRevenueMinor));
  const [postShowNotes, setPostShowNotes] = useState(event.postShowNotes ?? "");
  const [relationshipOutcome, setRelationshipOutcome] = useState(event.relationshipOutcome ?? "");
  const [wrapError, setWrapError] = useState("");
  useEffect(() => {
    setAttendance(event.attendance?.toString() ?? "");
    setGrossRevenue(dollars(event.grossRevenueMinor));
    setPostShowNotes(event.postShowNotes ?? "");
    setRelationshipOutcome(event.relationshipOutcome ?? "");
  }, [event.attendance, event.grossRevenueMinor, event.postShowNotes, event.relationshipOutcome]);
  return <section className="rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-4" data-testid={`event-after-show-${event.id}`}>
    <h3 className="font-medium">After the show</h3>
    <p className="mt-1 text-xs text-[var(--text-muted)]">{write.reason} Leave an unknown blank. Saving event details will not overwrite these facts.</p>
    <form className="mt-4 space-y-3" onSubmit={(submit) => {
      submit.preventDefault();
      if (!expectedUpdatedAt || !write.allowed) return;
      const parsedAttendance = parseCount(attendance);
      if (!parsedAttendance.ok) { setWrapError(`${parsedAttendance.message} After-show facts were not saved.`); return; }
      const revenue = parseCurrencyToMinor(grossRevenue);
      if (!revenue.ok) { setWrapError(`${revenue.message} After-show facts were not saved.`); return; }
      setWrapError("");
      void create(`/events/${event.id}/after-show`, {
        expectedUpdatedAt,
        attendance: parsedAttendance.value,
        grossRevenueMinor: revenue.amountMinor,
        postShowNotes: postShowNotes.trim() || null,
        relationshipOutcome: relationshipOutcome.trim() || null
      }, "POST", undefined, "inline").then((saved) => {
        const next = eventVersionFromWrite(saved);
        if (next) onReceipt(next);
      }).catch(error => setWrapError(saveFailureMessage(error)));
    }}>
      <div className="grid gap-3 sm:grid-cols-2"><label><span className="sb-label">Attendance</span><input aria-label={`Attendance for ${event.title}`} className="sb-input mt-1.5" type="number" min="0" step="1" value={attendance} onChange={(change) => setAttendance(change.target.value)} /></label><label><span className="sb-label">Gross revenue ({event.currency})</span><input aria-label={`Gross revenue for ${event.title}`} className="sb-input mt-1.5" type="number" min="0" step="0.01" value={grossRevenue} onChange={(change) => setGrossRevenue(change.target.value)} /></label></div>
      <label className="block"><span className="sb-label">What happened and what should change?</span><textarea aria-label={`Post-show notes for ${event.title}`} className="sb-input mt-1.5 min-h-24" maxLength={5000} value={postShowNotes} onChange={(change) => setPostShowNotes(change.target.value)} placeholder="Draw, audience response, production issues, merch, promotion, and lessons for next time" /></label>
      <label className="block"><span className="sb-label">Buyer / venue relationship outcome</span><textarea aria-label={`Relationship outcome for ${event.title}`} className="sb-input mt-1.5 min-h-20" maxLength={1000} value={relationshipOutcome} onChange={(change) => setRelationshipOutcome(change.target.value)} placeholder="Invited back, requested follow-up, neutral, or relationship issue" /></label>
      {wrapError ? <p role="alert" tabIndex={-1} ref={focusAfterShowError} className="text-sm text-[var(--danger)]">{wrapError}</p> : null}
      {!expectedUpdatedAt ? <p role="alert" className="text-sm text-amber-200">Refresh before saving. BandDuder could not verify which after-show version you opened.</p> : null}
      <button type="submit" className="sb-btn-primary" disabled={busy || !expectedUpdatedAt || !write.allowed}>Save after-show facts</button>
    </form>
  </section>;
}

function logisticsStateLabel(state: NonNullable<BandEvent["logisticsAssessment"]>["channels"]["calendar"]["state"]) {
  if (state === "reconciled_external_effect") return "external effect observed";
  if (state === "reconciled_no_external_effect") return "no external effect found";
  if (state === "execution_in_progress") return "execution in progress";
  return state.replaceAll("_", " ");
}

function EventLogistics({ event, busy, create }: { event: BandEvent; busy: boolean; create: Mutate }) {
  const assessment = event.logisticsAssessment;
  const eligible = event.status === "confirmed" && Boolean(event.startsAt && event.endsAt && event.timezone) && Boolean(assessment?.eligible);
  const actionable = assessment ? [...assessment.preparableChannels, ...assessment.retryableChannels] : [];
  const canPrepare = eligible && actionable.length > 0;
  const calendarState = assessment?.channels.calendar.state ?? (event.calendarEventId ? "complete" : "not_prepared");
  const driveState = assessment?.channels.drive.state ?? (event.driveFolderUrl ? "complete" : "not_prepared");
  const manualReconciliation = [calendarState, driveState].some((state) => state === "execution_unknown" || state === "failed" || state === "executed_unlinked");
  const executionInProgress = [calendarState, driveState].some((state) => state === "execution_in_progress");
  const reconciledExternalEffect = [calendarState, driveState].some((state) => state === "reconciled_external_effect");
  const reconciledNoExternalEffect = [calendarState, driveState].some((state) => state === "reconciled_no_external_effect");
  const linkedDetailsChanged = (calendarState === "stale" && Boolean(event.calendarEventId)) || (driveState === "stale" && Boolean(event.driveFolderUrl));
  const simulatedExecution = [calendarState, driveState].some((state) => state === "simulated");
  const hasApprovalHistory = [calendarState, driveState].some((state) => ["pending", "approved", "execution_in_progress", "execution_unknown", "failed", "executed_unlinked", "reconciled_external_effect", "reconciled_no_external_effect"].includes(state));
  const badgeVariant = (state: typeof calendarState) => state === "complete" ? "success" : state === "reconciled_no_external_effect" ? "accent" : ["simulated", "pending", "approved", "execution_in_progress", "reconciled_external_effect"].includes(state) ? "warning" : ["execution_unknown", "failed", "rejected", "expired", "stale", "executed_unlinked"].includes(state) ? "danger" : "neutral";
  const channelNames = actionable.length ? [...new Set(actionable)].map((channel) => channel === "calendar" ? "Calendar" : "Drive") : ["Calendar", "Drive"];
  return <section data-testid={`event-logistics-${event.id}`} className="rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-4" aria-labelledby={`event-logistics-${event.id}`}>
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"><div><h3 id={`event-logistics-${event.id}`} className="font-medium">Calendar and Drive</h3><p className="mt-1 text-xs text-[var(--text-muted)]">Preparation creates reviewable approvals only. BandDuder will not call Google until someone approves and executes them in Approvals.</p></div>{assessment?.complete ? <Badge variant="success">connected</Badge> : null}</div>
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <div className="rounded-lg border border-[var(--border)] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium">Google Calendar</p><Badge variant={badgeVariant(calendarState)}>{logisticsStateLabel(calendarState)}</Badge></div>{event.calendarEventId ? <p className="mt-2 break-all text-xs text-[var(--text-muted)]">Event ID: <code className="text-[var(--text-secondary)]">{event.calendarEventId}</code></p> : <p className="mt-2 text-xs text-[var(--text-muted)]">No external Calendar event is linked yet.</p>}</div>
      <div className="rounded-lg border border-[var(--border)] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium">Google Drive</p><Badge variant={badgeVariant(driveState)}>{logisticsStateLabel(driveState)}</Badge></div>{sanitizeOperatorHref(event.driveFolderUrl) ? <a className="sb-btn-secondary mt-2 w-fit" href={sanitizeOperatorHref(event.driveFolderUrl)!} target="_blank" rel="noreferrer">Open Drive folder</a> : <p className="mt-2 text-xs text-[var(--text-muted)]">No Drive folder is linked yet.</p>}</div>
    </div>
    {!eligible ? <p className="mt-3 text-xs text-[var(--text-muted)]">Confirm the event and save its start, end, and timezone to draft the Calendar event.</p> : null}
    {simulatedExecution ? <p role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">This was a mock execution for local testing; no Google account was changed. Connect Google before preparing and executing the replacement approval.</p> : null}
    {executionInProgress ? <p role="status" className="mt-3 rounded-lg border border-blue-500/30 bg-blue-500/10 p-3 text-xs text-blue-100">The provider request is still inside its execution lease. Wait for the final result; BandDuder will not reconcile or replace it while the original call may still be running.</p> : null}
    {manualReconciliation ? <p role="alert" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">A provider attempt failed or could not be linked, so the outside action may still exist. Check Google and reconcile it manually; BandDuder will not retry automatically and risk a duplicate.</p> : null}
    {reconciledNoExternalEffect ? <p role="status" className="mt-3 rounded-lg border border-cyan-500/25 bg-cyan-500/10 p-3 text-xs text-cyan-100">A band member checked the provider and recorded that no external effect was found. A separate new approval can be prepared safely; the original request remains unchanged and cannot execute again.</p> : null}
    {reconciledExternalEffect ? <div role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100"><p>A band member observed an external object. That receipt does not claim the requested work succeeded or link the object to this event. Verify it in Google, then record a task for any follow-up or correction BandDuder cannot link here; BandDuder will not prepare a duplicate.</p><a className="sb-btn-secondary mt-2 w-fit" href="/tasks">Track manual follow-up</a></div> : null}
    {linkedDetailsChanged ? <p role="alert" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">The event changed after its Google record was linked. Update that existing Calendar event or Drive folder manually; BandDuder will not create a duplicate.</p> : null}
    {assessment && !assessment.complete && hasApprovalHistory ? <a className="sb-btn-secondary mt-3 w-fit" href="/approvals">Review approval history</a> : null}
    {canPrepare ? <button type="button" className="sb-btn-secondary mt-3" disabled={busy} onClick={() => void create(`/events/${event.id}/prepare-logistics-approvals`, {})}>Prepare {channelNames.join(" and ")} approval{channelNames.length === 1 ? "" : "s"}</button> : null}
  </section>;
}

function parseSongDuration(value: string) {
  if (!value.trim()) return null;
  const match = /^(\d{1,3}):([0-5]\d)$/.exec(value.trim());
  if (!match) return undefined;
  const seconds = Number(match[1]) * 60 + Number(match[2]);
  return seconds > 0 && seconds <= 7200 ? seconds : undefined;
}

function formatSongDuration(seconds: number | null | undefined) {
  if (!seconds) return "";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function lyricDocValue(value: string): { ok: true; url: string | null } | { ok: false } {
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, url: null };
  if (!isStrictHttpsUrl(trimmed)) return { ok: false };
  return { ok: true, url: trimmed };
}

async function downloadAgreementPdf(artistId: string, dealId: string, agreementId: string) {
  const response = await fetch(`${publicApiBaseUrl()}/deals/${encodeURIComponent(dealId)}/agreements/${encodeURIComponent(agreementId)}/pdf`, {
    credentials: "include",
    cache: "no-store",
    headers: { "x-artist-id": artistId }
  });
  if (!response.ok) throw new Error("The agreement PDF could not be downloaded.");
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "agreement.pdf";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type MusicSnapshot = { songs: Song[]; setlists: Setlist[]; events: BandEvent[]; readiness: ShowReadiness[] };

function MusicWorkspace({ available, ...props }: MusicSnapshot & { available: boolean; artistId: string | null; canManage: boolean; busy: boolean; create: Mutate; openWorkspace: OpenWorkspace }) {
  // Only a complete, band-bound read can replace the last usable snapshot.
  // Keep mounted editor state on a failed refresh; never present it as live.
  const { songs, setlists, events, readiness } = props;
  const [lastGood, setLastGood] = useState<MusicSnapshot | null>(() => available ? { songs, setlists, events, readiness } : null);
  if (available && (!lastGood || songs !== lastGood.songs || setlists !== lastGood.setlists || events !== lastGood.events || readiness !== lastGood.readiness)) {
    setLastGood({ songs, setlists, events, readiness });
  }
  const snapshot = available ? { songs, setlists, events, readiness } : lastGood;
  return <div className="space-y-4">
    {!available ? <p role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">{snapshot
      ? "The latest music workspace could not be confirmed. Your unfinished running orders are still here, but this is the last loaded view. Changes are paused until a successful refresh."
      : "Music and setlists could not be loaded for this band. Refresh to try again; an unavailable list does not mean the band has no songs or sets."}</p> : null}
    {snapshot ? <Music {...props} {...snapshot} canManage={props.canManage && available} /> : null}
  </div>;
}

/** Active songs only. Returns a new list and does not change the server snapshot. */
export function activeSongsForLyricLibrary<T extends { active?: boolean | null }>(songs: readonly T[]): T[] {
  return songs.filter((song) => song.active !== false);
}

function Music({ artistId, canManage, songs, setlists, events, readiness, busy, create, openWorkspace }: { artistId: string | null; canManage: boolean; songs: Song[]; setlists: Setlist[]; events: BandEvent[]; readiness: ShowReadiness[]; busy: boolean; create: Mutate; openWorkspace: OpenWorkspace }) {
  const [title, setTitle] = useState("");
  const [duration, setDuration] = useState("");
  const [lyricDoc, setLyricDoc] = useState("");
  const [setName, setSetName] = useState("");
  const [missingLyricsOnly, setMissingLyricsOnly] = useState(false);
  const [lyricsBandId, setLyricsBandId] = useState(artistId);
  const parsedDuration = parseSongDuration(duration);
  const catalogStatus = describeWorkspaceCatalogStatus({
    songs: songs.map((song) => ({ sourceKey: song.sourceKey ?? null })),
    setlists: setlists.map((setlist) => ({ sourceKey: setlist.sourceKey ?? null }))
  });
  const vaultFraming = catalogWorkspaceUsesVaultFraming(catalogStatus);
  const lyricSongs = activeSongsForLyricLibrary(songs);
  const lyricGapCount = missingLyricsCount(lyricSongs);
  if (lyricsBandId !== artistId) {
    setLyricsBandId(artistId);
    if (missingLyricsOnly) setMissingLyricsOnly(false);
  } else if (lyricGapCount === 0 && missingLyricsOnly) {
    setMissingLyricsOnly(false);
  }
  const missingLyricsOnlyActive = lyricsBandId === artistId && lyricGapCount > 0 && missingLyricsOnly;
  const librarySongs = missingLyricsOnlyActive
    ? lyricSongs.filter((song) => {
      const coverage = songLyricCoverage(song);
      return !coverage.hasLyrics && !coverage.hasDoc;
    })
    : songs;
  const missingLyrics = missingLyricsLabel(lyricGapCount);
  function addSong(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (parsedDuration === undefined) return;
    const doc = lyricDocValue(lyricDoc);
    if (!doc.ok) return;
    void create("/songs", { title, durationSeconds: parsedDuration, lyricsUrl: doc.url, active: true }).then(() => {
      setTitle((current) => current === title ? "" : current);
      setDuration((current) => current === duration ? "" : current);
      setLyricDoc((current) => current === lyricDoc ? "" : current);
    }).catch(() => undefined);
  }
  return <div className="space-y-5">
    <CatalogImportForm artistId={artistId} canManage={canManage} />
    <div className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-[minmax(300px,0.8fr)_minmax(520px,1.2fr)]">
    <SurfaceCard><h2 className="font-semibold">Song library</h2><p className="mt-1 text-sm text-[var(--text-muted)]">{vaultFraming ? <>Preview a local catalog JSON file above to populate this workspace’s song library. The default import follows the published <code>setlist_ready_default_import</code> or <code>default_live</code> selection. Add a song here for a one-off correction. Durations stay unknown until someone records them.</> : CATALOG_NON_VAULT_LIBRARY_INTRO}</p>{!catalogStatus.empty ? <p className="mt-2 text-sm text-[var(--text-secondary)]" role="status">{catalogStatus.message}</p> : null}{missingLyrics ? <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2"><p className="min-w-0 text-sm font-medium text-[var(--text-secondary)]" role="status" data-testid="song-library-missing-lyrics">{missingLyrics}</p><button type="button" className="sb-btn-secondary min-h-[44px] max-w-full whitespace-normal" aria-pressed={missingLyricsOnlyActive} data-testid="song-library-missing-lyrics-only" onClick={() => setMissingLyricsOnly((current) => !current)}>Missing lyrics only</button></div> : null}<form className="mt-4 grid gap-3 sm:grid-cols-[1fr_120px_auto]" onSubmit={addSong}><label><span className="sb-label">Song title</span><input required className="sb-input mt-1.5" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Song title" /></label><label><span className="sb-label">Duration</span><input aria-label="New song duration in minutes and seconds" className="sb-input mt-1.5" value={duration} onChange={(event) => setDuration(event.target.value)} placeholder="3:45" inputMode="numeric" /></label><button disabled={busy || parsedDuration === undefined || !lyricDocValue(lyricDoc).ok} className="sb-btn-primary self-end">Add</button><label className="sm:col-span-3"><span className="sb-label">Lyric doc URL (optional)</span><input aria-label="Lyric doc URL" className="sb-input mt-1.5" inputMode="url" value={lyricDoc} onChange={(event) => setLyricDoc(event.target.value)} placeholder="https://" /></label></form>{parsedDuration === undefined ? <p className="mt-2 text-xs text-red-300">Use minutes and seconds, such as 3:45.</p> : null}{lyricDoc.trim() && !lyricDocValue(lyricDoc).ok ? <p className="mt-2 text-xs text-red-300">Use an https:// lyric doc URL. Blank clears it.</p> : null}<div className="mt-5 divide-y divide-[var(--border)]">{librarySongs.map((song) => <SongEditor key={`${song.id}:${song.updatedAt ?? "current"}`} song={song} busy={busy} create={create} />)}{!songs.length ? <div className="py-4" role="status"><EmptyState title="No songs recorded" description="Preview a local app_api.json file above to see which songs will be added to this workspace. BandDuder will not fetch a remote catalog or invent songs or setlists." icon={<ListMusic className="h-6 w-6" />} /></div> : null}</div></SurfaceCard>
    <SurfaceCard><h2 className="font-semibold">Setlists</h2><p className="mt-1 text-sm text-[var(--text-muted)]">Build the exact running order, transitions, breaks, and technician notes used at a show. Imported setlists retain their source labels; attach one to a gig from Events.</p>{readiness.some((item) => item.gaps.some((gap) => gap.code === "setlist_missing" || gap.code === "setlist_duration_incomplete")) ? <p className="mt-2 text-sm text-[var(--text-secondary)]" role="status">Next: record missing song durations here, then attach the set from Events. BandDuder will not invent a running order.</p> : null}<form className="mt-4 flex flex-col gap-3 sm:flex-row" onSubmit={(event) => { event.preventDefault(); void create("/setlists", { name: setName, status: "draft", items: [] }).then(() => setSetName((current) => current === setName ? "" : current)).catch(() => undefined); }}><label className="flex-1"><span className="sb-label">Setlist name</span><input required className="sb-input mt-1.5" value={setName} onChange={(event) => setSetName(event.target.value)} placeholder="Friday headline set" /></label><button disabled={busy} className="sb-btn-primary self-end">Create setlist</button></form><div className="mt-5 space-y-4">{setlists.map((setlist) => <SetlistBuilder key={setlist.id} artistId={artistId} canManage={canManage} setlist={setlist} songs={songs} attachedEvents={events.filter((event) => event.setlistId === setlist.id)} busy={busy} create={create} openWorkspace={openWorkspace} />)}{!setlists.length ? <p className="text-sm text-[var(--text-muted)]">{vaultFraming ? <>Catalog import uses the published <code>setlist_ready_default_import</code> selection. An empty selection stays empty. Preview a local file above, or create a setlist here and add recorded songs, breaks, and notes in performance order.</> : CATALOG_NON_VAULT_EMPTY_SETLIST_HINT}</p> : null}</div></SurfaceCard>
    </div>
  </div>;
}

function SongEditor({ song, busy, create }: { song: Song; busy: boolean; create: Mutate }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(song.title);
  const [duration, setDuration] = useState(formatSongDuration(song.durationSeconds));
  const [musicalKey, setMusicalKey] = useState(song.musicalKey ?? "");
  const [bpm, setBpm] = useState(song.bpm?.toString() ?? "");
  const [leadVocalist, setLeadVocalist] = useState(song.leadVocalist ?? "");
  const [active, setActive] = useState(song.active);
  const [lyrics, setLyrics] = useState(song.lyrics ?? "");
  const [lyricsUrl, setLyricsUrl] = useState(song.lyricsUrl ?? "");
  const parsedDuration = parseSongDuration(duration);
  const doc = lyricDocValue(lyricsUrl);
  const lyricBadges = songLyricCoverage(song).badges;
  if (!editing) return <div className="flex items-center gap-3 py-3" data-testid={`song-${song.id}`}><div className="min-w-0 flex-1"><p className="truncate font-medium">{song.title}</p><p className="mt-1 flex min-w-0 flex-wrap gap-1" data-testid={`song-lyric-tags-${song.id}`}>{lyricBadges.map((badge) => <Badge key={badge} variant={badge === "No lyrics" ? "warning" : "neutral"}>{badge}</Badge>)}</p><p className="mt-0.5 text-xs text-[var(--text-muted)]">{song.durationSeconds ? formatSongDuration(song.durationSeconds) : "duration unknown"}{song.musicalKey ? ` · ${song.musicalKey}` : ""}{song.bpm ? ` · ${song.bpm} BPM` : ""}{song.leadVocalist ? ` · lead ${song.leadVocalist}` : ""}{!song.active ? " · inactive" : ""} · {catalogSourceLabel(song.sourceKey)}</p></div><button type="button" className="sb-btn-ghost" aria-label={`Edit song ${song.title}`} onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit</button></div>;
  return <div className="py-4" data-testid={`song-${song.id}`}><div className="grid gap-3 sm:grid-cols-2"><label><span className="sb-label">Title for {song.title}</span><input className="sb-input mt-1.5" value={title} maxLength={240} onChange={(event) => setTitle(event.target.value)} /></label><label><span className="sb-label">Duration (m:ss)</span><input aria-label={`Duration for ${song.title}`} className="sb-input mt-1.5" value={duration} onChange={(event) => setDuration(event.target.value)} placeholder="3:45" inputMode="numeric" /></label><label><span className="sb-label">Key</span><input aria-label={`Key for ${song.title}`} className="sb-input mt-1.5" value={musicalKey} maxLength={30} onChange={(event) => setMusicalKey(event.target.value)} placeholder="Am" /></label><label><span className="sb-label">BPM</span><input aria-label={`BPM for ${song.title}`} className="sb-input mt-1.5" type="number" min="20" max="400" value={bpm} onChange={(event) => setBpm(event.target.value)} /></label><label><span className="sb-label">Lead vocalist</span><input aria-label={`Lead vocalist for ${song.title}`} className="sb-input mt-1.5" value={leadVocalist} maxLength={160} onChange={(event) => setLeadVocalist(event.target.value)} /></label><label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} /> Available for new setlists</label></div>
    <div className="mt-3">
      <label className="sb-label" htmlFor={`song-lyrics-${song.id}`}>Lyrics or notes for the stage (optional)</label>
      <textarea id={`song-lyrics-${song.id}`} className="sb-input mt-1.5" rows={6} maxLength={20000} value={lyrics} onChange={(event) => setLyrics(event.target.value)} />
    </div>
    <div className="mt-3">
      <label className="sb-label" htmlFor={`song-lyrics-url-${song.id}`}>Lyric doc URL (optional)</label>
      <input id={`song-lyrics-url-${song.id}`} aria-label={`Lyric doc URL for ${song.title}`} className="sb-input mt-1.5" inputMode="url" value={lyricsUrl} onChange={(event) => setLyricsUrl(event.target.value)} placeholder="https://" />
    </div>{parsedDuration === undefined ? <p className="mt-2 text-xs text-red-300">Use minutes and seconds, such as 3:45.</p> : null}{!doc.ok ? <p className="mt-2 text-xs text-red-300">Use an https:// lyric doc URL. Blank clears it.</p> : null}<div className="mt-3 flex flex-wrap gap-2"><button type="button" className="sb-btn-primary" disabled={busy || !title.trim() || parsedDuration === undefined || !doc.ok || (bpm !== "" && (Number(bpm) < 20 || Number(bpm) > 400))} onClick={() => { if (!doc.ok || parsedDuration === undefined) return; void create(`/songs/${song.id}`, { title, durationSeconds: parsedDuration, musicalKey: musicalKey.trim() || null, bpm: bpm ? Number(bpm) : null, leadVocalist: leadVocalist.trim() || null, lyrics, lyricsUrl: doc.url, active }, "PATCH"); }}><Save className="h-4 w-4" /> Save song</button><button type="button" className="sb-btn-ghost" onClick={() => setEditing(false)}><X className="h-4 w-4" /> Cancel</button></div></div>;
}

function Projects({ projectsAvailable, projects, busy, create }: { projectsAvailable: boolean; projects: ArtistProject[]; busy: boolean; create: Mutate }) {
  const [name, setName] = useState(""); const [type, setType] = useState("release"); const [dueAt, setDueAt] = useState("");
  return <div className="grid gap-5 lg:grid-cols-[340px_1fr]"><SurfaceCard><h2 className="font-semibold">Start a project</h2><p className="mt-1 text-sm text-[var(--text-muted)]">A real target date lets BandDuder build the milestone sequence backward.</p><form className="mt-4 space-y-4" onSubmit={(event) => { event.preventDefault(); void create("/projects", { type, name, status: "active", dueAt: calendarDateToNoonUtcIso(dueAt), currency: "USD", successMetrics: [], assets: [] }).then(() => setName((current) => current === name ? "" : current)).catch(() => undefined); }}><select aria-label="Project type" className="sb-select" value={type} onChange={(event) => setType(event.target.value)}>{["release","content_campaign","tour","business"].map((value) => <option key={value} value={value}>{value.replace("_", " ")}</option>)}</select><input required className="sb-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="Project name" /><input aria-label="Project due date" className="sb-input" type="date" value={dueAt} onChange={(event) => setDueAt(event.target.value)} /><button disabled={busy} className="sb-btn-primary">Create project</button></form></SurfaceCard><SurfaceCard><h2 className="font-semibold">Active projects</h2><div className="mt-4 space-y-3">{projects.map((project) => <div key={project.id} className="rounded-xl border border-[var(--border)] p-4"><div className="flex items-start justify-between gap-3"><div><p className="font-medium">{project.name}</p><p className="mt-1 text-xs capitalize text-[var(--text-muted)]">{project.type.replace("_", " ")}{project.dueAt ? (() => { const due = describeTaskDueDate(project.dueAt); return due ? ` · due ${due.label}${due.timing === "past" ? " (overdue)" : due.timing === "today" ? " (today)" : ""}` : " · date not set"; })() : " · date not set"}</p></div><Badge variant={project.readiness?.status === "on_track" || project.readiness?.status === "complete" ? "success" : project.readiness?.status === "closed" ? "neutral" : project.readiness?.status === "blocked" || project.readiness?.status === "off_track" ? "danger" : "warning"}>{project.readiness ? `${project.readiness.score}/100` : project.status}</Badge></div>{project.readiness ? <><p className="mt-3 text-sm text-[var(--text-secondary)]">{project.readiness.headline}</p><p className="mt-1 text-xs text-[var(--text-muted)]">Next: {project.readiness.nextAction}</p></> : null}<a className="sb-btn-secondary mt-3 w-fit" href={`/operations/projects/${project.id}`}>Open project</a></div>)}{!projects.length ? projectsAvailable ? <EmptyState title="No projects" description="Use a project for a release, tour, campaign, or business initiative." icon={<Rocket className="h-6 w-6" />} /> : <p role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">Projects could not be loaded. An unavailable list does not mean this band has no projects.</p> : null}</div></SurfaceCard></div>;
}

function Deals({ dealsAvailable, invoicesAvailable, artistId, deals, invoices, expenses, settlements, templates, events, readiness, projects, members, isOwner, canManage, busy, create, focusEventId, focusField }: { dealsAvailable: boolean; invoicesAvailable: boolean; artistId: string | null; canManage: boolean; deals: DealOffer[]; invoices: Invoice[]; expenses: Expense[]; settlements: Settlement[]; templates: DocumentTemplate[]; events: BandEvent[]; readiness: ShowReadiness[]; projects: ArtistProject[]; members: BandMember[]; isOwner: boolean; busy: boolean; create: Mutate; focusEventId: string | null; focusField: OpsWorkspaceFocus | null }) {
  const focusedEvent = events.find((event) => event.id === focusEventId) ?? null;
  const settleableEvents = events.filter((event) => event.type === "gig" && !event.settlement && !settlements.some((row) => row.event.id === event.id));
  const focusedSettlementEvent = settleableEvents.find((event) => event.id === focusEventId);
  const [title, setTitle] = useState(""); const [buyer, setBuyer] = useState(""); const [email, setEmail] = useState(""); const [amount, setAmount] = useState("");
  const [invoiceDeal, setInvoiceDeal] = useState(""); const [invoiceEvent, setInvoiceEvent] = useState(focusedEvent && focusField === "money" ? focusedEvent.id : ""); const [invoiceNumber, setInvoiceNumber] = useState(""); const [invoiceRecipient, setInvoiceRecipient] = useState(""); const [invoiceAmount, setInvoiceAmount] = useState("");
  const [expenseScope, setExpenseScope] = useState(""); const [expenseDescription, setExpenseDescription] = useState(""); const [expenseAmount, setExpenseAmount] = useState("");
  const [settlementEvent, setSettlementEvent] = useState(focusedSettlementEvent?.id ?? "");
  const [grossByEventId, setGrossByEventId] = useState<Record<string, string>>({});
  const [templateName, setTemplateName] = useState("");
  const [moneyError, setMoneyError] = useState("");
  const [pdfError, setPdfError] = useState("");
  useEffect(() => {
    if (focusField !== "money") return;
    document.getElementById("ops-settlement")?.scrollIntoView({ block: "center" });
  }, [focusEventId, focusField]);
  const activeTemplate = templates.find((template) => template.kind === "agreement" && template.active);
  const selectedSettlementEvent = settleableEvents.find((event) => event.id === settlementEvent);
  const settlementCurrency = selectedSettlementEvent?.currency.toUpperCase() ?? "USD";
  const settlementGross = selectedSettlementEvent ? grossByEventId[settlementEvent] ?? dollars(selectedSettlementEvent.grossRevenueMinor) : "";
  const settlementSplits = equalActiveMemberSplits(members);
  const moneyNext = invoices.map((invoice) => invoicePaymentNextAction(invoice)).find((item) => item.canRecordPayment) ?? invoices.map((invoice) => invoicePaymentNextAction(invoice)).find((item) => item.code === "voided") ?? null;
  const settlementNext = settlementWorkspaceNextAction({ events, settlements });
  const depositGaps = readiness.filter((item) => item.gaps.some((gap) => gap.code === "deposit_unpaid"));
  function submitSettlement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSettlementEvent || !settlementSplits.length || busy) return;
    const parsed = parseCurrencyToMinor(settlementGross, { empty: "reject" });
    if (!parsed.ok || parsed.amountMinor == null) {
      setMoneyError(parsed.ok ? "Amount is required. BandDuder will not invent a figure." : parsed.message);
      return;
    }
    setMoneyError("");
    void create("/settlements", {
      eventId: selectedSettlementEvent.id, currency: settlementCurrency, grossMinor: parsed.amountMinor, splits: settlementSplits
    }).catch(() => { /* Workspace displays the error. */ });
  }
  return <div className="space-y-5">
    {moneyError ? <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">{moneyError} No money change was saved.</p> : null}{pdfError ? <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">{pdfError}</p> : null}
    {moneyNext || settlementNext || depositGaps.length ? <SurfaceCard><h2 className="font-semibold">Money next</h2><div className="mt-3 space-y-2 text-sm" data-testid="deals-next-action">{moneyNext ? <p>Next: {moneyNext.nextAction}</p> : null}{depositGaps[0] ? <p>Deposit still unrecorded on {depositGaps[0].title}. Link the invoice to that show so readiness can see the payment.</p> : null}{settlementNext ? <p>{settlementNext.nextAction}</p> : null}</div></SurfaceCard> : null}
    <div className="grid gap-5 lg:grid-cols-[340px_1fr]"><SurfaceCard><h2 className="font-semibold">Record an offer</h2><p className="mt-1 text-xs text-[var(--text-muted)]">Amounts use cents internally. Documents require an owner-reviewed template.</p><form className="mt-4 space-y-4" onSubmit={(event) => { event.preventDefault(); const parsed = parseCurrencyToMinor(amount); if (!parsed.ok) { setMoneyError(parsed.message); return; } setMoneyError(""); void create("/deals", { title, buyerName: buyer || null, buyerEmail: email || null, offerAmountMinor: parsed.amountMinor, currency: "USD", status: "draft" }).then(() => setTitle((current) => current === title ? "" : current)).catch(() => undefined); }}><input required className="sb-input" value={title} onChange={(event) => setTitle(event.target.value)} aria-label="Show or deal" placeholder="Show or deal" /><input className="sb-input" value={buyer} onChange={(event) => setBuyer(event.target.value)} aria-label="Buyer name" placeholder="Buyer name" /><input className="sb-input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} aria-label="Buyer email" placeholder="Buyer email" /><input className="sb-input" type="number" min="0" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} aria-label="Offer amount (USD)" placeholder="Offer amount (USD)" /><button disabled={busy} className="sb-btn-primary">Record offer</button></form></SurfaceCard><SurfaceCard><h2 className="font-semibold">Deal pipeline</h2><div className="mt-4 space-y-3">{deals.map((deal) => <div key={deal.id} id={`deal-${deal.id}`} className="scroll-mt-20 rounded-xl border border-[var(--border)] p-4"><div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div><p className="font-medium">{deal.title}</p><p className="mt-1 text-xs text-[var(--text-muted)]">{deal.buyerName ?? "Buyer unknown"} · {deal.offerAmountMinor == null ? "amount TBD" : `${deal.currency} ${(deal.offerAmountMinor / 100).toFixed(2)}`} · {deal.agreements.length ? `agreement v${deal.agreements[0]?.version}` : "no agreement"}</p></div><Badge variant={deal.status === "accepted" ? "success" : "neutral"}>{deal.status}</Badge></div><div className="mt-3 flex flex-wrap gap-2"><button type="button" className="sb-btn-secondary" disabled={busy || !activeTemplate} onClick={() => void create(`/deals/${deal.id}/generate-document`, {})}>Generate agreement PDF</button>{deal.agreements[0] ? <button type="button" className="sb-btn-secondary min-h-11" disabled={!artistId} aria-label={`Download PDF for ${deal.title}`} onClick={() => { const agreement = deal.agreements[0]; if (!artistId || !agreement) return; setPdfError(""); void downloadAgreementPdf(artistId, deal.id, agreement.id).catch(() => setPdfError("The agreement PDF could not be downloaded.")); }}>Download PDF</button> : null}{deal.agreements.length && deal.buyerEmail ? <button type="button" className="sb-btn-secondary" disabled={busy} onClick={() => void create(`/deals/${deal.id}/prepare-delivery`, {})}>Prepare delivery approval</button> : null}</div></div>)}{!deals.length ? dealsAvailable ? <EmptyState title="No offers yet" description="Record quotes, guarantees, and event buyer terms here." icon={<BriefcaseBusiness className="h-6 w-6" />} /> : <p role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">Offers could not be loaded. An unavailable list does not mean this band has no deals.</p> : null}</div></SurfaceCard></div>
    <div className="grid gap-5 xl:grid-cols-3"><SurfaceCard><h2 className="font-semibold">Agreement template</h2><p className="mt-1 text-xs text-[var(--text-muted)]">Owner activation required. Template only. This is not legal advice.</p>{isOwner ? <form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); void create("/document-templates", { kind: "agreement", name: templateName, bodyTemplate: "Agreement between {{artistName}} and {{buyerName}} for {{performanceDate}}. Fee: {{currency}} {{amount}}.\n\nTerms: {{terms}}\n\nCancellation: {{cancellationTerms}}" }).then(() => setTemplateName((current) => current === templateName ? "" : current)).catch(() => undefined); }}><input required className="sb-input" value={templateName} onChange={(event) => setTemplateName(event.target.value)} aria-label="Template name" placeholder="Template name" /><button disabled={busy} className="sb-btn-secondary">Create reviewed version</button></form> : <p className="mt-4 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-xs text-[var(--text-muted)]">Only an owner can create or activate agreement templates. Members can use an active owner-reviewed template for deal documents.</p>}<div className="mt-3 space-y-2">{templates.filter((template) => template.kind === "agreement").map((template) => <div key={template.id} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] p-2 text-sm"><span>{template.name} v{template.version}</span>{template.active ? <Badge variant="success">active</Badge> : isOwner ? <button className="sb-btn-ghost" onClick={() => void create(`/document-templates/${template.id}/activate`, {}, "PUT")}>Activate</button> : <Badge variant="neutral">owner review</Badge>}</div>)}</div></SurfaceCard>
      <SurfaceCard><h2 className="font-semibold">Issue an invoice</h2><p className="mt-1 text-xs text-[var(--text-muted)]">A deal is optional. Link a show so deposit readiness can see this invoice. You can invoice a buyer directly when no offer is recorded yet.</p><form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); const parsed = parseCurrencyToMinor(invoiceAmount, { empty: "reject" }); if (!parsed.ok || parsed.amountMinor == null) { setMoneyError(parsed.ok ? "Amount is required. BandDuder will not invent a figure." : parsed.message); return; } setMoneyError(""); const deal = deals.find((row) => row.id === invoiceDeal); void create("/invoices", { dealOfferId: invoiceDeal || null, eventId: invoiceEvent || null, number: invoiceNumber, recipientName: invoiceRecipient, recipientEmail: deal?.buyerEmail ?? null, currency: "USD", subtotalMinor: parsed.amountMinor, taxMinor: 0 }).then(() => setInvoiceNumber((current) => current === invoiceNumber ? "" : current)).catch(() => undefined); }}><select aria-label="Invoice deal" className="sb-select" value={invoiceDeal} onChange={(event) => setInvoiceDeal(event.target.value)}><option value="">No linked deal</option>{deals.map((deal) => <option key={deal.id} value={deal.id}>{deal.title}</option>)}</select><select aria-label="Invoice event" className="sb-select" value={invoiceEvent} onChange={(event) => setInvoiceEvent(event.target.value)}><option value="">No linked show</option>{events.filter((row) => row.type === "gig").map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}</select><input required className="sb-input" value={invoiceNumber} onChange={(event) => setInvoiceNumber(event.target.value)} aria-label="Invoice number" placeholder="Invoice number" /><input required className="sb-input" value={invoiceRecipient} onChange={(event) => setInvoiceRecipient(event.target.value)} aria-label="Invoice recipient" placeholder="Recipient" /><input required className="sb-input" min="0" step="0.01" type="number" value={invoiceAmount} onChange={(event) => setInvoiceAmount(event.target.value)} aria-label="Invoice amount (USD)" placeholder="Amount (USD)" /><button disabled={busy} className="sb-btn-primary">Create invoice</button></form></SurfaceCard>
      <SurfaceCard><h2 className="font-semibold">Record an expense</h2><form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); const parsed = parseCurrencyToMinor(expenseAmount, { empty: "reject", minMinor: 1 }); if (!parsed.ok || parsed.amountMinor == null) { setMoneyError(parsed.ok ? "Enter an amount greater than zero. BandDuder will not invent a figure." : parsed.message); return; } setMoneyError(""); const [kind, id] = expenseScope.split(":"); void create("/expenses", { eventId: kind === "event" ? id : null, projectId: kind === "project" ? id : null, category: "other", description: expenseDescription, amountMinor: parsed.amountMinor, currency: "USD", incurredAt: new Date().toISOString() }).then(() => setExpenseDescription((current) => current === expenseDescription ? "" : current)).catch(() => undefined); }}><select aria-label="Expense event or project" required className="sb-select" value={expenseScope} onChange={(event) => setExpenseScope(event.target.value)}><option value="">Event or project</option>{events.map((row) => <option key={row.id} value={`event:${row.id}`}>{row.title}</option>)}{projects.map((row) => <option key={row.id} value={`project:${row.id}`}>{row.name}</option>)}</select><input required className="sb-input" value={expenseDescription} onChange={(event) => setExpenseDescription(event.target.value)} aria-label="Expense description" placeholder="Expense description" /><input required className="sb-input" min="0.01" step="0.01" type="number" value={expenseAmount} onChange={(event) => setExpenseAmount(event.target.value)} aria-label="Expense amount (USD)" placeholder="Amount (USD)" /><button disabled={busy} className="sb-btn-secondary">Record expense</button></form></SurfaceCard></div>
    <div className="grid gap-5 lg:grid-cols-2"><SurfaceCard><h2 className="font-semibold">Invoices and payments</h2><div className="mt-4 space-y-3">{invoices.map((invoice) => <InvoiceRow key={invoice.id} invoice={invoice} busy={busy} create={create} />)}{!invoices.length ? invoicesAvailable ? <p className="text-sm text-[var(--text-muted)]">No invoices yet.</p> : <p role="alert" className="text-sm text-amber-100">Invoices could not be loaded. An unavailable list does not mean this band has no invoices.</p> : null}</div></SurfaceCard><div id="ops-settlement"><SurfaceCard>
      <h2 className="font-semibold">Settle a recorded gig</h2>
      <p className="mt-1 text-xs text-[var(--text-muted)]">This creates a draft settlement. It does not finalize or close the gig. The draft deducts current event expenses and splits the net equally across the active lineup. One event can have only one settlement.</p>
      <form className="mt-4 flex flex-col gap-3 sm:flex-row" onSubmit={submitSettlement}>
        <select aria-label="Settlement event" required className="sb-select" value={selectedSettlementEvent?.id ?? ""} onChange={(event) => setSettlementEvent(event.target.value)}>
          <option value="">Select event</option>
          {settleableEvents.map((event) => <option key={event.id} value={event.id}>{event.title}</option>)}
        </select>
        <input required disabled={!selectedSettlementEvent} className="sb-input" min="0" step="0.01" type="number" value={settlementGross}
          onChange={(event) => {
            const gross = event.target.value;
            setGrossByEventId((current) => ({ ...current, [settlementEvent]: gross }));
          }}
          aria-label={`Settlement gross (${settlementCurrency})`} placeholder={`Gross ${settlementCurrency}`} />
        <button disabled={busy || !settlementSplits.length || !selectedSettlementEvent} className="sb-btn-primary">Create draft settlement</button>
      </form>
      {!settleableEvents.length ? <p className="mt-3 text-xs text-[var(--text-muted)]">Every recorded gig already has a settlement, or no gig is available to settle.</p> : null}<div className="mt-4 space-y-2">
      {settlements.map((settlement) => <SettlementRow key={settlement.id} settlement={settlement} canManage={canManage} isOwner={isOwner} busy={busy} save={create} />)}
    </div></SurfaceCard></div></div>
    {expenses.length ? <SurfaceCard><h2 className="font-semibold">Recent expenses</h2><div className="mt-3 divide-y divide-[var(--border)]">{expenses.slice(0, 10).map((expense) => <div key={expense.id} className="flex justify-between gap-4 py-3 text-sm"><span>{expense.description}<span className="ml-2 text-[var(--text-muted)]">{expense.event?.title ?? expense.project?.name}</span></span><span>{expense.currency} {(expense.amountMinor / 100).toFixed(2)}</span></div>)}</div></SurfaceCard> : null}
  </div>;
}

function InvoiceRow({ invoice, busy, create }: { invoice: Invoice; busy: boolean; create: Mutate }) {
  const [amount, setAmount] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [paymentKey, setPaymentKey] = useState(() => crypto.randomUUID());
  const next = invoicePaymentNextAction(invoice);
  const badgeVariant = invoice.status === "voided" ? "danger" : next.balanceMinor === 0 ? "success" : "warning";
  return <div className="rounded-lg border border-[var(--border)] p-3"><div className="flex items-center justify-between"><div><p className="font-medium">{invoice.number} · {invoice.recipientName}</p><p className="text-xs text-[var(--text-muted)]">Balance {invoice.currency} {(next.balanceMinor / 100).toFixed(2)}{invoice.event?.title ? ` · ${invoice.event.title}` : ""}</p><p className="mt-1 text-xs text-[var(--text-secondary)]">Next: {next.nextAction}</p></div><Badge variant={badgeVariant}>{invoice.status}</Badge></div>{paymentError ? <p role="alert" className="mt-2 text-xs text-red-200">{paymentError}</p> : null}{next.canRecordPayment ? <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); const parsed = parseCurrencyToMinor(amount, { empty: "reject", minMinor: 1 }); if (!parsed.ok || parsed.amountMinor == null) { setPaymentError(parsed.ok ? "Enter an amount greater than zero. BandDuder will not invent a figure." : parsed.message); return; } setPaymentError(""); void create(`/invoices/${invoice.id}/record-payment`, { idempotencyKey: paymentKey, amountMinor: parsed.amountMinor, currency: invoice.currency, method: "manual", receivedAt: new Date().toISOString() }).then(() => { setAmount(""); setPaymentKey(crypto.randomUUID()); }); }}><input required className="sb-input" type="number" min="0.01" max={(next.balanceMinor / 100).toFixed(2)} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="Payment" /><button disabled={busy} className="sb-btn-secondary">Record</button></form> : null}</div>;
}
