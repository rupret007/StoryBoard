"use client";

import { SurfaceCard } from "@storyboard/ui";
import { useId, type FormEvent } from "react";
import type { BandMember, MemberUnavailability } from "@/lib/types";
import { dateRangeLabel } from "./conflict-warning";

export function TimeOff({ rows, members, ownMemberId, canManage, busy, save }: {
  rows: MemberUnavailability[] | null;
  members: BandMember[];
  ownMemberId: string | undefined;
  canManage: boolean;
  busy: boolean;
  save: (path: string, json: unknown, method?: string) => Promise<unknown>;
}) {
  const memberSelectId = useId();
  const byMember = new Map<string, { name: string; ranges: MemberUnavailability[] }>();
  for (const row of rows ?? []) {
    const group = byMember.get(row.bandMemberId) ?? { name: row.memberName, ranges: [] };
    group.ranges.push(row);
    byMember.set(row.bandMemberId, group);
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      await save("/members/unavailability", Object.fromEntries(data));
      form.reset();
    } catch {
      // Operations displays the request error.
    }
  }

  return <SurfaceCard id="time-off">
    <h2 className="font-semibold">{ownMemberId ? "My time off" : "Time off"}</h2>
    {rows === null ? <p role="alert" className="mt-2 text-sm">Time off could not be loaded. Refresh to try again.</p>
      : rows.length === 0 ? <p className="mt-2 text-sm text-[var(--text-muted)]">No one has blocked any dates. Add vacations or work trips so shows aren&apos;t booked on them.</p>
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
    {canManage && members.length > 0 && rows !== null ? <form onSubmit={add} className="mt-4 grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="min-w-0"><label className="sb-label" htmlFor={memberSelectId}>Member</label>
        <select id={memberSelectId} className="sb-select mt-1" name="bandMemberId" defaultValue={ownMemberId} required>
          {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
      </div>
      <label className="min-w-0"><span className="sb-label">From</span><input className="sb-input mt-1 min-w-0" name="startsOn" type="date" required /></label>
      <label className="min-w-0"><span className="sb-label">To</span><input className="sb-input mt-1 min-w-0" name="endsOn" type="date" required /></label>
      <label className="min-w-0"><span className="sb-label">Note (optional)</span><input className="sb-input mt-1" name="note" maxLength={200} /></label>
      <button type="submit" className="sb-btn-primary min-h-11 justify-self-start" disabled={busy}>Add time off</button>
    </form> : null}
  </SurfaceCard>;
}
