"use client";

import { useState, type FormEvent } from "react";
import { instantToDateTimeLocal } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { apiFetch } from "@/lib/api";
import { formatRehearsalSuggestion, suggestionWeekdays, type RehearsalSuggestion, type RehearsalSuggestions } from "@/lib/rehearsals";

const fields = [
  { name: "from", label: "From", type: "date" },
  { name: "to", label: "To", type: "date" },
  { name: "startTime", label: "Start time", type: "time" },
  { name: "durationMinutes", label: "Length (minutes)", type: "number", min: 30, max: 480 }
] as const;
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function FindRehearsalTime({ artistId, timezone, onPick, saving }: {
  artistId: string; timezone: string; onPick: ((slot: RehearsalSuggestion) => void) | null; saving: boolean;
}) {
  const [result, setResult] = useState<RehearsalSuggestions>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [defaults] = useState(() => {
    const now = new Date();
    const local = instantToDateTimeLocal(now, timezone);
    const from = (local.ok ? local.value : now.toISOString()).slice(0, 10);
    const to = new Date(Date.parse(from) + 14 * 86_400_000).toISOString().slice(0, 10);
    return { from, to, startTime: "19:00", durationMinutes: 120 };
  });

  async function findTimes(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const selected = suggestionWeekdays(data);
    setResult(undefined);
    if (!selected) {
      setError("Select at least one weekday.");
      return;
    }
    const query = new URLSearchParams({ timezone, weekdays: selected });
    for (const { name } of fields) query.set(name, String(data.get(name)));
    setError("");
    setLoading(true);
    try {
      setResult(await apiFetch<RehearsalSuggestions>(`/rehearsals/suggestions?${query}`, { artistId }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Open times could not be loaded.");
    } finally {
      setLoading(false);
    }
  }

  return <SurfaceCard>
    <details>
      <summary className="min-h-11 cursor-pointer content-center font-semibold">Find a time</summary>
      <p className="text-sm [overflow-wrap:anywhere]">Timezone: {timezone}</p>
      <form className="mt-3 space-y-3" onSubmit={findTimes} onChange={() => { setResult(undefined); setError(""); }}>
        <fieldset disabled={loading} className="grid min-w-0 gap-3 sm:grid-cols-2">
          {fields.map(({ name, label, ...input }) => <div key={name} className="min-w-0">
            <label className="sb-label" htmlFor={`suggestion-${name}`}>{label}</label>
            <input id={`suggestion-${name}`} name={name} className="sb-input mt-1 min-w-0 max-w-full"
              defaultValue={defaults[name]} {...input} required />
          </div>)}
          <fieldset className="grid min-w-0 grid-cols-3 gap-x-2 sm:col-span-2 sm:grid-cols-7">
            <legend className="sb-label">Weekdays</legend>
            {weekdays.map((label, index) => <label key={label} htmlFor={`suggestion-day-${index}`} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 text-sm">
              <input id={`suggestion-day-${index}`} type="checkbox" name="weekdays" value={(index + 1) % 7} defaultChecked />
              {label}
            </label>)}
          </fieldset>
          <button className="sb-btn-primary min-h-11 justify-self-start" type="submit">Find open times</button>
        </fieldset>
      </form>
      {loading ? <p role="status" className="mt-3 text-sm">Finding open times…</p> : null}
      {error ? <p role="alert" className="mt-3 text-sm text-red-300 [overflow-wrap:anywhere]">{error}</p> : null}
      {result && !result.suggestions.length ? <p role="status" className="mt-3 text-sm">
        No open times in this range — {result.skipped.away} days had someone away, {result.skipped.busy} were already booked.
      </p> : null}
      {result?.suggestions.length ? <ul aria-label="Open rehearsal times" className="mt-3 space-y-2">
        {result.suggestions.map((slot) => <li key={slot.startsAt}>
          {onPick ? <button type="button" disabled={saving} className="sb-btn-secondary min-h-11 max-w-full whitespace-normal text-left" onClick={() => onPick(slot)}>
            {formatRehearsalSuggestion(slot)}
          </button> : <span className="inline-flex min-h-11 items-center">{formatRehearsalSuggestion(slot)}</span>}
        </li>)}
      </ul> : null}
    </details>
  </SurfaceCard>;
}
