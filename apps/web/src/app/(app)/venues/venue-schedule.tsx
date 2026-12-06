// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
"use client";

import { describeTaskDueDate, operatorActionErrorMessage, programmingMonthNames } from "@storyboard/shared";
import { Badge } from "@storyboard/ui";
import { useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { Venue } from "@/lib/types";

export function VenueSeasonChip({ window }: { window: Venue["window"] }) {
  if (window?.state === "open_now") return <Badge variant="success">Books now</Badge>;
  return window?.nextOpenMonth ? <Badge variant="neutral">Books from {programmingMonthNames[window.nextOpenMonth - 1]}</Badge> : null;
}

export type SavedVenueSchedule = Required<Pick<Venue, "id" | "window" | "contactDue" | "nextContactAt" | "updatedAt">>;

export function VenueSchedule({ venue, artistId, suggestion, onSaved }: {
  venue: Venue; artistId: string | null; suggestion?: string | null; onSaved: (saved: SavedVenueSchedule) => void;
}) {
  const [months, setMonths] = useState(venue.programmingMonths ?? []);
  const [date, setDate] = useState(venue.nextContactAt?.slice(0, 10) ?? "");
  const [feedback, setFeedback] = useState("");
  const [saveError, setSaveError] = useState("");
  const [busy, setBusy] = useState(false);
  const suggestedDay = describeTaskDueDate(suggestion);
  const savedDay = describeTaskDueDate(venue.nextContactAt);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!artistId || busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setFeedback("");
    setSaveError("");
    try {
      const saved = await scopedApiFetch(artistId)<SavedVenueSchedule>(`/venues/${venue.id}`, {
        method: "PATCH", json: {
          programmingMonths: months, seasonNotes: form.get("seasonNotes") || null,
          nextContactAt: date ? `${date}T00:00:00.000Z` : null,
          nextContactNote: form.get("nextContactNote") || null
        }
      });
      setFeedback("Venue schedule saved.");
      const { id, window, contactDue, nextContactAt, updatedAt } = saved;
      onSaved({ id, window, contactDue, nextContactAt, updatedAt });
    } catch (error) {
      setSaveError(operatorActionErrorMessage(error, "Could not check whether the schedule was saved. Reopen the venue to check the saved dates before trying again."));
    } finally {
      setBusy(false);
    }
  }

  return artistId ? (
    <form id="venue-schedule" className="space-y-3 border-t border-[var(--border)] pt-3" onSubmit={(event) => void save(event)}>
      <fieldset disabled={busy}>
        <legend className="sb-label">Programming months</legend>
        <div className="mt-2 grid grid-cols-3 gap-1">
          {programmingMonthNames.map((name, index) => {
            const month = index + 1;
            const selected = months.includes(month);
            return <button key={name} type="button" aria-label={name} aria-pressed={selected}
              className={`min-h-11 px-2 ${selected ? "sb-btn-primary" : "sb-btn-secondary"}`}
              onClick={() => setMonths((current) => selected ? current.filter((value) => value !== month) : [...current, month])}>
              {name.slice(0, 3)}
            </button>;
          })}
        </div>
      </fieldset>
      <label className="sb-label" htmlFor="venue-season-notes">Season notes</label>
      <textarea id="venue-season-notes" name="seasonNotes" maxLength={500} className="sb-input min-h-11" defaultValue={venue.seasonNotes ?? ""} />
      <label className="sb-label" htmlFor="venue-next-contact">Next contact</label>
      <input id="venue-next-contact" type="date" className="sb-input min-h-11" value={date} onChange={(event) => setDate(event.target.value)} />
      {suggestedDay && suggestion ? <button type="button" className="sb-btn-secondary min-h-11"
        onClick={() => setDate(suggestion.slice(0, 10))}>Use suggested date · {suggestedDay.label}</button> : null}
      <label className="sb-label" htmlFor="venue-next-contact-note">Next contact note</label>
      <textarea id="venue-next-contact-note" name="nextContactNote" maxLength={500} className="sb-input min-h-11" defaultValue={venue.nextContactNote ?? ""} />
      <button className="sb-btn-primary min-h-11" disabled={busy}>Save venue schedule</button>
      {feedback ? <p role="status" className="text-sm">{feedback}</p> : null}
      {saveError ? <p role="alert" className="text-sm text-rose-200">{saveError}</p> : null}
    </form>
  ) : (
    <div id="venue-schedule" className="space-y-2 text-sm">
      {months.length ? <p>Programming months · {months.map((month) => programmingMonthNames[month - 1]).join(", ")}</p> : null}
      {venue.seasonNotes ? <p>{venue.seasonNotes}</p> : null}
      {savedDay ? <p>Next contact · {savedDay.label}</p> : null}
      {venue.nextContactNote ? <p>{venue.nextContactNote}</p> : null}
    </div>
  );
}
