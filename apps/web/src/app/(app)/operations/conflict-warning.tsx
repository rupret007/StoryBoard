import type { RehearsalConflict } from "@/lib/rehearsals";

export function dateRangeLabel(startsOn: string, endsOn: string) {
  return startsOn === endsOn ? startsOn : `${startsOn} – ${endsOn}`;
}

export function recurringConflictLabel(memberName: string, summary: string) {
  return `${memberName} — away (${summary.charAt(0).toLowerCase()}${summary.slice(1)})`;
}

export const conflictWarningStyle = "rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-100";

export function ConflictWarning({ conflicts, compact = false }: { conflicts: RehearsalConflict[] | undefined; compact?: boolean }) {
  if (!conflicts?.length) return null;
  const amber = conflictWarningStyle;
  return <div role="status" className={`mt-3 text-sm ${compact ? "" : `${amber} p-3`}`}>
    <ul className={compact ? "flex flex-wrap gap-2" : "space-y-1"}>
      {conflicts.map((conflict) => {
        const className = `min-w-0 [overflow-wrap:anywhere] ${compact ? `${amber} px-2 py-1` : ""}`;
        if (conflict.source === "event_overlap") {
          return <li className={className} key={conflict.eventId}>Conflict: overlaps {conflict.title} ({conflict.type})</li>;
        }
        const { bandMemberId, memberName, startsOn, endsOn, source } = conflict;
        return <li className={className} key={JSON.stringify([bandMemberId, startsOn, endsOn, source])}>
          {source === "time_off" ? recurringConflictLabel(memberName, conflict.summary)
            : `Conflict: ${memberName} is unavailable (${startsOn && endsOn ? dateRangeLabel(startsOn, endsOn) : "event response"})`}
        </li>;
      })}
    </ul>
  </div>;
}
