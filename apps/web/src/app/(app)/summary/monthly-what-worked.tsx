"use client";

import { useState } from "react";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { apiFetch } from "@/lib/api";
import type { AnonymizedProofDraft, MonthlyWhatWorked } from "@/lib/types";

function money(minor: number | null, currency: string) {
  if (minor == null) return "None recorded";
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${currency} ${(abs / 100).toFixed(2)}`;
}

export function MonthlyWhatWorkedPanel({
  monthly,
  canDraft
}: {
  monthly: MonthlyWhatWorked;
  canDraft: boolean;
}) {
  const [draft, setDraft] = useState<AnonymizedProofDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function draftProof() {
    setPending(true);
    setError(null);
    try {
      const result = await apiFetch<AnonymizedProofDraft>(
        `/monthly-summary/anonymized-proof?month=${encodeURIComponent(monthly.month)}`,
        { method: "POST" }
      );
      setDraft(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not draft the anonymized proof.");
    } finally {
      setPending(false);
    }
  }

  return (
    <SurfaceCard elevated>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">What worked this month</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Recorded {monthly.month} numbers for this band. Missing money stays missing.
          </p>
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
        <p className="text-sm text-[var(--text-secondary)]">
          An anonymized proof stays a draft until an owner approves it. BandDuder never publishes it.
        </p>
        {canDraft ? (
          <button
            type="button"
            className="sb-btn-secondary mt-3"
            onClick={() => void draftProof()}
            disabled={pending}
          >
            {pending ? "Drafting proof…" : "Draft anonymized proof"}
          </button>
        ) : (
          <p className="mt-3 text-sm text-[var(--text-muted)]">Owners and members can draft a proof for review.</p>
        )}
        {error ? <p role="alert" className="mt-3 text-sm text-[var(--danger)]">{error}</p> : null}
        {draft ? (
          <div className="mt-4 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-0)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="warning">Draft</Badge>
              <Badge variant="neutral">Pending owner approval</Badge>
            </div>
            <pre className="mt-3 whitespace-pre-wrap text-sm text-[var(--text-primary)]">{draft.snippet}</pre>
          </div>
        ) : null}
      </div>
    </SurfaceCard>
  );
}
