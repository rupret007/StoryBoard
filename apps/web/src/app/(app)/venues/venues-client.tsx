"use client";

import { EmptyState, SurfaceCard } from "@storyboard/ui";
import { Building2, ChevronRight, ExternalLink, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { APP_NAV_LABELS, BOOKING_SETUP_HREF, formatVenueGenres, isSafeHttpUrl, operatorActionErrorMessage, parseVenueGenres, type VenueResearch } from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";
import type { Contact, Venue } from "@/lib/types";
import { VenueDoNotContact } from "./venue-do-not-contact";
import { VenueSchedule, VenueSeasonChip, type SavedVenueSchedule } from "./venue-schedule";
import { VenueImportCard } from "./venue-import-card";
import { VenueRelationshipCard } from "./venue-relationship-card";
import { AskGrokBot } from "@/components/ask-grok-bot";
import { ProvenanceBadge, SampleDataBadge } from "@/components/provenance-badge";
import { venueProvenance } from "@/lib/provenance";

type VenuePackDetail = {
  venue: Venue;
  suggestedNextContactAt?: string | null;
  contacts: Contact[];
  heldBookings?: { id: string; title: string; targetDate: string | null }[];
  pack: {
    slug: string | null;
    bookingEmail: string | null;
    phone: string | null;
    applyUrl: string | null;
    webApplicationFirst: boolean;
    capacity: number | null;
    notes: string | null;
    region: string | null;
  };
};

type ProspectFromVenueResult = {
  prospect: { id: string };
  created: boolean;
  contactLinked: boolean;
  applicationTask: { id: string; title: string } | null;
  outreachNote: string;
};

type VenueOpportunityResult = {
  id: string;
  title: string;
  created: boolean;
};

export function VenuesClient({
  artistId,
  artistSlug = null,
  canManage,
  initialVenues,
  focusedVenueId,
  research,
  hasProfile,
  firstRun = false
}: {
  artistId: string | null;
  artistSlug?: string | null;
  canManage: boolean;
  initialVenues: Venue[];
  focusedVenueId?: string | null;
  research: VenueResearch[] | null;
  hasProfile: boolean | null;
  firstRun?: boolean;
}) {
  const apiFetch = scopedApiFetch(artistId);
  const router = useRouter();
  const loadError = "";
  const accessState = canManage ? "manage" : artistId ? "read_only" : "unavailable";
  const [name, setName] = useState("");
  const [city, setCity] = useState("");
  const [fitScore, setFitScore] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [venueOpportunityId, setVenueOpportunityId] = useState<string | null>(null);
  const [sort, setSort] = useState<"fit" | "original">(hasProfile && research ? "fit" : "original");
  const [filter, setFilter] = useState("");
  const [dueOnly, setDueOnly] = useState(false);
  const [savedSchedules, setSavedSchedules] = useState<Record<string, SavedVenueSchedule>>({});
  const [selectedId, setSelectedId] = useState<string | null>(focusedVenueId ?? null);
  const [packDetail, setPackDetail] = useState<VenuePackDetail | null>(null);
  const [packLoading, setPackLoading] = useState(false);
  const [packError, setPackError] = useState("");
  const [actionBusy, setActionBusy] = useState<"opportunity" | "prospect" | null>(null);
  const [actionNotice, setActionNotice] = useState("");
  const [actionError, setActionError] = useState("");

  const filteredVenues = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const venues = initialVenues.map((venue) => {
      const saved = savedSchedules[venue.id];
      return saved && saved.updatedAt > (venue.updatedAt ?? "") ? { ...venue, ...saved } : venue;
    });
    const matches = venues.filter((v) => {
      const hay = `${v.name} ${v.city} ${v.region ?? ""} ${v.notes ?? ""}`.toLowerCase();
      return hay.includes(q) && (!dueOnly || v.contactDue);
    });
    return dueOnly ? matches.sort((a, b) => (a.nextContactAt ?? "").localeCompare(b.nextContactAt ?? "")) : matches;
  }, [filter, dueOnly, initialVenues, savedSchedules]);

  const researchById = useMemo(() => new Map(research?.map((row) => [row.id, row])), [research]);
  const ranked = sort === "fit" && research !== null;
  const visibleVenues = useMemo(() => {
    if (!ranked) return filteredVenues;
    const byId = new Map(filteredVenues.map((venue) => [venue.id, venue]));
    return research.flatMap(({ id }) => {
      const venue = byId.get(id);
      return venue ? [venue] : [];
    });
  }, [filteredVenues, ranked, research]);

  const loadPack = useCallback(async (venueId: string) => {
    setPackLoading(true);
    setPackError("");
    setActionNotice("");
    setActionError("");
    try {
      const detail = await apiFetch<VenuePackDetail>(`/venues/${venueId}/pack`);
      setPackDetail(detail);
    } catch (err) {
      setPackDetail(null);
      setPackError(operatorActionErrorMessage(err, "Could not load this venue. Choose Retry to try again.", [
        ["Venue not found", "This venue is no longer on your list. Reload the page and choose another venue."]
      ]));
    } finally {
      setPackLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setPackDetail(null);
      setPackError("");
      setVenueOpportunityId(null);
      return;
    }
    setVenueOpportunityId(null);
    void loadPack(selectedId);
  }, [selectedId, loadPack]);

  async function createVenue(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage) return;
    setBusy(true);
    setFormError("");
    try {
      await apiFetch<Venue>("/venues", {
        method: "POST",
        json: {
          name: name.trim(),
          city: city.trim(),
          fitScore: fitScore ? parseInt(fitScore, 10) : undefined
        }
      });
      setName("");
      setCity("");
      setFitScore("");
      router.refresh();
    } catch (err) {
      setFormError(operatorActionErrorMessage(err,
        "Could not check whether the venue was saved. Refresh the page and check your venue list before adding it again."));
    } finally {
      setBusy(false);
    }
  }

  async function createOpportunityFromVenue() {
    if (!selectedId) return;
    setActionBusy("opportunity");
    setActionError("");
    setActionNotice("");
    try {
      const opp = await apiFetch<VenueOpportunityResult>(
        `/venues/${selectedId}/opportunities`,
        { method: "POST", json: {} }
      );
      setVenueOpportunityId(opp.id);
      setActionNotice(
        opp.created
          ? `Booking started for ${opp.title}.`
          : `A booking is already open for ${opp.title}.`
      );
      router.refresh();
    } catch (err) {
      setActionError(operatorActionErrorMessage(err,
        "Could not check whether the booking was started. Open Booking and look for this venue before trying again."));
    } finally {
      setActionBusy(null);
    }
  }

  async function createProspectFromVenue() {
    if (!selectedId) return;
    setActionBusy("prospect");
    setActionError("");
    setActionNotice("");
    try {
      const result = await apiFetch<ProspectFromVenueResult>(
        `/venues/${selectedId}/prospects`,
        {
          method: "POST",
          json: venueOpportunityId ? { opportunityId: venueOpportunityId } : {}
        }
      );
      const contactHint = result.contactLinked
        ? "Venue contact linked."
        : "No venue contact linked.";
      const taskHint = result.applicationTask
        ? ` Application task: ${result.applicationTask.title}`
        : "";
      setActionNotice(
        `${result.created ? "Prospect created" : "Prospect already on file"}. ${contactHint}${taskHint} ${result.outreachNote}`
      );
      router.refresh();
    } catch (err) {
      setActionError(operatorActionErrorMessage(err,
        "Could not check whether the lead was added. Open Find shows and look for this venue before trying again.", [
          [/^Add a booking contact email or a safe apply URL on this venue /, "Add a booking email or a website application link to this venue, then try again."],
          ["Booking opportunity not found", "Refresh the page and open the venue again to use its current booking record."]
        ]));
    } finally {
      setActionBusy(null);
    }
  }

  return (
    <div className="space-y-8">
      {loadError ? (
        <div role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
          {loadError}{" "}
          <button type="button" className="sb-btn-secondary" onClick={() => router.refresh()}>
            Reload venues
          </button>
        </div>
      ) : null}
      {accessState === "read_only" ? (
        <p role="status" className="text-sm text-[var(--text-muted)]">
          You can view venues. Ask a band member or owner to add a venue or start a booking.
        </p>
      ) : null}
      {hasProfile === null ? (
        <p role="status" className="text-sm">Could not check your booking profile. Refresh the page to see which venues fit your band.</p>
      ) : null}
      {hasProfile === false ? (
        <p className="text-sm"><Link href="/band#booking-profile" className="inline-flex min-h-11 items-center underline">
          Add your home market and capacity range to rank venues
        </Link></p>
      ) : null}
      {formError ? (
        <div role="alert" className="text-sm text-red-200">{formError}</div>
      ) : null}
      {initialVenues.length === 0 && !loadError ? (
        <EmptyState
          title="No venues yet"
          description={canManage
            ? "Add your first venue or import a CSV of venues and booking contacts."
            : "An owner or member can add the first venue for this band."}
          icon={<Building2 className="h-6 w-6" />}
          action={canManage ? (
            <div className="flex flex-wrap justify-center gap-2">
              <a href="#add-venue" className="sb-btn-secondary">Add venue</a>
              <a href="#import-venues" className="sb-btn-secondary">Import CSV</a>
            </div>
          ) : null}
        />
      ) : null}
      {canManage && !loadError ? (
      <SurfaceCard id="add-venue" className="scroll-mt-20">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          Add venue
        </h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          Save one venue you’d like to play or <a className="underline inline-flex min-h-11 items-center" href="#import-venues">import a list from CSV</a>.
        </p>
        <form
          className="mt-4 grid gap-4 sm:grid-cols-3"
          onSubmit={(ev) => void createVenue(ev)}
        >
          <label>
            <span className="sb-label">Name</span>
            <input
              required
              className="sb-input mt-1.5"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            <span className="sb-label">City</span>
            <input
              required
              className="sb-input mt-1.5"
              value={city}
              onChange={(e) => setCity(e.target.value)}
            />
          </label>
          <label>
            <span className="sb-label">Fit score</span>
            <input
              type="number"
              className="sb-input mt-1.5"
              value={fitScore}
              onChange={(e) => setFitScore(e.target.value)}
              placeholder="Optional"
            />
          </label>
          <div className="flex flex-wrap gap-2 sm:col-span-3">
            <button type="submit" disabled={busy} className="sb-btn-primary">
              Create venue
            </button>
            {firstRun ? <Link href={BOOKING_SETUP_HREF} className="sb-btn-secondary">Back to Get started</Link> : null}
          </div>
        </form>
      </SurfaceCard>
      ) : null}
      {canManage && artistId && !loadError ? <VenueImportCard key={artistId} artistId={artistId} /> : null}
      {initialVenues.length > 0 ? (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
        <VenueTable
          artistId={artistId}
          artistSlug={artistSlug}
          venues={visibleVenues}
          ranked={ranked}
          researchById={researchById}
          sortControl={
            <div>
              <label htmlFor="venue-sort" className="sb-label">Sort venues</label>
              <select id="venue-sort" className="sb-select mt-1.5" value={ranked ? "fit" : "original"}
                onChange={(event) => setSort(event.target.value === "fit" ? "fit" : "original")}>
                <option value="fit" disabled={research === null}>Best fits first</option>
                <option value="original">Recently updated</option>
              </select>
              {research === null ? <p role="status" className="mt-2 text-xs">Venue rankings could not be loaded. Refresh the page or browse recently updated venues.</p> : null}
              {ranked && initialVenues.length > research.length ? (
                <p className="mt-2 text-xs text-[var(--text-muted)]">Showing the top {research.length}. Choose Recently updated to see all venues.</p>
              ) : null}
            </div>
          }
          allCount={initialVenues.length}
          filter={filter}
          onFilterChange={setFilter}
          dueOnly={dueOnly}
          onToggleDue={() => setDueOnly((value) => !value)}
          selectedId={selectedId}
          onSelect={(id) => setSelectedId((prev) => (prev === id ? null : id))}
          onSaved={() => router.refresh()}
          loadError={loadError}
          canManage={canManage && !loadError}
        />
        <VenuePackPanel
          artistId={artistId}
          artistSlug={artistSlug}
          selectedId={selectedId}
          detail={packDetail}
          onScheduleSaved={(saved) => {
            setSavedSchedules((current) => (current[saved.id]?.updatedAt ?? "") > saved.updatedAt
              ? current
              : { ...current, [saved.id]: saved });
            router.refresh();
          }}
          onDoNotContactSaved={() => router.refresh()}
          loading={packLoading}
          error={packError}
          actionBusy={actionBusy}
          actionNotice={actionNotice}
          actionError={actionError}
          canManage={canManage && !loadError}
          onCreateOpportunity={() => void createOpportunityFromVenue()}
          onCreateProspect={() => void createProspectFromVenue()}
          onRetry={() => selectedId && void loadPack(selectedId)}
        />
      </div>
      ) : null}
    </div>
  );
}

