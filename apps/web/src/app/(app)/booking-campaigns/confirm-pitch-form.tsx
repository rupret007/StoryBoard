"use client";

import { HOLD_CONFLICT_PREFIX, operatorActionErrorMessage } from "@storyboard/shared";
import { useState, type FormEvent } from "react";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";
import type { BookingCampaignRecipient } from "@/lib/types";

export function ConfirmPitchForm({ artistId, campaignId, recipient, onCancel, onSaved }: {
  artistId: string | null;
  campaignId: string;
  recipient: BookingCampaignRecipient;
  onCancel: () => void;
  onSaved: (eventId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reviewedConflict, setReviewedConflict] = useState(false);
  const venue = recipient.opportunity?.venue ?? recipient.prospect;

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const saved = await scopedApiFetch(artistId)<{ eventId: string }>(
        `/booking-campaigns/${campaignId}/recipients/${recipient.id}/confirm-show`, {
          method: "POST", signal: AbortSignal.timeout(15_000),
          json: {
            localStart: `${data.get("date")}T${data.get("time")}`, timezone: data.get("timezone"),
            ...(reviewedConflict && { acknowledgeConflicts: true })
          }
        });
      onSaved(saved.eventId);
    } catch (cause) {
      setReviewedConflict(cause instanceof ApiHttpError && cause.status === 409 && cause.message.startsWith(HOLD_CONFLICT_PREFIX));
      setError(cause instanceof ApiHttpError && (cause.status === 400 || cause.status === 409)
        ? cause.message : operatorActionErrorMessage(cause, "Couldn’t confirm the show. Refresh the campaign to check before trying again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="w-full min-w-0 space-y-3" aria-label={`Confirm show at ${venue.name}`}
      onSubmit={confirm} onChange={() => { setReviewedConflict(false); setError(""); }}>
      <p className="text-sm text-[var(--text-secondary)]">
        Confirm the show in {venue.city} and prepare promotion drafts. Nothing will be sent or posted.
      </p>
      <label className="block">
        <span className="sb-label mb-1">Show date</span>
        <input className="sb-input min-h-11 min-w-0" name="date" type="date" required
          defaultValue={recipient.opportunity?.targetDate?.slice(0, 10) ?? ""} />
      </label>
      <label className="block">
        <span className="sb-label mb-1">Start time at the venue</span>
        <input className="sb-input min-h-11 min-w-0" name="time" type="time" required />
      </label>
      <label className="block">
        <span className="sb-label mb-1">Venue time zone</span>
        <select className="sb-select min-h-11 min-w-0 max-w-full" name="timezone" required defaultValue="">
          <option value="">Choose a time zone</option>
          {["UTC", ...Intl.supportedValuesOf("timeZone")].map(zone =>
            <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="sb-btn-primary min-h-11" disabled={busy}>
          {busy ? "Confirming…" : reviewedConflict ? "Confirm anyway" : "Confirm show"}
        </button>
        <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
