"use client";

import { Badge } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { operatorActionErrorMessage } from "@storyboard/shared";
import { apiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";
import {
  VENUE_PIPELINE_FILTERS,
  venuePipelineRows,
  type VenuePipelineFilter,
  type VenuePipelineInput,
  type VenuePipelineOpportunity,
  type VenuePipelineStage
} from "@/lib/band-manager-view";

const STAGE_VARIANT: Record<VenuePipelineStage, "neutral" | "accent" | "warning" | "success" | "violet"> = {
  pitched: "accent",
  hold: "warning",
  booked: "success",
  re_pitch: "violet",
  open: "neutral"
};

const STAGE_BORDER: Record<VenuePipelineStage, string> = {
  pitched: "border-l-[var(--accent)]",
  hold: "border-l-[var(--warning)]",
  booked: "border-l-[var(--success)]",
  re_pitch: "border-l-[var(--secondary)]",
  open: "border-l-[var(--border-strong)]"
};

/** Scannable venue stages for the current band. Opening a card does not contact the venue. */
export function VenuePipelineBoard({
  venues,
  opportunities,
  opportunitiesLoadError,
  memberships,
  currentArtistId,
  timeZone = null
}: {
  venues: VenuePipelineInput[];
  opportunities: VenuePipelineOpportunity[] | null;
  opportunitiesLoadError: boolean;
  memberships: { artistId: string; artistName: string }[];
  currentArtistId: string | null;
  timeZone?: string | null;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState<VenuePipelineFilter>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rows = venuePipelineRows(venues, opportunitiesLoadError ? null : opportunities, new Date(), currentArtistId, timeZone);
  const visible = filter === "all" ? rows : rows.filter((row) => row.stage === filter);
  const stagesUnknown = opportunitiesLoadError || opportunities === null;

  async function switchBand(artistId: string) {
    if (artistId === currentArtistId || busy) return;
    setBusy(true);
    setError("");
    try {
      await apiFetch("/auth/session/artist", { method: "POST", json: { artistId } });
      captureBandEvent("band_switched", { surface: "workspace", action: "switch" });
      router.refresh();
    } catch (cause) {
      setError(operatorActionErrorMessage(cause, "Could not switch bands. Reload Venues and try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="venue-pipeline-heading" data-testid="pipeline-board" className="min-w-0 space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="venue-pipeline-heading" className="text-lg font-semibold">Pipeline</h2>
        <p className="shrink-0 whitespace-nowrap text-[11px] font-semibold uppercase text-[var(--text-muted)]">
          {filter === "all" ? `${rows.length} venues` : `${visible.length} of ${rows.length}`}
        </p>
      </div>
      {memberships.length > 1 ? (
        <div role="group" aria-label="Band" className="flex gap-2 overflow-x-auto pb-1">
          {memberships.map((band) => {
            const active = band.artistId === currentArtistId;
            return (
              <button key={band.artistId} type="button" aria-pressed={active} disabled={busy}
                className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-medium ${active ? "bg-[var(--text-primary)] text-[var(--canvas)]" : "bg-[var(--surface-2)] text-[var(--text-secondary)]"}`}
                onClick={() => void switchBand(band.artistId)}>{band.artistName}</button>
            );
          })}
        </div>
      ) : null}
      <div role="group" aria-label="Venue stage" className="flex gap-2 overflow-x-auto pb-1">
        {VENUE_PIPELINE_FILTERS.map((item) => (
          <button key={item.id} type="button" aria-pressed={filter === item.id}
            className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-sm font-medium ${filter === item.id ? "bg-[var(--warning)] text-[var(--canvas)]" : "bg-[var(--surface-2)] text-[var(--text-secondary)]"}`}
            onClick={() => setFilter(item.id)}>{item.label}</button>
        ))}
      </div>
      {error ? <p role="alert" className="text-sm text-amber-100">{error}</p> : null}
      {stagesUnknown ? <p role="alert" className="text-sm text-amber-100">Booking stages could not be loaded. Refresh before trusting pitched, hold, or booked.</p> : null}
      {stagesUnknown && filter !== "all" ? (
        <p className="text-sm text-[var(--text-secondary)]">Stage filters stay empty until booking stages load.</p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-[var(--text-secondary)]">{rows.length === 0 ? "No venues are saved for this band yet." : "No venues are in this stage."}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {visible.map((row) => (
            <li key={row.id} className="min-w-0">
              <a href={`/venues?venue=${encodeURIComponent(row.id)}`}
                className={`block min-w-0 rounded-xl border border-[var(--border)] border-l-4 bg-[var(--surface-0)] p-3 ${row.stage ? STAGE_BORDER[row.stage] : "border-l-[var(--border-strong)]"}`}>
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 font-semibold wrap-anywhere">{row.name}</p>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    {row.stage && row.stage !== "open" && row.stageLabel ? <Badge variant={STAGE_VARIANT[row.stage]}>{row.stageLabel}</Badge> : null}
                    {row.doNotContact ? <Badge variant="danger">Do not contact</Badge> : null}
                  </span>
                </div>
                <p className="mt-1 text-sm text-[var(--text-secondary)] wrap-anywhere">{row.cityLine}</p>
                <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
                  <span>Last touch {row.lastTouch}</span>
                  <span>Next re-pitch {row.nextRepitch}</span>
                </p>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
