"use client";

import { formatBookingOpenDate } from "@storyboard/shared";
import { useState } from "react";

const alternatives = new Intl.ListFormat("en-US", { type: "disjunction" });

export function BookingPush({ dates, artistName }: { dates: string[]; artistName: string }) {
  const [selected, setSelected] = useState<string[]>([]);
  const nights = dates.filter(date => selected.includes(date)).map(formatBookingOpenDate);

  return <>
    <fieldset>
      <legend className="font-semibold">Booking Push</legend>
      <p className="text-sm text-[var(--text-secondary)]">Select nights to preview a pitch. This won’t change the agent’s schedule.</p>
      <ul className="mt-2 grid grid-cols-2 gap-x-2 sm:grid-cols-3">
        {dates.map(date => <li key={date}>
          <label className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-6 shrink-0 accent-[var(--accent)]"
              checked={selected.includes(date)}
              onChange={event => {
                const checked = event.currentTarget.checked;
                setSelected(current => checked ? [...current, date] : current.filter(day => day !== date));
              }} />
            <time dateTime={date}>{formatBookingOpenDate(date)}</time>
          </label>
        </li>)}
      </ul>
    </fieldset>
    <div aria-live="polite">
      {nights.length > 0 && <section aria-labelledby="booking-push-draft" className="space-y-2 wrap-anywhere">
        <h3 id="booking-push-draft" className="font-semibold">Unsent draft</h3>
        <p>Hi, I’m booking shows for {artistName}. We’re available on {alternatives.format(nights)}.</p>
        <p>{nights.length === 1 ? "Would that night work for your venue?" : "Would one of those nights work for your venue?"}</p>
      </section>}
    </div>
  </>;
}
