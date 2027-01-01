"use client";

import { scopedApiFetch } from "@/lib/api";
import { formatBookingOpenDate } from "@storyboard/shared";
import { useRef, useState } from "react";

const alternatives = new Intl.ListFormat("en-US", { type: "disjunction" });
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;

export function BookingPush({ artistId, dates: rendered, artistName, horizonDays }: {
  artistId: string; dates: string[]; artistName: string; horizonDays: number;
}) {
  const [dates, setDates] = useState(rendered);
  const [selected, setSelected] = useState<string[]>([]);
  const [dropped, setDropped] = useState<string[]>([]);
  const [status, setStatus] = useState<"checking" | "unverified" | null>(null);
  // Nights the operator has asked for, including taps still waiting on a recheck.
  const wanted = useRef<string[]>([]);
  const shown = useRef(rendered);
  const inFlight = useRef<Promise<{ dates: string[]; verified: boolean }> | null>(null);
  const nights = dates.filter(date => selected.includes(date)).map(formatBookingOpenDate);

  /** Confirmed shows and holds move while this tab stays open, so a new draft
   * must be built from the calendar as it is now, not as the page first loaded. */
  function currentDates() {
    const fetchForBand = scopedApiFetch(artistId);
    inFlight.current ??= (async () => {
      try {
        const result = await fetchForBand<{ dates?: unknown }>("/booking-profile/open-dates", { cache: "no-store" });
        if (!Array.isArray(result?.dates)) return { dates: shown.current, verified: false };
        return { dates: result.dates.filter((date): date is string => typeof date === "string" && dateOnly.test(date)), verified: true };
      } catch {
        return { dates: shown.current, verified: false };
      } finally {
        inFlight.current = null;
      }
    })();
    return inFlight.current;
  }

  async function choose(date: string, checked: boolean) {
    const next = checked ? [...wanted.current, date] : wanted.current.filter(day => day !== date);
    wanted.current = next;
    if (!checked) {
      setSelected(next);
      setDropped([]);
      return;
    }
    // One handler applies the result for all taps waiting on this read.
    if (inFlight.current) return;
    setStatus("checking");
    const { dates: fresh, verified } = await currentDates();
    const kept = wanted.current.filter(day => fresh.includes(day));
    shown.current = fresh;
    setDates(fresh);
    setSelected(kept);
    setDropped(wanted.current.filter(day => !fresh.includes(day)));
    wanted.current = kept;
    setStatus(verified ? null : "unverified");
  }

  if (!dates.length) return <p role="status">No open dates on your preferred nights in the next {horizonDays} days.</p>;

  return <>
    <fieldset>
      <legend className="font-semibold">Booking Push</legend>
      <p className="text-sm text-[var(--text-secondary)]">Select nights to preview a pitch. This won’t change the agent’s schedule.</p>
      <ul className="mt-2 grid grid-cols-2 gap-x-2 sm:grid-cols-3">
        {dates.map(date => <li key={date}>
          <label className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-6 shrink-0 accent-[var(--accent)]"
              checked={selected.includes(date)}
              onChange={event => choose(date, event.currentTarget.checked)} />
            <time dateTime={date}>{formatBookingOpenDate(date)}</time>
          </label>
        </li>)}
      </ul>
    </fieldset>
    <div aria-live="polite">
      {status === "checking" && <p className="text-sm text-[var(--text-secondary)]">Checking your calendar for open nights…</p>}
      {status === "unverified" && <p className="text-sm text-[var(--text-secondary)]">Open dates could not be rechecked. Showing the nights loaded with this page.</p>}
      {dropped.length > 0 && <p className="text-sm text-[var(--text-secondary)]">
        {dropped.map(formatBookingOpenDate).join(" and ")} {dropped.length === 1 ? "is" : "are"} no longer open.</p>}
      {nights.length > 0 && <section aria-labelledby="booking-push-draft" className="space-y-2 wrap-anywhere">
        <h3 id="booking-push-draft" className="font-semibold">Unsent draft</h3>
        <p>Hi, I’m booking shows for {artistName}. We’re available on {alternatives.format(nights)}.</p>
        <p>{nights.length === 1 ? "Would that night work for your venue?" : "Would one of those nights work for your venue?"}</p>
      </section>}
    </div>
  </>;
}
