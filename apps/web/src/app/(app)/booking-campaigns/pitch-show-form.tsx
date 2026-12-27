"use client";

import { useState, type FormEvent } from "react";
import { HOLD_CONFLICT_PREFIX, dateTimeLocalToIso, instantToDateTimeLocal, parseCurrencyToMinor, pitchShowSchema } from "@storyboard/shared";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";
import type { BookingCampaignRecipient } from "@/lib/types";

const commonZones = ["America/Chicago", "America/New_York", "America/Denver", "America/Los_Angeles", "America/Phoenix", "UTC"];

export function PitchShowForm({ artistId, campaignId, recipient, onCancel, onSaved }: {
  artistId: string; campaignId: string; recipient: BookingCampaignRecipient;
  onCancel: () => void; onSaved: () => void;
}) {
  const { prospect, opportunity } = recipient;
  const venue = opportunity?.venue ?? prospect.venue;
  const savedCity = venue?.city.trim();
  const event = opportunity?.event;
  const start = event?.startsAt && event.timezone ? instantToDateTimeLocal(event.startsAt, event.timezone) : null;
  const [date, time] = start?.ok ? start.value.split("T") : [opportunity?.targetDate?.slice(0, 10), ""];
  const recordedFee = event?.guaranteeMinor != null;
  const feeMinor = event?.guaranteeMinor ?? opportunity?.proposedFeeMinor;
  const currency = recordedFee ? event.currency : opportunity?.proposedCurrency ?? "USD";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving) return;
    const form = new FormData(e.currentTarget);
    const fee = parseCurrencyToMinor(String(form.get("fee")));
    if (!fee.ok) return setError(fee.message);
    const parsed = pitchShowSchema.safeParse({
      title: form.get("title"), date: form.get("date"), time: form.get("time"), timezone: form.get("timezone"),
      venueName: venue?.name ?? form.get("venueName"), city: savedCity || form.get("city"),
      notes: form.get("notes") || undefined, ...(fee.amountMinor != null && { feeMinor: fee.amountMinor, currency }),
      ...(warning && { acknowledgeConflicts: true })
    });
    if (!parsed.success) return setError("Enter the show title, venue, city, date, start time and venue timezone.");
    const show = parsed.data;
    const when = dateTimeLocalToIso(`${show.date}T${show.time}`, show.timezone);
    if (!when.ok) return setError(when.message);
    setSaving(true);
    try {
      await scopedApiFetch(artistId)(`/booking-campaigns/${campaignId}/recipients/${recipient.id}`, {
        method: "PATCH", json: { status: "booked", show }, signal: AbortSignal.timeout(15_000)
      });
      onSaved();
    } catch (cause) {
      setSaving(false);
      setWarning(cause instanceof ApiHttpError && cause.status === 409 && cause.message.startsWith(HOLD_CONFLICT_PREFIX));
      setError(cause instanceof ApiHttpError && [400, 409].includes(cause.status)
        ? cause.message : "Could not verify the booking. Refresh the campaign before trying again.");
    }
  }

  const zones = new Set([...commonZones, ...(event?.timezone ? [event.timezone] : []), ...Intl.supportedValuesOf("timeZone")]);
  return (
    <form aria-label={`Confirm show for ${prospect.name}`} className="w-full min-w-0 space-y-3"
      onSubmit={submit} onChange={() => { setWarning(false); setError(""); }}>
      <p className="text-sm text-[var(--text-secondary)]">Use the time at the venue. Promotion stays in drafts. Nothing is sent or posted.</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="sb-label min-w-0">Show title
          <input className="sb-input mt-1 min-h-11" name="title" required maxLength={300}
            defaultValue={event?.title ?? opportunity?.title ?? prospect.name} />
        </label>
        {venue ? <p className="self-center text-sm">{venue.name}{savedCity && ` · ${savedCity}`}</p> :
          <label className="sb-label min-w-0">Venue name
            <input className="sb-input mt-1 min-h-11" name="venueName" required maxLength={300}
              defaultValue={prospect.kind === "venue" ? prospect.name : ""} />
          </label>
        }
        {!savedCity && <label className="sb-label min-w-0">City
          <input className="sb-input mt-1 min-h-11" name="city" required maxLength={200} defaultValue={venue ? "" : prospect.city} />
        </label>}
        <label className="sb-label min-w-0">Show date
          <input className="sb-input mt-1 min-h-11" type="date" name="date" required defaultValue={date ?? ""} />
        </label>
        <label className="sb-label min-w-0">Start time
          <input className="sb-input mt-1 min-h-11" type="time" name="time" required defaultValue={time} />
        </label>
        <label className="sb-label min-w-0">Venue timezone
          <select className="sb-select mt-1 min-h-11" name="timezone" required defaultValue={event?.timezone ?? ""}>
            <option value="">Choose a timezone</option>
            {[...zones].map(zone => <option key={zone} value={zone}>{zone}</option>)}
          </select>
        </label>
        <label className="sb-label min-w-0">
          {recordedFee ? `Recorded fee (${currency})` : `Fee (${currency}, optional)`}
          <input className="sb-input mt-1 min-h-11" name="fee" inputMode="decimal"
            readOnly={recordedFee} defaultValue={feeMinor == null ? "" : (feeMinor / 100).toFixed(2)} />
        </label>
        <label className="sb-label min-w-0 sm:col-span-2">Show notes (optional)
          <textarea className="sb-input mt-1 min-h-11" name="notes" maxLength={5000} />
        </label>
      </div>
      {error && <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="sb-btn-primary min-h-11 max-w-full whitespace-normal" disabled={saving}>
          {saving ? "Confirming…" : warning ? "Confirm anyway" : "Confirm show and prepare drafts"}
        </button>
        <button type="button" className="sb-btn-secondary min-h-11" disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
