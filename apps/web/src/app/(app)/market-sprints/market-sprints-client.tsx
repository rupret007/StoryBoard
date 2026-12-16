"use client";

import { Badge, EmptyState, SurfaceCard } from "@storyboard/ui";
import { MapPinned, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { BookingMarketSprint, BookingMarketSprintProgress } from "@/lib/types";

type SprintFields = {
  name: string;
  city: string;
  region: string;
  start: string;
  end: string;
  qualified: string;
  outreach: string;
  booked: string;
};

function initialFields(sprint?: BookingMarketSprint): SprintFields {
  return {
    name: sprint?.name ?? "",
    city: sprint?.city ?? "",
    region: sprint?.region ?? "",
    start: sprint?.targetDateWindowStart?.slice(0, 10) ?? "",
    end: sprint?.targetDateWindowEnd?.slice(0, 10) ?? "",
    qualified: sprint?.targetQualifiedCount?.toString() ?? "",
    outreach: sprint?.targetOutreachCount?.toString() ?? "",
    booked: sprint?.targetBookedCount?.toString() ?? ""
  };
}

function SprintForm({ sprint, busy, onSave, onCancel }: {
  sprint?: BookingMarketSprint;
  busy: boolean;
  onSave: (fields: SprintFields, original?: SprintFields) => Promise<void>;
  onCancel?: () => void;
}) {
  const [original] = useState(() => initialFields(sprint));
  const [fields, setFields] = useState(original);
  const [error, setError] = useState<string | null>(null);
  function update(key: keyof SprintFields, value: string) {
    setFields((current) => ({ ...current, [key]: value }));
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields.name.trim() || !fields.city.trim()) {
      setError("Enter a sprint name and city.");
      return;
    }
    if (fields.start && fields.end && fields.start > fields.end) {
      setError("The end date must be on or after the start date.");
      return;
    }
    setError(null);
    if (sprint && (Object.keys(fields) as (keyof SprintFields)[]).every((key) => fields[key] === original[key])) {
      onCancel?.();
      return;
    }
    await onSave(fields, sprint ? original : undefined);
  }
  return (
    <form className="mt-4 space-y-4" onSubmit={(event) => void submit(event)}>
      <div className="grid gap-3 sm:grid-cols-3">
        {([
          ["name", "Sprint name", 160],
          ["city", "City", 120],
          ["region", "Region / state", 120]
        ] as const).map(([key, label, max]) => (
          <label key={key}>
            <span className="sb-label">{label}</span>
            <input className="sb-input mt-1.5" required={key !== "region"} maxLength={max}
              value={fields[key]} onChange={(event) => update(key, event.target.value)} />
          </label>
        ))}
      </div>
      <fieldset>
        <legend className="sb-label">Target show dates (optional)</legend>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <label><span className="sb-label">Start date</span>
            <input className="sb-input mt-1.5" type="date" value={fields.start}
              max={fields.end || undefined} onChange={(event) => update("start", event.target.value)} />
          </label>
          <label><span className="sb-label">End date</span>
            <input className="sb-input mt-1.5" type="date" value={fields.end}
              min={fields.start || undefined} onChange={(event) => update("end", event.target.value)} />
          </label>
        </div>
      </fieldset>
      <fieldset>
        <legend className="sb-label">Targets (optional)</legend>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          {([["qualified", "Qualified leads"], ["outreach", "Outreach"], ["booked", "Bookings"]] as const).map(([key, label]) => (
            <label key={key}><span className="sb-label">{label}</span>
              <input className="sb-input mt-1.5" type="number" min="1" max="1000000" step="1"
                value={fields[key]} onChange={(event) => update(key, event.target.value)} />
            </label>
          ))}
        </div>
      </fieldset>
      {error && <p role="alert" className="text-sm text-rose-200">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="sb-btn-primary" type="submit" disabled={busy}>
          {!sprint && <Plus className="h-4 w-4" />}{sprint ? "Save plan" : "Create sprint"}
        </button>
        {onCancel && <button className="sb-btn-secondary" type="button" disabled={busy} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function sprintPayload(fields: SprintFields, original?: SprintFields) {
  const date = (value: string) => value ? `${value}T00:00:00.000Z` : null;
  const count = (value: string) => value ? Number(value) : null;
  const changed = (key: keyof SprintFields) => !original || fields[key] !== original[key];
  return {
    ...(changed("name") ? { name: fields.name.trim() } : {}),
    ...(changed("city") ? { city: fields.city.trim() } : {}),
    ...(changed("region") ? { region: fields.region.trim() || null } : {}),
    ...(changed("start") ? { targetDateWindowStart: date(fields.start) } : {}),
    ...(changed("end") ? { targetDateWindowEnd: date(fields.end) } : {}),
    ...(changed("qualified") ? { targetQualifiedCount: count(fields.qualified) } : {}),
    ...(changed("outreach") ? { targetOutreachCount: count(fields.outreach) } : {}),
    ...(changed("booked") ? { targetBookedCount: count(fields.booked) } : {})
  };
}

function SprintProgress({ sprint, artistId }: { sprint: BookingMarketSprint; artistId: string | null }) {
  const apiFetch = scopedApiFetch(artistId);
  const [progress, setProgress] = useState<BookingMarketSprintProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setProgress(await apiFetch<BookingMarketSprintProgress>(`/market-sprints/${sprint.id}/progress`));
    } catch (caught) {
      setProgress(null);
      setError(caught instanceof Error ? caught.message : "Could not load sprint progress");
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-3 space-y-2">
    <button className="sb-btn-secondary" type="button" disabled={busy} onClick={() => void load()}>
      {busy ? "Loading progress…" : progress ? "Refresh progress" : "View progress"}
    </button>
    {error && <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
    <div aria-live="polite" className="text-sm text-[var(--text-muted)]">
    {progress && <>
      <p>Qualified: {progress.qualified} / {sprint.targetQualifiedCount ?? "no target"}</p>
      <p>Prospects contacted in StoryBoard: {progress.contacted} / {sprint.targetOutreachCount ?? "no target"}</p>
      <p>Confirmed bookings: {progress.booked} / {sprint.targetBookedCount ?? "no target"}</p>
      <p className="mt-1 text-xs">Sends count distinct prospects with a recorded sent delivery. Manually sent drafts are not counted. Bookings count confirmed or completed gigs linked to this sprint.</p>
    </>}
    </div>
  </div>;
}

export function MarketSprintsClient({ artistId, canManage, initialSprints }: {
  artistId: string | null;
  canManage: boolean;
  initialSprints: BookingMarketSprint[];
}) {
  const apiFetch = scopedApiFetch(artistId);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [createKey, setCreateKey] = useState(0);
  const [saved, setSaved] = useState<{ source: BookingMarketSprint[]; records: Record<string, BookingMarketSprint> } | null>(null);

  async function save(fields: SprintFields, id?: string, original?: SprintFields) {
    if (!canManage || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiFetch<BookingMarketSprint>(id ? `/market-sprints/${id}` : "/market-sprints", {
        method: id ? "PATCH" : "POST",
        json: { ...sprintPayload(fields, original), ...(!id ? { status: "active" } : {}) }
      });
      if (id) {
        setSaved((previous) => ({ source: initialSprints, records: {
          ...(previous?.source === initialSprints ? previous.records : {}), [id]: result
        } }));
        setEditing(null);
      } else setCreateKey((key) => key + 1);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save market sprint");
    } finally {
      setBusy(false);
    }
  }

  async function status(id: string, value: BookingMarketSprint["status"]) {
    if (!canManage || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/market-sprints/${id}`, { method: "PATCH", json: { status: value } });
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update market sprint");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {error && <p role="alert" className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p>}
      {canManage && <SurfaceCard>
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">Start a market sprint</h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">Choose a city and optionally set a show window and booking targets.</p>
        <SprintForm key={createKey} busy={busy} onSave={(fields) => save(fields)} />
      </SurfaceCard>}
      {initialSprints.length ? <div className="grid gap-4 md:grid-cols-2">
        {initialSprints.map((initial) => {
          const sprint = (saved?.source === initialSprints && saved.records[initial.id]) || initial;
          return <SurfaceCard key={sprint.id}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold text-[var(--text-primary)]">{sprint.name}</h2>
              <p className="mt-1 flex items-center gap-1 text-xs text-[var(--text-muted)]">
                <MapPinned className="h-3 w-3" />{[sprint.city, sprint.region, sprint.country].filter(Boolean).join(", ")}
              </p>
            </div>
            <Badge variant={sprint.status === "active" ? "success" : "neutral"}>{sprint.status}</Badge>
          </div>
          {editing === sprint.id ? <SprintForm sprint={sprint} busy={busy}
            onSave={(fields, original) => save(fields, sprint.id, original)} onCancel={() => setEditing(null)} /> : <>
            <p className="mt-3 text-sm text-[var(--text-muted)]">
              Show window: {sprint.targetDateWindowStart?.slice(0, 10) ?? "Open"} – {sprint.targetDateWindowEnd?.slice(0, 10) ?? "Open"}
            </p>
            <p className="mt-1 text-sm text-[var(--text-muted)]">
              Targets: {sprint.targetQualifiedCount ?? "—"} qualified · {sprint.targetOutreachCount ?? "—"} outreach · {sprint.targetBookedCount ?? "—"} bookings
            </p>
            <SprintProgress sprint={sprint} artistId={artistId} />
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <a className="sb-btn-secondary" href={`/prospects?sprint=${sprint.id}`}>Open leads</a>
              {canManage && <button className="sb-btn-secondary" type="button" disabled={busy || editing !== null}
                onClick={() => { setError(null); setEditing(sprint.id); }}>Edit plan</button>}
              <select disabled={busy || !canManage || editing !== null} aria-label={`Status for ${sprint.name}`}
                className="sb-select" value={sprint.status}
                onChange={(event) => void status(sprint.id, event.target.value as BookingMarketSprint["status"])}>
                {["draft", "active", "completed", "abandoned"].map((value) => <option key={value}>{value}</option>)}
              </select>
            </div>
          </>}
        </SurfaceCard>;
        })}
      </div> : <EmptyState title="No market sprints yet" description={canManage
        ? "Pick one city and build a deliberate, measurable outreach loop."
        : "An owner or member can start a market sprint for this band."} icon={<MapPinned className="h-6 w-6" />} />}
    </div>
  );
}
