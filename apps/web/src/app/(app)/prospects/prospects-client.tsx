"use client";

import { BookingRecordFocus } from "../booking/booking-record-focus";

import { FestivalSearch } from "./festival-search";
import { Badge, EmptyState, SurfaceCard } from "@storyboard/ui";
import { Compass, ExternalLink, Plus, Search, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { outreachProfileLink, safeExternalUrl } from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";
import { BookingProfileSummary } from "@/components/booking-profile-summary";
import { BuyerContactLinker } from "@/components/buyer-contact-linker";
import type { BookingMarketSprint, BookingProfileResponse, BookingProspect, Contact } from "@/lib/types";
import { prospectStatusLabel } from "@/lib/booking-stage-labels";

type DiscoverySignal = Omit<BookingProspect, "id"> & {
  sourceMetadata?: Record<string, unknown>;
  saved: boolean;
};

type DiscoveryResponse = {
  mode: "ticketmaster" | "manual";
  reason?: string;
  signals: DiscoverySignal[];
};

const kinds = ["venue", "festival", "private_event", "corporate_event"] as const;
const statuses = ["discovered", "qualified", "disqualified"] as const;

function messageFrom(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

export function ProspectsClient({
  festivalListingsLicensed = false,
  artistId,
  accessState,
  loadError,
  contextError,
  profileAvailable,
  prospectsAvailable,
  initialProfile,
  initialProspects,
  contacts,
  sprints
}: {
  festivalListingsLicensed?: boolean;
  artistId: string | null;
  accessState: "manage" | "read_only" | "unavailable";
  loadError: string | null;
  contextError: string;
  profileAvailable: boolean;
  prospectsAvailable: boolean;
  initialProfile: BookingProfileResponse;
  initialProspects: BookingProspect[];
  contacts: Contact[];
  sprints: BookingMarketSprint[];
}) {
  const router = useRouter();
  const canManage = Boolean(artistId) && accessState === "manage" && !loadError;
  const apiFetch = scopedApiFetch(canManage ? artistId : null);
  const profile = initialProfile.profile;
  const [market, setMarket] = useState({
    city: profile?.homeCity ?? "",
    region: profile?.homeRegion ?? "",
    country: profile?.homeCountry ?? "US",
    keyword: ""
  });
  const [signals, setSignals] = useState<DiscoveryResponse | null>(null);
  const [manual, setManual] = useState({
    kind: "venue" as (typeof kinds)[number],
    name: "",
    city: profile?.homeCity ?? "",
    region: profile?.homeRegion ?? "",
    country: profile?.homeCountry ?? "US",
    websiteUrl: "",
    capacity: "",
    notes: "",
    marketSprintId: ""
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function searchMarket(event: React.FormEvent) {
    event.preventDefault();
    setBusy("search");
    setError(null);
    try {
      const params = new URLSearchParams({ city: market.city });
      if (market.region) params.set("region", market.region);
      if (market.country) params.set("country", market.country);
      if (market.keyword) params.set("keyword", market.keyword);
      setSignals(await apiFetch<DiscoveryResponse>(`/booking-prospects/discover?${params}`));
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(null);
    }
  }

  async function saveProspect(input: Record<string, unknown>, key: string) {
    setBusy(key);
    setError(null);
    try {
      await apiFetch("/booking-prospects", { method: "POST", json: input });
      router.refresh();
      if (key.startsWith("signal-")) {
        setSignals((current) =>
          current
            ? {
                ...current,
                signals: current.signals.map((signal) =>
                  signal.sourceRef === input.sourceRef ? { ...signal, saved: true } : signal
                )
              }
            : current
        );
      }
      return true;
    } catch (caught) {
      setError(messageFrom(caught));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function createManual(event: React.FormEvent) {
    event.preventDefault();
    const saved = await saveProspect(
      {
        kind: manual.kind,
        name: manual.name,
        city: manual.city,
        region: manual.region || null,
        country: manual.country || null,
        websiteUrl: manual.websiteUrl || null,
        capacity: manual.capacity ? Number(manual.capacity) : null,
        notes: manual.notes || null,
        marketSprintId: manual.marketSprintId || null
      },
      "manual"
    );
    if (saved) setManual((current) => ({ ...current, name: "", websiteUrl: "", capacity: "", notes: "" }));
  }

  async function updateStatus(id: string, status: (typeof statuses)[number]) {
    await savePatch(id, { status }, `status-${id}`);
  }

  async function savePatch(id: string, json: Record<string, unknown>, key: string) {
    setBusy(key);
    setError(null);
    try {
      await apiFetch(`/booking-prospects/${id}`, { method: "PATCH", json });
      router.refresh();
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(null);
    }
  }

  async function convert(id: string) {
    setBusy(`convert-${id}`);
    setError(null);
    try {
      await apiFetch(`/booking-prospects/${id}/convert`, {
        method: "POST",
        json: {}
      });
      router.refresh();
    } catch (caught) {
      setError(messageFrom(caught));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      {loadError ? <div role="alert" className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"><p>{loadError}</p><button type="button" className="sb-btn-secondary mt-2" onClick={() => router.refresh()}>Retry loading</button></div> : contextError ? <div role="alert" className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"><p>{contextError}</p><button type="button" className="sb-btn-secondary mt-2" onClick={() => router.refresh()}>Reload context</button></div> : !canManage ? <p className="text-sm text-[var(--text-muted)]">{accessState === "read_only" ? "You have read-only access. An owner or member can update the booking profile and leads." : "Changes are unavailable until your band permissions can be verified."}</p> : null}
      {error ? (
        <p role="alert" className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">
          {error}
        </p>
      ) : null}

      {artistId && canManage && <FestivalSearch artistId={artistId} canManage={canManage && festivalListingsLicensed} />}
      <BookingProfileSummary initialProfile={profileAvailable ? initialProfile : null} />
      <fieldset disabled={!canManage} className="min-w-0 space-y-6">
      <SurfaceCard>
        <div className="flex items-center gap-2"><Compass className="h-4 w-4 text-[var(--accent)]" /><h2 className="text-sm font-semibold text-[var(--text-primary)]">Search one market</h2></div>
        <p className="mt-1 text-xs text-[var(--text-muted)]">You can add venues and events yourself, or look for listings if Ticketmaster is connected.</p>
        <form className="mt-4 grid gap-3 md:grid-cols-4" onSubmit={(event) => void searchMarket(event)}>
          <FormInput required label="City" value={market.city} onChange={(city) => setMarket({ ...market, city })} />
          <FormInput label="Region" value={market.region} onChange={(region) => setMarket({ ...market, region })} />
          <FormInput label="Country" value={market.country} onChange={(country) => setMarket({ ...market, country })} />
          <FormInput label="Keyword" value={market.keyword} onChange={(keyword) => setMarket({ ...market, keyword })} />
          <div className="md:col-span-4"><button className="sb-btn-primary" disabled={busy === "search"} type="submit"><Search className="h-4 w-4" />Search listings</button></div>
        </form>
        <p role="status" className="sr-only">
          {signals?.mode === "manual" ? signals.reason : signals ? `${signals.signals.length} search results.` : ""}
        </p>
        {signals ? (
          <div className="mt-5 space-y-3" data-testid="market-search-results">
            {signals.mode === "manual" ? <p className="rounded-lg border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">{signals.reason}</p> : null}
            {signals.mode === "ticketmaster" && signals.signals.length === 0 ? (
              <p className="text-sm text-[var(--text-muted)]">No listings found. Try a different city, region, or keyword.</p>
            ) : null}
            {signals.signals.map((signal) => (
              <div key={signal.sourceRef} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-3">
                <div><p className="font-medium text-[var(--text-primary)]">{signal.name}</p><p className="text-xs text-[var(--text-muted)]">{signal.kind.replace("_", " ")} · {[signal.city, signal.region, signal.country].filter(Boolean).join(", ")}</p></div>
                <button className="sb-btn-secondary" aria-label={`${signal.saved ? "Saved" : "Save prospect"}: ${signal.name}`} disabled={signal.saved || busy === `signal-${signal.sourceRef}`} onClick={() => void saveProspect({ ...signal, saved: undefined }, `signal-${signal.sourceRef}`)} type="button">{signal.saved ? "Saved" : "Save prospect"}</button>
              </div>
            ))}
          </div>
        ) : null}
      </SurfaceCard>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <SurfaceCard>
          <BookingRecordFocus prefix="prospect-" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Booking leads</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">Mark a lead as a good fit before adding it to a pitch.</p>
          {!loadError && !prospectsAvailable ? <p role="alert" className="mt-5 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">Prospects could not be loaded. An unavailable list does not mean this band has no leads.</p> : !loadError && initialProspects.length === 0 ? <div className="mt-5"><EmptyState title="No booking leads yet" description={canManage ? "Add a venue or event you’d like to play." : "An owner or member can add venues and events."} icon={<Sparkles className="h-6 w-6" />} action={canManage ? <a href="#add-lead" className="sb-btn-secondary">Add a lead</a> : null} /></div> : <div className="mt-4 space-y-3">{initialProspects.map((prospect) => <ProspectRow key={prospect.id} artistId={canManage ? artistId : null} prospect={prospect} contacts={contacts} busy={busy} onStatus={updateStatus} onConvert={convert} onLinked={() => router.refresh()} />)}</div>}
        </SurfaceCard>

        <div className="space-y-6">
          <SurfaceCard id="add-lead" className="scroll-mt-20">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Add a lead</h2>
            <form className="mt-4 space-y-3" onSubmit={(event) => void createManual(event)}>
              <label className="block"><span className="sb-label">Lead type</span><select className="sb-select mt-1.5" value={manual.kind} onChange={(event) => setManual({ ...manual, kind: event.target.value as typeof manual.kind })}>{kinds.map((kind) => <option key={kind} value={kind}>{kind.replace("_", " ")}</option>)}</select></label>
              <FormInput required label="Name" value={manual.name} onChange={(name) => setManual({ ...manual, name })} />
              <FormInput required label="City" value={manual.city} onChange={(city) => setManual({ ...manual, city })} />
              <FormInput label="Region" value={manual.region} onChange={(region) => setManual({ ...manual, region })} />
              <FormInput label="Website (optional)" type="url" value={manual.websiteUrl} onChange={(websiteUrl) => setManual({ ...manual, websiteUrl })} />
              <FormInput label="Capacity (optional)" type="number" value={manual.capacity} onChange={(capacity) => setManual({ ...manual, capacity })} />
              <label className="block"><span className="sb-label">Market sprint</span><select className="sb-select mt-1.5" value={manual.marketSprintId} onChange={(event) => setManual({ ...manual, marketSprintId: event.target.value })}><option value="">Unassigned</option>{sprints.map((sprint) => <option key={sprint.id} value={sprint.id}>{sprint.name}</option>)}</select></label>
              <label className="block"><span className="sb-label">Research notes</span><textarea className="sb-input mt-1.5 min-h-20" value={manual.notes} onChange={(event) => setManual({ ...manual, notes: event.target.value })} /></label>
              <button className="sb-btn-primary" disabled={busy === "manual"} type="submit"><Plus className="h-4 w-4" />Save lead</button>
            </form>
          </SurfaceCard>
        </div>
      </div>
      </fieldset>
    </div>
  );
}

// A saved HTTP website can still be inspected intentionally. It never earns
// the HTTPS reference preference in the desk. Do not silently change protocol.
function savedVenueWebsite(value: string | null | undefined) {
  const profile = outreachProfileLink(value);
  if (profile || !value || !value.toLowerCase().startsWith("http://")) return profile;
  const href = safeExternalUrl(value);
  if (!href || new URL(href).port || !outreachProfileLink(value.replace(/^http:/i, "https:"))) return null;
  return href;
}

function ProspectRow({ artistId, prospect, contacts, busy, onStatus, onConvert, onLinked }: { artistId: string | null; prospect: BookingProspect; contacts: Contact[]; busy: string | null; onStatus: (id: string, status: (typeof statuses)[number]) => Promise<void>; onConvert: (id: string) => Promise<void>; onLinked: () => void }) {
  const website = savedVenueWebsite(prospect.websiteUrl);
  return <div id={`prospect-${prospect.id}`} tabIndex={-1} role="group" aria-label={prospect.name} className="scroll-mt-6 rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><p className="min-w-0 font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">{prospect.name}</p><Badge variant={prospect.status === "qualified" ? "success" : prospect.status === "disqualified" ? "neutral" : prospect.status === "converted" ? "violet" : "accent"}>{prospectStatusLabel(prospect.status)}</Badge></div><p className="mt-1 text-xs text-[var(--text-muted)]">{prospect.kind.replace("_", " ")} · {[prospect.city, prospect.region, prospect.country].filter(Boolean).join(", ")}{prospect.capacity ? ` · ${prospect.capacity.toLocaleString()} cap` : ""}</p>{prospect.notes ? <p className="mt-2 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{prospect.notes}</p> : null}</div>{website ? (
      <a className="inline-flex min-h-11 items-center gap-1 text-sm text-[var(--accent)] underline"
        href={website} aria-label={`Research ${prospect.name}${website.startsWith("http:") ? " via HTTP" : ""} (opens in a new tab)`} target="_blank" rel="noopener noreferrer">
        Research{website.startsWith("http:") ? " (HTTP)" : ""} <ExternalLink aria-hidden="true" className="h-4 w-4" />
      </a>
    ) : prospect.websiteUrl ? <span className="text-sm text-[var(--text-muted)]">Check the saved website before using it.</span> : null}</div><div className="mt-3 flex flex-wrap items-center gap-2"><select aria-label={`Status for ${prospect.name}`} className="sb-select py-2 text-xs" value={prospect.status === "converted" ? "converted" : prospect.status} disabled={prospect.status === "converted" || busy === `status-${prospect.id}`} onChange={(event) => void onStatus(prospect.id, event.target.value as (typeof statuses)[number])}>{prospect.status === "converted" ? <option value="converted">In booking</option> : statuses.map((status) => <option key={status} value={status}>{prospectStatusLabel(status)}</option>)}</select>{prospect.status !== "converted" ? <BuyerContactLinker artistId={artistId} prospectId={prospect.id} contacts={contacts} onLinked={onLinked} /> : null}{prospect.contact ? <span className="text-xs text-[var(--text-muted)] [overflow-wrap:anywhere]">Buyer: {prospect.contact.fullName}{prospect.contact.email ? ` · ${prospect.contact.email}` : " · no email"}</span> : null}{prospect.contact?.email ? <span className="text-xs text-[var(--text-muted)]">Check this saved email before using it.</span> : null}{prospect.status === "qualified" ? <button type="button" className="sb-btn-primary py-2 text-xs" disabled={busy === `convert-${prospect.id}`} onClick={() => void onConvert(prospect.id)}>Convert to booking</button> : null}{prospect.opportunity ? <a className="sb-btn-secondary py-2 text-xs" href="/booking">Open pipeline</a> : null}</div></div>;
}

function FormInput({ label, value, onChange, type = "text", required = false }: { label: string; value: string; onChange: (value: string) => void; type?: string; required?: boolean }) {
  return <label className="block"><span className="sb-label">{label}</span><input required={required} type={type} className="sb-input mt-1.5" value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}
