"use client";

import { operatorActionErrorMessage, type DateSlate, type DateSlateEntry } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

export type BestDatesView = DateSlate & {
  timezone: string;
  weeks: number;
  truncated: boolean;
  rules: { maxDriveMinutes: number | null; regions: string[] };
};

type Staged = { approvalId: string; status: string; reused: boolean };

const pairKey = (entry: Pick<DateSlateEntry, "venueId" | "date">) => `${entry.venueId}:${entry.date}`;

function stageError(cause: unknown) {
  const message = cause && typeof cause === "object" && "message" in cause ? cause.message : null;
  if (typeof message === "string" && /Nothing was staged\.$/.test(message) && message.length <= 200) return `${message} Reload to see the latest Best dates.`;
  return operatorActionErrorMessage(cause,
    "Could not check whether the hold request was staged. Open Approvals before you tap again.", [
      ["A hold request for this venue and night was already approved in Approvals.", "A hold request for this venue and night was already approved. Check Approvals."],
      ["Another hold request for this venue and night was just decided. Reload Best dates before you ask again.", "Another hold request for this venue and night was just decided. Reload Best dates before you ask again."],
      ["Choose a venue and night from Best dates.", "Reload the page, then choose a venue and night from Best dates."]
    ]);
}

/**
 * The best venue and open-night pairs for this band, each with one plain
 * reason. Staging only adds a pending hold request to Approvals; nothing is
 * held, sent or emailed.
 */
export function BestDatesCard({ slate, loadError, artistId, canManage }: {
  slate: BestDatesView | null;
  loadError: boolean;
  artistId: string | null;
  canManage: boolean;
}) {
  const api = scopedApiFetch(artistId);
  const [staged, setStaged] = useState<Record<string, Staged>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (loadError || !slate) {
    return (
      <SurfaceCard>
        <section aria-labelledby="best-dates-heading" data-testid="best-dates">
          <h2 id="best-dates-heading" className="text-lg font-semibold">Best dates</h2>
          <p role="alert" className="text-sm text-rose-200">Best dates could not be loaded. Reload to try again.</p>
        </section>
      </SurfaceCard>
    );
  }

  async function stage(entry: DateSlateEntry) {
    const key = pairKey(entry);
    setBusyKey(key);
    setError(null);
    try {
      const result = await api<Staged>("/weekend-board/best-dates/hold-request", { method: "POST", json: { venueId: entry.venueId, date: entry.date } });
      setStaged((current) => ({ ...current, [key]: result }));
    } catch (cause) {
      setError(stageError(cause));
    } finally {
      setBusyKey(null);
    }
  }

  const { counts } = slate;
  return (
    <SurfaceCard>
      <section aria-labelledby="best-dates-heading" data-testid="best-dates">
        <h2 id="best-dates-heading" className="text-lg font-semibold">Best dates</h2>
        <p className="text-sm text-slate-300">
          Venues and open nights for this band over the next {slate.weeks} weeks, best first. Nights with anyone away are left out, and so are venues past your drive limit, outside your regions, or missing the drive time or region those rules need.
        </p>
        {slate.entries.length ? (
          <ol className="mt-3 space-y-2" aria-label="Best venue and night pairs">
            {slate.entries.map((entry) => {
              const key = pairKey(entry);
              const done = staged[key];
              return (
                <li key={key} data-testid="best-date" className="flex flex-col gap-2 rounded border border-emerald-400 bg-emerald-500/10 p-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="break-words font-medium">{entry.label} · {entry.venueName}{entry.city ? `, ${entry.city}` : ""}</p>
                    <p className="break-words text-slate-300">{entry.reason}</p>
                  </div>
                  {done ? (
                    <p role="status" className="text-sm font-semibold">
                      {done.reused ? "Already waiting in Approvals." : "Hold request waiting in Approvals."} Nothing was held or sent. <Link href="/approvals" className="inline-flex min-h-11 items-center underline">Open Approvals</Link>
                    </p>
                  ) : canManage ? (
                    <button type="button" className="sb-btn-secondary min-h-11 shrink-0" disabled={busyKey !== null} aria-label={`Ask for a hold: ${entry.label} at ${entry.venueName}`} onClick={() => void stage(entry)}>
                      {busyKey === key ? "Staging…" : "Ask for a hold"}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : (
          <div className="mt-3 text-sm">
            <p className="font-medium">No good dates found</p>
            <p className="text-slate-300">
              {counts.openNights === 0 ? "Every night in this window is taken or has someone away." : counts.venues === 0 ? "Add venues in Venues to see pairs here." : "Every venue is in progress, past your drive limit, outside your regions, or missing a drive time or region. Check Left out below."}
            </p>
          </div>
        )}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
        {slate.excluded.length ? (
          <details className="mt-3 text-sm">
            <summary className="flex min-h-11 cursor-pointer items-center">Left out ({slate.excluded.length})</summary>
            <ul className="mt-1 space-y-1 text-slate-300">
              {slate.excluded.map((row) => (
                <li key={`${row.kind}:${row.date ?? ""}:${row.venueId ?? ""}`} className="break-words">{[row.label, row.venueName].filter(Boolean).join(" · ")}: {row.reason}</li>
              ))}
            </ul>
          </details>
        ) : null}
        <p className="mt-2 text-xs text-slate-400">
          Showing {counts.shown} of {counts.ranked} good pairs. {canManage ? "Ask for a hold adds a request to Approvals; you still ask the venue yourself. " : ""}
          {counts.hiddenDoNotContact ? `${counts.hiddenDoNotContact} do-not-contact or opted-out venue${counts.hiddenDoNotContact === 1 ? " is" : "s are"} never listed. ` : ""}
          Times are read in {slate.timezone}.
        </p>
      </section>
    </SurfaceCard>
  );
}
