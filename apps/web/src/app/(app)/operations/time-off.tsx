"use client";

import { SurfaceCard } from "@storyboard/ui";
import { timeOffWeekdays } from "@storyboard/shared";
import { useId, useState, type FormEvent } from "react";
import type { BandMember, MemberUnavailability, MemberUnavailabilityRule } from "@/lib/types";
import { dateRangeLabel } from "./conflict-warning";

const rulesPath = "/time-off/rules";

export function TimeOff({ rows, rules, members, ownMemberId, canManage, busy, save }: {
  rows: MemberUnavailability[] | null;
  rules: MemberUnavailabilityRule[] | null;
  members: BandMember[];
  ownMemberId: string | undefined;
  canManage: boolean;
  busy: boolean;
  save: (path: string, json: unknown, method?: string) => Promise<unknown>;
}) {
  const memberSelectId = useId();
  const repeatsId = useId();
  const repeatDayId = useId();
  const [frequency, setFrequency] = useState("");
  const byMember = new Map<string, { name: string; ranges: MemberUnavailability[] }>();
  for (const row of rows ?? []) {
    const group = byMember.get(row.bandMemberId) ?? { name: row.memberName, ranges: [] };
    group.ranges.push(row);
    byMember.set(row.bandMemberId, group);
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const { bandMemberId, startsOn, endsOn, untilOn, note, weekday, dayOfMonth } = Object.fromEntries(new FormData(form));
    try {
      await (frequency
        ? save(rulesPath, { bandMemberId, startsOn, note, frequency, ...(untilOn ? { untilOn } : {}),
          ...(frequency === "weekly" ? { weekday: Number(weekday) } : { dayOfMonth: Number(dayOfMonth) }) })
        : save("/members/unavailability", { bandMemberId, startsOn, endsOn, note }));
      form.reset();
      setFrequency("");
    } catch {
      // Operations displays the request error.
    }
  }

  function removeRule(rule: MemberUnavailabilityRule) {
    if (window.confirm(`Remove recurring time off for ${rule.memberName} (${rule.summary})?`)) {
      void save(`${rulesPath}/${rule.id}`, undefined, "DELETE").catch(() => undefined);
    }
  }

  return <SurfaceCard id="time-off">
    <h2 className="font-semibold">{ownMemberId ? "My time off" : "Time off"}</h2>
    {rows === null ? <p role="alert" className="mt-2 text-sm">Time off could not be loaded. Refresh to try again.</p>
      : rows.length === 0 ? (!rules?.length && <p className="mt-2 text-sm text-[var(--text-muted)]">No one has blocked any dates. Add vacations or work trips so shows aren&apos;t booked on them.</p>)
      : <div className="mt-3 space-y-3">
        {[...byMember].map(([memberId, { name, ranges }]) => <div key={memberId}>
          <h3 className="break-words text-sm font-medium">{name}</h3>
          <ul className="mt-1 space-y-1">
            {ranges.map((row) => {
              const range = dateRangeLabel(row.startsOn, row.endsOn);
              return <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-3 rounded-lg border border-[var(--border)] px-3 py-1 text-sm">
                <p className="min-w-0 break-words">{range}{row.note ? ` · ${row.note}` : ""}</p>
                {canManage ? <button type="button" className="sb-btn-ghost min-h-11" aria-label={`Remove time off for ${row.memberName}, ${range}`} disabled={busy}
                  onClick={() => void save(`/members/unavailability/${row.id}`, undefined, "DELETE").catch(() => undefined)}>Remove</button> : null}
              </li>;
            })}
          </ul>
        </div>)}
      </div>}
    {rules === null ? <p role="alert" className="mt-2 text-sm">Recurring time off could not be loaded. Refresh to try again.</p> : rules.length > 0 ? <div className="mt-3">
      <h3 className="text-sm font-medium">Recurring time off</h3>
      <ul className="mt-1 space-y-1">
        {rules.map((rule) => <li key={rule.id} className="flex flex-wrap items-center justify-between gap-x-3 rounded-lg border border-[var(--border)] px-3 py-1 text-sm">
          <p className="min-w-0 [overflow-wrap:anywhere]">{rule.memberName} · {rule.summary} · From {rule.startsOn}
            {rule.untilOn ? ` until ${rule.untilOn}` : ""}{rule.note ? ` · ${rule.note}` : ""}</p>
          {canManage ? <button type="button" className="sb-btn-ghost min-h-11" aria-label={`Remove recurring time off for ${rule.memberName}, ${rule.summary}`}
            disabled={busy} onClick={() => removeRule(rule)}>Remove</button> : null}
        </li>)}
      </ul>
    </div> : null}
    {canManage && members.length > 0 && rows !== null ? <form onSubmit={add} className="mt-4 grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="min-w-0"><label className="sb-label" htmlFor={memberSelectId}>Member</label>
        <select id={memberSelectId} className="sb-select mt-1" name="bandMemberId" defaultValue={ownMemberId} required>
          {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
      </div>
      <div className="min-w-0">
        <label className="sb-label" htmlFor={repeatsId}>Repeats</label>
        <select id={repeatsId} className="sb-select mt-1" value={frequency} onChange={(event) => setFrequency(event.target.value)}>
          <option value="">Does not repeat</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
        </select>
      </div>
      {frequency === "weekly" ? <div className="min-w-0">
        <label className="sb-label" htmlFor={repeatDayId}>Weekday</label>
        <select key="weekly" id={repeatDayId} className="sb-select mt-1" name="weekday">{timeOffWeekdays.map((day, index) => <option key={day} value={index}>{day}</option>)}</select>
      </div> : frequency === "monthly" ? <div className="min-w-0">
        <label className="sb-label" htmlFor={repeatDayId}>Day of month</label>
        <select key="monthly" id={repeatDayId} className="sb-select mt-1" name="dayOfMonth">
          {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => <option key={day} value={day}>{day}</option>)}
        </select>
        <p className="mt-1 text-xs text-[var(--text-muted)]">Shorter months skip dates they don&apos;t have.</p>
      </div> : null}
      <label className="min-w-0"><span className="sb-label">From</span><input className="sb-input mt-1 min-w-0" name="startsOn" type="date" required /></label>
      {frequency ? <label className="min-w-0"><span className="sb-label">Until (optional)</span><input className="sb-input mt-1 min-w-0" name="untilOn" type="date" /></label>
        : <label className="min-w-0"><span className="sb-label">To</span><input className="sb-input mt-1 min-w-0" name="endsOn" type="date" required /></label>}
      <label className="min-w-0"><span className="sb-label">Note (optional)</span><input className="sb-input mt-1" name="note" maxLength={200} /></label>
      <button type="submit" className="sb-btn-primary min-h-11 justify-self-start" disabled={busy}>Add time off</button>
    </form> : null}
  </SurfaceCard>;
}
