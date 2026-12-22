"use client";

import { SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

export type QuietVenue = {
  opportunityId: string;
  title: string;
  venueName: string;
  stage: "conversation" | "offer";
  daysQuiet: number;
  step: number;
  lastVenueAt: string | null;
  lastOurAt: string | null;
};
export type QuietVenuesView = { quiet: QuietVenue[]; waiting: number; voice: "member" | "not_set"; generatedAt: string };

type Prepared = { approval: { id: string; status: string }; preview: { subject: string; body: string }; step: number };

function reasonOf(cause: unknown, fallback: string) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;
}

const STAGE_LABELS: Record<QuietVenue["stage"], string> = { conversation: "talking", offer: "offer out" };

/** No newer reply on record after a reported answer. Prepare a short follow-up; it waits in Approvals. */
export function QuietVenuesCard({ artistId, canManage, view, loadError }: { artistId: string | null; canManage: boolean; view: QuietVenuesView | null; loadError: boolean }) {
  const router = useRouter();
  const api = scopedApiFetch(artistId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<Record<string, Prepared>>({});
  const [error, setError] = useState<string | null>(null);

  if (loadError) {
    return <SurfaceCard><h2 className="text-lg font-semibold">Gone quiet</h2><p role="alert" className="text-sm text-[var(--danger)]">Quiet venues could not be loaded. Reload to try again.</p></SurfaceCard>;
  }
  if (!view || (!view.quiet.length && !view.waiting)) return null;

  async function prepare(row: QuietVenue) {
    setBusyId(row.opportunityId);
    setError(null);
    try {
      const result = await api<Prepared>(`/quiet-venues/${encodeURIComponent(row.opportunityId)}/prepare`, { method: "POST", json: {} });
      setPrepared((current) => ({ ...current, [row.opportunityId]: result }));
      router.refresh();
    } catch (cause) {
      setError(reasonOf(cause, "The follow-up could not be prepared. Nothing was sent."));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <SurfaceCard>
      <h2 className="text-lg font-semibold">Gone quiet</h2>
      <p className="text-sm text-[var(--text-secondary)]">No newer reply is recorded since your band reported writing back. Check the conversation first. Approval only creates a draft.</p>
      {view.waiting ? <p className="text-sm text-[var(--text-secondary)]">{view.waiting === 1 ? "One follow-up is" : `${view.waiting} follow-ups are`} awaiting a draft check. Review Approvals and the conversation.</p> : null}
      {canManage && view.voice === "not_set" ? <p className="text-sm text-[var(--warning)]">Set who signs replies above first. Follow-ups go out in a band member&apos;s voice.</p> : null}
      {error ? <p role="alert" className="text-sm text-[var(--danger)]">{error}</p> : null}
      <ul className="mt-3 space-y-3">
        {view.quiet.map((row) => {
          const done = prepared[row.opportunityId];
          return (
            <li key={row.opportunityId} data-testid="quiet-venue" className="rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-3">
              <p className="font-medium">{row.venueName}</p>
              <p className="text-sm text-[var(--text-secondary)]">{STAGE_LABELS[row.stage]}, quiet {row.daysQuiet} {row.daysQuiet === 1 ? "day" : "days"}{row.step > 1 ? ", no reply recorded after the last follow-up" : ""}</p>
              {done ? (
                <div className="mt-2 text-sm">
                  <p>Follow-up is waiting in Approvals. Nothing was sent.</p>
                  <pre className="mt-1 whitespace-pre-wrap text-[var(--text-secondary)]">{done.preview.body}</pre>
                </div>
              ) : canManage ? (
                <button type="button" className="sb-btn-secondary mt-2 min-h-11" disabled={busyId !== null || view.voice === "not_set"} onClick={() => void prepare(row)}>
                  Prepare a follow-up
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </SurfaceCard>
  );
}
