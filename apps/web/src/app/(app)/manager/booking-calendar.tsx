"use client";

import { useEffect, useRef, useState } from "react";
import { bandDay, bandDayLabel, type BookingCalendar, type BookingCalendarSource, type BookingRequest } from "@storyboard/shared";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";

const reason: Record<BookingCalendarSource["kind"], string> = {
  show: "Show", hold: "Hold", offer: "Offer", confirmed: "Booked", time_off: "Time off",
  busy: "Shared member busy", travel: "Check travel"
};

export function BookingCalendarCheck({ artistId, request, city, dates, calendar, setCalendar, onDenied, edited, duderPage = false }: {
  duderPage?: boolean;
  artistId: string; request: BookingRequest; city: string; dates: string[];
  calendar: BookingCalendar | null | undefined;
  setCalendar: (value: BookingCalendar | null | undefined) => void;
  onDenied: () => void;
  edited: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [revise, setRevise] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  // A local correction may narrow a check but never extend it. Expire it on the band's clock.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = window.setInterval(tick, 30000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  // Keep the draft intact overnight. A fresh check can only cover nights still ahead.
  const remaining = calendar ? dates.filter(date => date >= calendar.today) : dates;
  const current = calendar && calendar.city === city && bandDay(now, calendar.zone) === calendar.today
    && remaining.length > 0 && remaining.every(day => calendar.nights.some(night => night.date === day));
  const nights = current ? calendar.nights.filter(night => remaining.includes(night.date)) : [];
  const flagged = nights.filter(night => night.sources.length);
  const quiet = nights.filter(night => !night.sources.length);
  const count = flagged.length;

  async function refresh() {
    if (busy) return;
    setBusy(true);
    setRevise(false);
    setCalendar(undefined);
    const { month, year, days, slot } = request;
    try {
      const result = await scopedApiFetch(artistId)<{ calendar: BookingCalendar | null; revise?: boolean }>("/manager/ask/calendar", {
        method: "POST", json: { city, month, year, days, slot }, signal: AbortSignal.timeout(20000)
      });
      if (active.current) {
        setNow(new Date());
        setCalendar(result.calendar);
        setRevise(result.revise === true);
      }
    } catch (error) {
      if (error instanceof ApiHttpError && (error.status === 401 || error.status === 403)) onDenied();
      else if (active.current) setCalendar(null);
    } finally {
      if (active.current) setBusy(false);
    }
  }

  function nextStep() {
    if (revise) return "Edit the city or dates before using this draft.";
    if (current && remaining.length < dates.length) return "Past nights are excluded. Check your wording and confirm the remaining dates with the band.";
    if (duderPage && calendar === null) return "Try again or check with the band before offering a date.";
    if (edited) return "Calendar checks cover the plan only. Check your edits separately.";
    if (!current) return "Check the plan and confirm with the band before offering dates.";
    if (!duderPage) return "Confirm travel and availability with the band.";

    const source = count === 1 && flagged[0]?.sources.length === 1 ? flagged[0].sources[0]?.kind : null;
    const check = source === "hold" || source === "offer" || source === "show"
      ? `Review the ${source}` : "Check travel and availability";
    return `${check} with the band, then decide which dates to offer.`;
  }

  return <section aria-label="Band calendar" className={duderPage ? "border-b border-[var(--border)] pb-2" : "rounded-xl border border-[var(--border)] px-3 py-1"}>
    <div className="flex flex-wrap items-center gap-x-2">
      <p role="status" className={duderPage ? "min-w-0 flex-auto text-base font-semibold" : "min-w-0 flex-auto font-semibold"}>
        {busy ? "Checking dates…" : revise ? "Choose upcoming dates" : !current ? calendar === null ? "Couldn’t check dates" : "Dates unchecked"
          : count ? count + (count === 1 ? " night needs review" : " nights need review") : "No recorded conflicts"}
      </p>
      <button type="button" disabled={busy} className={duderPage && !current && !revise ? "sb-btn-secondary" : "sb-btn-ghost min-h-11"} onClick={() => void refresh()}>
        {current ? "Recheck" : "Check dates"}
      </button>
    </div>
    {duderPage && <p className="py-2 text-base">{nextStep()}</p>}
    {current && <>
      {flagged.map(night => <div key={night.date} className="flex flex-wrap items-center justify-between gap-x-2 border-t border-[var(--border)]">
        <span>{bandDayLabel(night.date)}</span>
        {night.sources.map(({kind, href}) => !href ? <span key={kind} className="py-3">{reason[kind]}</span> : <a key={kind + href} href={href} target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-11 min-w-11 items-center text-[var(--accent)] underline"
          aria-label={reason[kind] + " on " + bandDayLabel(night.date) + " (new tab)"}>{reason[kind]} ↗</a>)}
      </div>)}
      {quiet.length > 0 && <details>
        <summary className={`min-h-11 cursor-pointer content-center ${duderPage && count ? "text-[var(--text-secondary)]" : "text-[var(--accent)]"}`}>
          {quiet.length} {count > 0 && "other "}{quiet.length === 1 ? "night" : "nights"} to confirm
        </summary>
        <ul>{quiet.map(({date}) => <li key={date}>{bandDayLabel(date)}</li>)}</ul>
      </details>}
    </>}
    {!duderPage && <p className="pb-2 text-[var(--text-secondary)]">{nextStep()}</p>}
  </section>;
}