function VenueTable({
  artistId,
  artistSlug,
  venues,
  ranked,
  researchById,
  sortControl,
  allCount,
  filter,
  onFilterChange,
  dueOnly,
  onToggleDue,
  selectedId,
  onSelect,
  onSaved,
  loadError,
  canManage
}: {
  artistId: string | null;
  artistSlug: string | null;
  venues: Venue[];
  ranked: boolean;
  researchById: Map<string, VenueResearch>;
  sortControl: React.ReactNode;
  allCount: number;
  filter: string;
  dueOnly: boolean;
  onToggleDue: () => void;
  onFilterChange: (value: string) => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onSaved: () => void;
  loadError: string;
  canManage: boolean;
}) {
  if (loadError) {
    return (
      <SurfaceCard>
        <p className="text-sm text-[var(--text-muted)]">
          Could not load the venue list. Reload the page to see your venues.
        </p>
      </SurfaceCard>
    );
  }
  return (
    <SurfaceCard padding="none" className="overflow-hidden">
      <div className="space-y-3 border-b border-[var(--border)] px-4 py-3">
        {sortControl}
        <label className="block">
          <span className="sb-label">Find venue</span>
          <input
            className="sb-input mt-1.5"
            value={filter}
            onChange={(e) => onFilterChange(e.target.value)}
            placeholder="Name, city, or notes"
          />
        </label>
        <button type="button" aria-pressed={dueOnly} onClick={onToggleDue}
          className={`mt-2 min-h-11 ${dueOnly ? "sb-btn-primary" : "sb-btn-secondary"}`}>Due to contact</button>
        {(filter.trim() || dueOnly) && venues.length === 0 ? (
          <p className="mt-2 text-xs text-[var(--text-muted)]" role="status">
            No venues match these filters. {ranked ? "Clear the filters to see ranked venues." : `Clear the filters to see all ${allCount} venues.`}
          </p>
        ) : null}
      </div>
      <div className="overflow-x-auto">
        <table role="table" className={`w-full text-left text-sm ${ranked ? "block" : "min-w-[720px]"}`}>
          <thead className={ranked ? "hidden" : "border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"}>
            <tr>
              <th className="px-4 py-3 w-8"> </th>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">City</th>
              <th className="px-4 py-3">Capacity</th>
              <th className="px-4 py-3">Fit</th>
              <th className="px-4 py-3">Drive</th>
              <th className="px-4 py-3 w-28"> </th>
            </tr>
          </thead>
          <tbody role="rowgroup" className={ranked ? "block" : undefined}>
            {venues.map((v) => (
              <VenueRow
                key={v.id}
                artistId={artistId}
                artistSlug={artistSlug}
                canManage={canManage}
                venue={v}
                research={ranked ? researchById.get(v.id) : undefined}
                selected={selectedId === v.id}
                onSelect={() => onSelect(v.id)}
                onSaved={onSaved}
              />
            ))}
          </tbody>
        </table>
      </div>
    </SurfaceCard>
  );
}

