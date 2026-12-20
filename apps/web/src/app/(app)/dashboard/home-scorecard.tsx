import { SurfaceCard } from "@storyboard/ui";
import type { HomeMetric, HomeScorecard } from "@storyboard/shared";
import Link from "next/link";

const metrics = [
  ["venuesResearched", "Venues researched", "/booking?tab=venues"],
  ["pitchesSent", "Booking emails sent", "/booking?tab=campaigns"],
  ["bookingReplies", "Booking replies", "/booking?tab=replies"],
  ["showsBooked", "Shows booked", "/operations"],
  ["postsScheduled", "Posts scheduled", "/social?tab=week"],
  ["postsPublished", "Posts published", "/social?tab=analytics"]
] as const;

function display(metric?: HomeMetric) {
  if (metric?.state === "available" && Number.isSafeInteger(metric.value) && metric.value >= 0) return metric.value;
  if (metric?.state === "not_tracked") return "Not tracked yet";
  if (metric?.state === "not_connected") return "Not connected";
  return "Unavailable";
}

export function Scorecard({ data }: { data: HomeScorecard | null }) {
  return (
    <section aria-labelledby="home-results">
      <h2 id="home-results" className="text-lg font-semibold">Measurable Results Scorecard</h2>
      {data?.workspace === "sample" ? <p>Sample workspace. Verified results are hidden.</p> : (
        <>
          <p className="mb-2 text-sm text-[var(--text-secondary)]">Verified activity · All time</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {metrics.map(([key, label, href]) => (
              <SurfaceCard key={key} padding="none">
                <Link href={href} className="flex h-full min-h-11 flex-col justify-between rounded-xl px-3 py-2 text-sm hover:bg-[var(--surface-2)]">
                  <span className="text-[var(--text-secondary)]">{label}</span>
                  <strong className="text-base tabular-nums">{display(data?.workspace === "live" ? data[key] : undefined)}</strong>
                </Link>
              </SurfaceCard>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
