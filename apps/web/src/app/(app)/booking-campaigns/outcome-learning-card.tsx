"use client";

import { useEffect, useState } from "react";
import { SurfaceCard } from "@storyboard/ui";
import type { OutcomeDimension, OutcomeGroup, OutcomeLearning } from "@storyboard/shared";
import { scopedApiFetch } from "@/lib/api";

export type OutcomeLearningView = OutcomeLearning & { timezone: string; truncated: boolean };

const DIMENSIONS: [OutcomeDimension, string][] = [
  ["template", "By template"], ["venue_type", "By venue type"], ["send_day", "By send day"], ["send_time", "By send time"]
];

function groupRow(group: OutcomeGroup) {
  // Green only when something is clearly above and nothing is clearly below; amber the reverse; mixed stays neutral.
  const marks = [group.reply.vsOverall, group.booking.vsOverall];
  const above = marks.includes("above");
  const below = marks.includes("below");
  const tone = above && !below ? "text-emerald-200" : below && !above ? "text-amber-200" : "text-slate-300";
  return <li key={`${group.dimension}:${group.key}`} data-testid="outcome-group" className={`text-sm ${tone}`}>{group.reason}</li>;
}

/** What past pitches say. Read-only; it only nudges the "Pitch these 10" order where a difference is clear. */
export function OutcomeLearningCard({ artistId }: { artistId: string | null }) {
  const [data, setData] = useState<OutcomeLearningView | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    scopedApiFetch(artistId)("/outcome-learning")
      .then((result) => { if (live) setData(result as OutcomeLearningView); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [artistId]);

  if (failed) {
    return <SurfaceCard><h2 className="text-lg font-semibold">What past pitches say</h2><p role="alert" className="text-sm text-rose-200">Pitch results could not be loaded. Reload to try again.</p></SurfaceCard>;
  }
  if (!data) return <SurfaceCard><h2 className="text-lg font-semibold">What past pitches say</h2><p className="text-sm text-slate-400">Loading pitch results…</p></SurfaceCard>;
  return (
    <SurfaceCard>
      <h2 className="text-lg font-semibold">What past pitches say</h2>
      <p className="text-sm text-slate-300">{data.summary}</p>
      <p className="text-xs text-slate-400">
        A group needs 10 pitches before a rate is shown, and 20 before it is called better or worse than your overall rate. Only a clear difference by venue type moves the pitch list.
      </p>
      {data.pitches ? DIMENSIONS.map(([dimension, title]) => {
        const groups = data.groups.filter((group) => group.dimension === dimension);
        return groups.length ? (
          <div key={dimension} className="mt-3">
            <h3 className="text-sm font-semibold">{title}</h3>
            <ul className="mt-1 space-y-1">{groups.map(groupRow)}</ul>
          </div>
        ) : null;
      }) : null}
      {data.truncated ? <p className="mt-2 text-xs text-amber-200">Only the newest 5,000 pitches were read.</p> : null}
      <p className="mt-2 text-xs text-slate-400">Send times are read in {data.timezone}. Nothing here sends or schedules anything.</p>
    </SurfaceCard>
  );
}
