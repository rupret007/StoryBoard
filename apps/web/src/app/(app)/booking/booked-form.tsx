// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
"use client";

import { HOLD_CONFLICT_PREFIX, parseCurrencyToMinor } from "@storyboard/shared";
import { useId, useState, type FormEvent } from "react";
import { ApiHttpError, apiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";
import type { BookingOpportunity } from "@/lib/types";
import { BookingDatePreview } from "./booking-conflict-warning";

export function BookedForm({ opportunity, artistId, onSaved, defaultOpen = false }: {
  opportunity: BookingOpportunity; artistId: string; onSaved: (opportunity: BookingOpportunity) => void; defaultOpen?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [date, setDate] = useState(opportunity.targetDate?.slice(0, 10) ?? "");
  const [reviewedConflict, setReviewedConflict] = useState(false);
  const currency = opportunity.proposedCurrency ?? "USD";
  const held = opportunity.stage === "hold";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const fee = parseCurrencyToMinor(String(form.get("fee")));
    if (!fee.ok) return setError(fee.message);
    setError("");
    setBusy(true);
    try {
      const result = await apiFetch<{ opportunity: BookingOpportunity }>(`/booking/opportunities/${opportunity.id}/booked`, {
        method: "POST", artistId, signal: AbortSignal.timeout(15_000),
        json: { date: form.get("date"), feeMinor: fee.amountMinor ?? undefined, currency: fee.amountMinor == null ? undefined : currency, notes: form.get("notes") || undefined,
          ...(reviewedConflict && { acknowledgeConflicts: true }) }
      });
      captureBandEvent("show_created", { status: "confirmed" });
      onSaved(result.opportunity);
    } catch (failure) {
      setReviewedConflict(failure instanceof ApiHttpError && failure.status === 409 && failure.message.startsWith(HOLD_CONFLICT_PREFIX));
      setError(failure instanceof Error ? failure.message : "Could not confirm the show.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) return <button type="button" className="sb-btn-primary min-h-11" onClick={() => setOpen(true)}>
    {held ? "Review and confirm show" : "Booked it"}
  </button>;
  return (
    <form className="space-y-2" onSubmit={(event) => void submit(event)} aria-label={held ? "Review held show" : "Booked it"}>
      {held ? <p className="text-xs text-[var(--text-secondary)]">StoryBoard saves the show here. Nothing is sent to the venue.</p> : null}
      <label className="sb-label" htmlFor={`${id}-date`}>Show date</label>
      <input className="sb-input min-h-11" id={`${id}-date`} name="date" type="date" required value={date}
        onChange={(change) => { setDate(change.target.value); setReviewedConflict(false); setError(""); }} />
      <BookingDatePreview artistId={artistId} date={date} opportunityId={opportunity.id} />
      <label className="sb-label" htmlFor={`${id}-fee`}>Fee ({currency})</label>
      <input className="sb-input min-h-11" id={`${id}-fee`} name="fee" inputMode="decimal"
        defaultValue={opportunity.proposedFeeMinor == null ? "" : (opportunity.proposedFeeMinor / 100).toFixed(2)} />
      <label className="sb-label" htmlFor={`${id}-notes`}>Show notes</label>
      <textarea className="sb-input min-h-11" id={`${id}-notes`} name="notes" maxLength={5000} />
      {error ? <p role="alert" className="text-sm text-red-200">{error}</p> : null}
      <button className="sb-btn-primary min-h-11" disabled={busy}>{reviewedConflict ? "Confirm anyway" : "Confirm show"}</button>
      <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => { setOpen(false); setError(""); setReviewedConflict(false); }}>Cancel</button>
    </form>
  );
}
