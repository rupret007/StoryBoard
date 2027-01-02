"use client";

import { scopedApiFetch } from "@/lib/api";
import { formatBookingOpenDate } from "@storyboard/shared";
import { useCallback, useEffect, useRef, useState } from "react";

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
  const inFlight = useRef<AbortController | null>(null);
  const nights = dates.filter(date => selected.includes(date)).map(formatBookingOpenDate);

  const recheck = useCallback(async () => {
    inFlight.current?.abort();
    const request = new AbortController();
    inFlight.current = request;
    setStatus("checking");
    setDropped([]);

    // Batch synchronous changes, but never reuse a read started before a later tap.
    await Promise.resolve();
    if (request.signal.aborted) return;
    try {
      const { dates: fresh } = await scopedApiFetch(artistId)<{ dates: unknown }>("/booking-profile/open-dates", {
        cache: "no-store", signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)])
      });
      if (request.signal.aborted) return;
      if (!Array.isArray(fresh) || !fresh.every(date => typeof date === "string" && dateOnly.test(date))) {
        setStatus("unverified");
        return;
      }
      setDates(fresh);
      setDropped(wanted.current.filter(day => !fresh.includes(day)));
      wanted.current = wanted.current.filter(day => fresh.includes(day));
      setSelected(wanted.current);
      setStatus(null);
    } catch {
      if (!request.signal.aborted) setStatus("unverified");
    } finally {
      if (inFlight.current === request) inFlight.current = null;
    }
  }, [artistId]);

  useEffect(() => {
    function onReturn() {
      if (document.visibilityState === "visible") return recheck();
    }
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      inFlight.current?.abort();
    };
  }, [recheck]);

  function choose(date: string, checked: boolean) {
    wanted.current = checked ? [...wanted.current, date] : wanted.current.filter(day => day !== date);
    setSelected(wanted.current);
    if (checked) return recheck();
    setDropped([]);
    if (!wanted.current.length) {
      inFlight.current?.abort();
      setStatus(null);
    }
  }

  return <>
    {dates.length > 0 && <fieldset>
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
    </fieldset>}
    <div aria-live="polite" className="space-y-2">
      {!dates.length && !status && <p>No open dates on your preferred nights in the next {horizonDays} days.</p>}
      {status === "checking" && <p className="text-sm text-[var(--text-secondary)]">Checking your calendar for open nights…</p>}
      {status === "unverified" && <>
        <p className="text-sm text-[var(--text-secondary)]">Open dates could not be rechecked.</p>
        <button type="button" className="sb-btn-secondary" onClick={recheck}>Check dates again</button>
      </>}
      {dropped.length > 0 && <p className="text-sm text-[var(--text-secondary)]">
        {dropped.map(formatBookingOpenDate).join(" and ")} {dropped.length === 1 ? "is" : "are"} no longer open.</p>}
      {!status && nights.length > 0 && <section aria-labelledby="booking-push-draft" className="space-y-2 wrap-anywhere">
        <h3 id="booking-push-draft" className="font-semibold">Unsent draft</h3>
        <p>Hi, I’m booking shows for {artistName}. We’re available on {alternatives.format(nights)}.</p>
        <p>{nights.length === 1 ? "Would that night work for your venue?" : "Would one of those nights work for your venue?"}</p>
      </section>}
    </div>
  </>;
}
