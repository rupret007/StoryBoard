import type { HomeMetric, HomeScorecard } from "@storyboard/shared";
import Link from "next/link";

const handled = [
  ["venuesResearched", "Venues researched", "/booking?tab=venues"],
  ["pitchesSent", "Booking emails sent", "/booking?tab=campaigns"],
  ["showsBooked", "Shows booked", "/operations"],
  ["postsPublished", "Posts published", "/social?tab=analytics"]
] as const;

// A reply can still need an answer. A scheduled post hasn't gone out.
const activity = [
  ["postsScheduled", "Posts scheduled", "/social?tab=week"],
  ["bookingReplies", "Booking replies", "/booking?tab=replies"]
] as const;

function display(metric?: HomeMetric) {
  if (metric?.state === "available" && Number.isSafeInteger(metric.value) && metric.value >= 0) return metric.value;
  if (metric?.state === "not_tracked") return "Not tracked yet";
  if (metric?.state === "not_connected") return "Not connected";
  return "Unavailable";
}

export function Scorecard({ data }: { data: HomeScorecard | null }) {
  const live = data?.workspace === "live" ? data : null;
  const hasResults = handled.some(([key]) => {
    const value = display(live?.[key]);
    return typeof value === "number" && value > 0;
  });

  function metric([key, label, href]: typeof handled[number] | typeof activity[number]) {
    return (
      <Link key={key} href={href} className="flex min-h-11 min-w-0 flex-col rounded-lg py-2 text-sm hover:bg-[var(--surface-2)]">
        <span className="text-[var(--text-secondary)]">{label}</span>
        <strong className="text-base font-semibold tabular-nums">{display(live?.[key])}</strong>
      </Link>
    );
  }

  if (!data) {
    return (
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer content-center">Activity totals unavailable. Check each tool</summary>
        <div className="grid grid-cols-2 gap-x-3 lg:grid-cols-3">{[...handled, ...activity].map(metric)}</div>
      </details>
    );
  }

  return (
    <section aria-label="Measurable Results Scorecard" className="pt-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="home-results" className="text-lg font-semibold">{hasResults ? "Already handled" : "Band activity"}</h2>
        {live ? <span className="text-sm text-[var(--text-muted)]">All time</span> : null}
      </div>
      {data?.workspace === "sample" ? <p>Sample workspace. Verified results are hidden.</p> : (
        <>
          <div className="mt-2 grid grid-cols-2 gap-x-3 lg:grid-cols-4">{handled.map(metric)}</div>
          <div className="mt-2 border-t border-[var(--border)] pt-2">
            {hasResults ? <h3 className="text-sm font-semibold">Other activity</h3> : null}
            <div className="grid grid-cols-2 gap-x-3">{activity.map(metric)}</div>
          </div>
        </>
      )}
    </section>
  );
}
