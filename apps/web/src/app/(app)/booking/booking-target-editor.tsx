"use client";

import { useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import type { BookingOpportunity } from "@/lib/types";
import { BookingDatePreview } from "./booking-conflict-warning";

export function BookingTargetEditor({ opportunity, artistId, onSaved }: {
  opportunity: BookingOpportunity;
  artistId: string;
  onSaved: (saved: BookingOpportunity) => void;
}) {
  const previous = opportunity.targetDate?.slice(0, 10) ?? "";
  const [date, setDate] = useState(previous);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || date === previous) return;
    setBusy(true);
    setError("");
    try {
      const saved = await apiFetch<BookingOpportunity>(`/booking-opportunities/${opportunity.id}`, {
        method: "PATCH", artistId, signal: AbortSignal.timeout(15_000),
        json: { targetDate: date ? `${date}T12:00:00.000Z` : null }
      });
      setEditing(false);
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the target date.");
    } finally {
      setBusy(false);
    }
  }

  if (!editing) return <button type="button" className="sb-btn-ghost min-h-11 text-xs"
    onClick={() => { setDate(previous); setError(""); setEditing(true); }}>Edit target date</button>;

  return <form onSubmit={(event) => void save(event)} className="min-w-0 space-y-2">
    <label className="block min-w-0">
      <span className="sb-label">Target date for {opportunity.title}</span>
      <input type="date" className="sb-input mt-1 min-w-0" value={date} onChange={(event) => setDate(event.target.value)} disabled={busy} />
    </label>
    {date !== previous ? <BookingDatePreview artistId={artistId} date={date} opportunityId={opportunity.id} /> : null}
    {error ? <p role="alert" className="text-xs text-amber-200">{error}</p> : null}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className="sb-btn-primary min-h-11 text-xs" disabled={busy || date === previous}>Save target date</button>
      <button type="button" className="sb-btn-ghost min-h-11 text-xs" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
    </div>
  </form>;
}