function VenueRow({
  artistId,
  artistSlug,
  canManage,
  venue,
  research,
  selected,
  onSelect,
  onSaved
}: {
  artistId: string | null;
  artistSlug: string | null;
  canManage: boolean;
  venue: Venue;
  research: VenueResearch | undefined;
  selected: boolean;
  onSelect: () => void;
  onSaved: () => void;
}) {
  const apiFetch = scopedApiFetch(artistId);
  const [name, setName] = useState(venue.name);
  const [city, setCity] = useState(venue.city);
  const [fitScore, setFitScore] = useState(
    venue.fitScore != null ? String(venue.fitScore) : ""
  );
  const [driveMin, setDriveMin] = useState(
    venue.driveMinutesFromBase != null
      ? String(venue.driveMinutesFromBase)
      : ""
  );
  const [genres, setGenres] = useState(formatVenueGenres(venue.genres));
  const sample = venueProvenance(venue, artistSlug);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    setName(venue.name);
    setCity(venue.city);
    setFitScore(venue.fitScore != null ? String(venue.fitScore) : "");
    setDriveMin(
      venue.driveMinutesFromBase != null
        ? String(venue.driveMinutesFromBase)
        : ""
    );
    setGenres(formatVenueGenres(venue.genres));
  }, [venue]);

  async function save() {
    if (!canManage) return;
    setBusy(true);
    setSaveError("");
    try {
      await apiFetch(`/venues/${venue.id}`, {
        method: "PATCH",
        json: {
          name: name.trim(),
          city: city.trim(),
          fitScore: fitScore === "" ? null : parseInt(fitScore, 10),
          driveMinutesFromBase:
            driveMin === "" ? null : parseInt(driveMin, 10),
          genres: parseVenueGenres(genres)
        }
      });
      onSaved();
    } catch (err) {
      setSaveError(operatorActionErrorMessage(err, "Could not save the venue. Check the fields and choose Save again.", [
        ["Venue not found", "This venue is no longer on your list. Refresh the page."]
      ]));
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr role="row" data-testid={`venue-${venue.id}`}
      className={`${research ? "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center px-2" : ""} border-b border-[var(--border)] transition-colors hover:bg-[var(--surface-0)]/80 ${selected ? "bg-[var(--accent)]/5" : ""}`}
    >
      {research ? <td role="cell" className="col-span-2 px-2 pt-4"><VenueFitSummary research={research} /></td> : null}
      <td role="cell" className={research ? "px-2 py-2" : "px-2 py-3"}>
        <button
          type="button"
          className={research
            ? "inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            : "inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-2)]"}
          aria-label={selected ? `Collapse ${venue.name} pack` : `View ${venue.name} pack`}
          aria-expanded={selected}
          onClick={onSelect}
        >
          <ChevronRight
            className={`h-4 w-4 transition-transform ${selected ? "rotate-90" : ""}`}
          />
          {research ? "Venue pack" : null}
        </button>
      </td>
      <td role="cell" className="min-w-0 px-4 py-3">
        <input
          disabled={!canManage}
          className="min-h-11 w-full rounded-md border border-transparent bg-transparent px-2 font-medium text-[var(--text-primary)] outline-none hover:border-[var(--border)] focus:border-[var(--accent)]"
          aria-label="Venue name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onClick={(e) => e.stopPropagation()}
        />
        <input
          disabled={!canManage}
          className="mt-1 min-h-11 w-full rounded-md border border-transparent bg-transparent px-2 text-xs text-[var(--text-secondary)] outline-none hover:border-[var(--border)] focus:border-[var(--accent)]"
          aria-label={`Genres for ${venue.name}`}
          placeholder="Genres, comma separated"
          value={genres}
          onChange={(e) => setGenres(e.target.value)}
          onClick={(e) => e.stopPropagation()}
        />
        <VenueSeasonChip window={venue.window} />
        {sample.isSample ? <SampleDataBadge reason={sample.sampleReason} label={sample.sampleBadgeLabel} /> : null}
        {venue.contactDue ? <p className="text-xs text-amber-200">Contact due · {venue.nextContactAt?.slice(0, 10)}</p> : null}
      </td>
      <td role="cell" className="min-w-0 px-4 py-3">
        <input
          disabled={!canManage}
          className="min-h-11 w-full rounded-md border border-transparent bg-transparent px-2 text-[var(--text-primary)] outline-none hover:border-[var(--border)] focus:border-[var(--accent)]"
          aria-label="Venue city"
          value={city}
          onChange={(e) => setCity(e.target.value)}
          onClick={(e) => e.stopPropagation()}
        />
      </td>
      <td role="cell" className="px-4 py-3 text-[var(--text-muted)]">
        {research ? <span className="sb-label block">Capacity</span> : null}
        {venue.capacity != null ? venue.capacity : "-"}
      </td>
      <td role="cell" className="min-w-0 px-4 py-3">
        {research ? <span className="sb-label block">Fit score</span> : null}
        <input
          disabled={!canManage}
          type="number"
          className="sb-input w-20 py-1.5 text-xs"
          value={fitScore}
          onChange={(e) => setFitScore(e.target.value)}
          aria-label={`Fit score for ${venue.name}`}
        />
      </td>
      <td role="cell" className="min-w-0 px-4 py-3">
        {research ? <span className="sb-label block">Drive minutes</span> : null}
        <input
          disabled={!canManage}
          type="number"
          className="sb-input w-20 py-1.5 text-xs"
          value={driveMin}
          onChange={(e) => setDriveMin(e.target.value)}
          aria-label={`Drive minutes for ${venue.name}`}
        />
      </td>
      <td role="cell" className="px-4 py-3">
        <div className="flex flex-col gap-1">
          <button
            type="button"
            disabled={busy || !canManage}
            onClick={() => void save()}
            className="sb-btn-secondary py-1.5 text-xs"
          >
            Save
          </button>
          {saveError ? (
            <span className="text-[10px] text-red-200" role="alert">{saveError}</span>
          ) : null}
        </div>
      </td>
    </tr>
  );
}

