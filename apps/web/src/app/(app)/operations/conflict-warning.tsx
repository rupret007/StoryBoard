import type { SchedulingConflict } from "@/lib/types";

export function dateRangeLabel(startsOn: string, endsOn: string) {
  return startsOn === endsOn ? startsOn : `${startsOn} – ${endsOn}`;
}

export function ConflictWarning({ conflicts }: { conflicts: SchedulingConflict[] | undefined }) {
  if (!conflicts?.length) return null;
  return <div role="status" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
    <ul className="space-y-1">
      {conflicts.map(({ bandMemberId, memberName, startsOn, endsOn, source }) => (
        <li className="break-words" key={JSON.stringify([bandMemberId, startsOn, endsOn, source])}>
          Conflict: {memberName} is unavailable ({startsOn && endsOn ? dateRangeLabel(startsOn, endsOn) : "event response"})
        </li>
      ))}
    </ul>
  </div>;
}
