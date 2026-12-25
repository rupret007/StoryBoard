"use client";

import { operatorActionErrorMessage } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

type Preview = {
  window: { start: string; end: string };
  dates: string[];
  followUpDays: number;
  venues: { prospectId: string; name: string; city: string | null; inOpenPitch: boolean }[];
  markets: { city: string; venues: number }[];
};

const dayText = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/**
 * Pitch open nights this weekend or in the next few weeks to one market. It
 * makes a draft-only campaign; an owner still prepares and approves each email.
 */
export function ShortNoticeCard({ artistId, canManage }: { artistId: string | null; canManage: boolean }) {
  const router = useRouter();
  const api = scopedApiFetch(artistId);
  const [weeks, setWeeks] = useState(1);
  const [city, setCity] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!canManage) return null;

  async function look(nextCity: string, nextWeeks: number) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await api<Preview>(`/short-notice?weeks=${nextWeeks}${nextCity ? `&city=${encodeURIComponent(nextCity)}` : ""}`);
      setPreview(result);
      setPicked(Object.fromEntries(result.venues.map((venue) => [venue.prospectId, !venue.inOpenPitch])));
    } catch (cause) {
      setError(operatorActionErrorMessage(cause, "Could not find open nights. Choose Find open nights to try again."));
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    const prospectIds = Object.entries(picked).filter(([, on]) => on).map(([id]) => id);
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ campaign: { name: string } }>("/short-notice", { method: "POST", json: { city, weeks, prospectIds } });
      setMessage(`"${result.campaign.name}" is a draft campaign with ${prospectIds.length} venue${prospectIds.length === 1 ? "" : "s"}. Prepare it for approval below. Nothing was sent.`);
      setPreview(null);
      router.refresh();
    } catch (cause) {
      setError(operatorActionErrorMessage(cause,
        "Could not check whether the draft was saved. Refresh the page and check Pitch campaigns before making another draft.", [
          ["No open nights in that window. Check the calendar or pick more weeks.", "Check the calendar or pick more weeks to find an open night."],
          [/^Pick .+ venues with a booking email that are not marked do not contact\.$/, "Choose Find open nights again and pick venues from the updated list."]
        ]));
    } finally {
      setBusy(false);
    }
  }

  const chosen = Object.values(picked).filter(Boolean).length;
  return (
    <SurfaceCard>
      <section aria-labelledby="short-notice-heading" id="short-notice" data-testid="short-notice">
        <h2 id="short-notice-heading" className="text-lg font-semibold">Last-minute shows</h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">Find open nights in one city and make a campaign draft. You review each email before anything is sent.</p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm">How far out
            <select className="sb-input mt-1" value={weeks} onChange={(event) => { const next = Number(event.target.value); setWeeks(next); setPreview(null); }}>
              <option value={1}>This weekend</option>
              <option value={2}>Next 2 weeks</option>
              <option value={3}>Next 3 weeks</option>
              <option value={4}>Next 4 weeks</option>
            </select>
          </label>
          {preview?.markets.length ? (
            <label className="min-w-0 text-sm">City
              <select className="sb-input mt-1" value={city} onChange={(event) => { setCity(event.target.value); void look(event.target.value, weeks); }}>
                <option value="">Pick a city</option>
                {preview.markets.map((market) => <option key={market.city} value={market.city}>{market.city} ({market.venues})</option>)}
              </select>
            </label>
          ) : null}
          <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => void look(city, weeks)}>Find open nights</button>
        </div>
        {preview ? (
          <div className="mt-3 space-y-2 text-sm">
            <p>{preview.dates.length ? `Open nights: ${preview.dates.map(dayText).join(", ")}. Follow-ups after ${preview.followUpDays} day${preview.followUpDays === 1 ? "" : "s"}.` : "No open nights in that window. Check the calendar or look further out."}</p>
            {preview.markets.length === 0 ? <p>No venues are ready to pitch yet. Mark a venue lead as qualified and link its booking email first.</p> : null}
            {city && preview.markets.length > 0 && preview.venues.length === 0 ? <p>No venues in {city} have a booking email. Pick another city or add a booking contact in Venues.</p> : null}
            {preview.venues.length ? (
              <ul className="space-y-1" aria-label="Venues to pitch">
                {preview.venues.map((venue) => (
                  <li key={venue.prospectId}>
                    <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={Boolean(picked[venue.prospectId])} onChange={(event) => setPicked((current) => ({ ...current, [venue.prospectId]: event.target.checked }))} /> {venue.name}{venue.inOpenPitch ? " (already has a pitch waiting or sent)" : ""}</label>
                  </li>
                ))}
              </ul>
            ) : null}
            {preview.venues.length && preview.dates.length ? (
              <button type="button" className="sb-btn-primary min-h-11" disabled={busy || chosen === 0 || chosen > 25} onClick={() => void create()}>Make a draft campaign</button>
            ) : null}
          </div>
        ) : null}
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message}</p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}