const fitLabels = {
  strong: "Strong fit", possible: "Possible", weak: "Weak fit", unknown: "Add your booking profile"
};

function VenueFitSummary({ research }: { research: VenueResearch }) {
  const { id, name, level, fitScore, reasons, nextStep } = research;
  const drive = reasons.find((reason) => reason.kind === "drive");
  const market = reasons.find((reason) => reason.kind === "market");
  const capacity = reasons.find((reason) => reason.kind === "capacity");
  const contact = reasons.find((reason) => reason.kind === "contact");
  const local = market?.ok === true ? market : drive ?? market;
  const history = reasons.find((reason) => reason.kind === "history");
  const visibleReasons = level === "weak" && capacity?.ok !== false
    ? [market, drive, contact]
    : [capacity, contact, level === "strong" ? local : history ?? local];
  return (
    <div id={`fit-${id}`} tabIndex={-1} className="scroll-mt-20 space-y-2 break-words">
      <h3 className="font-semibold text-[var(--text-primary)]">{name}</h3>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-xs font-semibold">{fitLabels[level]}</span>
        {fitScore != null ? <span className="text-xs text-[var(--text-muted)]">Your rating {fitScore}</span> : null}
      </div>
      <ul className="space-y-1 text-sm text-[var(--text-muted)]">
        {visibleReasons.map((reason) => reason && (
          <li key={reason.kind}>{reason.ok === true ? "✓" : reason.ok === false ? "✕" : "?"} {reason.text}</li>
        ))}
      </ul>
      <Link href={nextStep.href} className="inline-flex min-h-11 items-center underline">{nextStep.label}</Link>
    </div>
  );
}

