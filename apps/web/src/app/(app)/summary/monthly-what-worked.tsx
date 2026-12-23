"use client";

import { useState, type ReactNode } from "react";
import { useVisibleBand } from "@/components/visible-band";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";
import type { AnonymizedProofDraft, MonthlyWhatWorked } from "@/lib/types";

function money(minor: number | null, currency: string) {
  if (minor == null) return "None recorded";
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${currency} ${(abs / 100).toFixed(2)}`;
}

export function SummaryForVisibleBand({ artistId, children }: { artistId: string; children: ReactNode }) {
  const visible = useVisibleBand();
  if (!visible || visible !== artistId) {
    return (
      <SurfaceCard elevated>
        <h1 className="text-xl font-semibold">Weekly summary</h1>
        <p role="alert" className="mt-2">The selected band changed. Reload to check the band before viewing its numbers.</p>
        <button type="button" className="sb-btn-primary mt-4 min-h-11" onClick={() => window.location.reload()}>
          Reload summary
        </button>
      </SurfaceCard>
    );
  }
  return <div className="space-y-8">{children}</div>;
}

export function MonthlyWhatWorkedPanel({
  artistId,
  artistName,
  monthly,
  canDraft
}: {
  artistId: string;
  artistName: string;
  monthly: MonthlyWhatWorked;
  canDraft: boolean;
}) {
  const [draft, setDraft] = useState<AnonymizedProofDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function draftProof() {
    if (!canDraft || pending || error) return;
    setDraft(null);
    setPending(true);
    setError(null);
    try {
      const result = await scopedApiFetch(artistId)<AnonymizedProofDraft>(
        `/monthly-summary/anonymized-proof?month=${encodeURIComponent(monthly.month)}`,
        { method: "POST" }
      );
      if (result.month !== monthly.month || result.status !== "draft" || !result.pendingOwnerApproval || result.published !== false) {
        throw new Error("Unexpected proof state");
      }
      setDraft(result);
    } catch (e) {
      setError(e instanceof ApiHttpError && (e.status === 401 || e.status === 403)
        ? "Your access to this band changed. Reload the page to check your permissions."
        : "Could not verify the draft. Reload this band’s summary before trying again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <SurfaceCard elevated>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">What worked this month</h2>
        </div>
        <Badge variant="accent">{monthly.month}</Badge>
      </div>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[
          ["Pitches sent", String(monthly.pitchesSent)],
          ["Replies received", String(monthly.repliesReceived)],
          ["Shows booked", String(monthly.showsBooked)],
          ["Settlement net", money(monthly.settlementNetMinor, monthly.currency)],
          ["Payouts recorded", money(monthly.payoutsMinor, monthly.currency)]
        ].map(([label, value]) => (
          <li
            key={label}
            className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-0)] px-3 py-2.5"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">{label}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-[var(--text-primary)]">{value}</p>
          </li>
        ))}
      </ul>
      <div className="mt-5 border-t border-[var(--border)] pt-4">
        <p id="monthly-proof-band" className="mb-1 wrap-anywhere text-sm font-semibold">
          {artistName} · <span className="inline-block">{monthly.month}</span>
        </p>
        <p className="text-sm text-[var(--text-secondary)]">
          Review a draft without names. BandDuder never publishes it.
        </p>
        {canDraft ? (
          <button
            type="button"
            aria-describedby="monthly-proof-band"
            className="sb-btn-secondary mt-3 max-w-full scroll-mt-20"
            onClick={() => void draftProof()}
            disabled={pending || Boolean(error)}
          >
            {pending ? "Drafting proof…" : "Draft anonymized proof"}
          </button>
        ) : (
          <p className="mt-3 text-sm text-[var(--text-muted)]">Owners and members can draft a proof for review.</p>
        )}
        {error ? <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p> : null}
        <div id="monthly-proof-status" role="status" aria-atomic="true">
          {draft ? (
            <div className="mt-4 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-0)] p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="warning">Draft</Badge>
                <Badge variant="neutral">Pending owner approval</Badge>
              </div>
              <pre className="mt-3 whitespace-pre-wrap wrap-anywhere text-sm text-[var(--text-primary)]">{draft.snippet}</pre>
            </div>
          ) : null}
        </div>
      </div>
    </SurfaceCard>
  );
}