function VenuePackPanel({
  artistId,
  artistSlug,
  selectedId,
  detail,
  onScheduleSaved,
  onDoNotContactSaved,
  loading,
  error,
  actionBusy,
  actionNotice,
  actionError,
  canManage,
  onCreateOpportunity,
  onCreateProspect,
  onRetry
}: {
  artistId: string | null;
  artistSlug: string | null;
  selectedId: string | null;
  detail: VenuePackDetail | null;
  onScheduleSaved: (saved: SavedVenueSchedule) => void;
  onDoNotContactSaved: () => void;
  loading: boolean;
  error: string;
  actionBusy: "opportunity" | "prospect" | null;
  actionNotice: string;
  actionError: string;
  canManage: boolean;
  onCreateOpportunity: () => void;
  onCreateProspect: () => void;
  onRetry: () => void;
}) {
  if (!selectedId) {
    return (
      <SurfaceCard className="h-fit">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">Venue pack</h2>
        <p className="mt-2 text-sm text-[var(--text-muted)]">
          Select a venue to see booking contact, apply link, and notes - no manager chat required.
        </p>
      </SurfaceCard>
    );
  }

  if (loading) {
    return (
      <SurfaceCard className="h-fit">
        <div className="flex items-center gap-2 text-sm text-[var(--text-muted)]" role="status">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading venue pack…
        </div>
      </SurfaceCard>
    );
  }

  if (error) {
    return (
      <SurfaceCard className="h-fit">
        <div role="alert" className="space-y-3 text-sm text-amber-200">
          <p>{error}</p>
          <button type="button" className="sb-btn-secondary" onClick={onRetry}>
            Retry
          </button>
        </div>
      </SurfaceCard>
    );
  }

  if (!detail || detail.venue.id !== selectedId) {
    return null;
  }

  const { pack, venue } = detail;
  const safeApplyUrl =
    pack.applyUrl && isSafeHttpUrl(pack.applyUrl) ? pack.applyUrl : null;
  const displayNotes =
    pack.notes?.replace(/^seed:dfw-venue-pack:[^\s]+\s*—\s*/i, "") ?? null;

  return (
    <SurfaceCard className="h-fit space-y-4 wrap-anywhere">
      <div>
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">{venue.name}</h2>
        <p className="text-xs text-[var(--text-muted)]">
          {[venue.city, pack.region ?? venue.region].filter(Boolean).join(", ")}
        </p>
        <ProvenanceBadge provenance={venueProvenance({ notes: [venue.notes, pack.notes].filter(Boolean).join("\n") || null, email: pack.bookingEmail }, artistSlug, safeApplyUrl)} />
      </div>
      {detail.heldBookings?.length ? (
        <section aria-label="Held bookings" className="space-y-2 text-sm">
          <h3 className="font-semibold">Shows on hold</h3>
          {canManage ? <p>Record a show once the venue agrees to the date and terms.</p> : null}
          <ul className="space-y-2">
            {detail.heldBookings.map(({ id, title, targetDate }) => (
              <li key={id} className="flex flex-wrap items-center gap-2">
                <span>{title}{targetDate ? ` · ${targetDate.slice(0, 10)}` : ""}</span>
                <Link href={`/booking?opportunity=${encodeURIComponent(id)}#opportunity-${encodeURIComponent(id)}`}
                  className="sb-btn-secondary min-h-11">{canManage ? "Review and confirm show" : "View held booking"}</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <VenueSchedule key={venue.id} venue={venue} artistId={canManage ? artistId : null}
        suggestion={detail.suggestedNextContactAt ?? null} onSaved={onScheduleSaved} />

      <VenueRelationshipCard key={`rel-${venue.id}`} venueId={venue.id} artistId={artistId} canManage={canManage}
        today={new Date().toLocaleDateString("en-CA")} />

      <VenueDoNotContact key={`dnc-${venue.id}`} venue={venue} artistId={artistId} canManage={canManage} onSaved={onDoNotContactSaved} />

      <dl className="space-y-2 text-sm">
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Booking email
          </dt>
          <dd className="text-[var(--text-primary)]">
            {pack.bookingEmail ?? "No contact email on file"}
          </dd>
        </div>
        {pack.phone ? (
          <div>
            <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Phone
            </dt>
            <dd>{pack.phone}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Apply URL
          </dt>
          <dd>
            {safeApplyUrl !== null ? (
              <a
                href={safeApplyUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
              >
                Open application
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            ) : (
              <span className="text-[var(--text-muted)]">
                {pack.applyUrl ? "This link could not be opened safely. Check the application address on the venue’s website or use its booking email." : "No application link saved."}
              </span>
            )}
          </dd>
        </div>
        {pack.capacity != null ? (
          <div>
            <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Capacity
            </dt>
            <dd>{pack.capacity}</dd>
          </div>
        ) : null}
        {displayNotes ? (
          <div>
            <dt className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Notes
            </dt>
            <dd className="text-xs text-[var(--text-muted)]">{displayNotes}</dd>
          </div>
        ) : null}
      </dl>

      {pack.webApplicationFirst ? (
        <p className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-muted)]">
          This venue takes booking requests through a web form.{" "}
          {safeApplyUrl
            ? "You can track the application in Tasks."
            : "Find the application link on the venue’s website before you start."}{" "}
          Someone on your team must review Gmail drafts before anything sends.
        </p>
      ) : null}

      <p className="text-xs text-[var(--text-muted)]">
        Your team owns outreach. BandDuder records opportunities and prospects only. Nothing
        auto-pitches or auto-sends.
      </p>

      {actionError ? (
        <div role="alert" className="text-sm text-red-200">{actionError}</div>
      ) : null}
      {actionNotice ? (
        <div role="status" className="space-y-2 text-sm text-emerald-200">
          <p>{actionNotice}</p>
          <div className="flex flex-col gap-2">
            <Link href="/prospects" className="text-[var(--accent)] hover:underline">
              View in {APP_NAV_LABELS["/prospects"]} →
            </Link>
            <Link href="/booking-campaigns" className="text-[var(--accent)] hover:underline">
              Add to a pitch campaign →
            </Link>
            <Link href="/booking" className="text-[var(--accent)] hover:underline">
              Open booking pipeline →
            </Link>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <button
          type="button"
          disabled={!canManage || actionBusy != null}
          className="sb-btn-primary w-full justify-center"
          onClick={onCreateOpportunity}
        >
          {actionBusy === "opportunity" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : null}
          Create opportunity
        </button>
        <button
          type="button"
          disabled={
            !canManage ||
            actionBusy != null ||
            (!pack.bookingEmail && !safeApplyUrl)
          }
          className="sb-btn-secondary w-full justify-center"
          onClick={onCreateProspect}
        >
          {actionBusy === "prospect" ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : null}
          Create prospect
        </button>
        {!pack.bookingEmail && !safeApplyUrl ? (
          <p className="text-xs text-[var(--text-muted)]">
            Add a booking email or safe apply URL on this venue before creating a prospect.
          </p>
        ) : null}
        <AskGrokBot
          key={venue.id}
          artistId={artistId}
          defaultKind="call"
          venueId={venue.id}
          defaultSummary={`${venue.name}: `}
          disabled={!canManage}
        />
      </div>
    </SurfaceCard>
  );
}
