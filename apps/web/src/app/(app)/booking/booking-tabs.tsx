import Link from "next/link";
import Campaigns from "../booking-campaigns/tab";
import Replies from "../booking-inbox/tab";
import WeeklyLoop from "../booking-loop/tab";
import FindVenues from "../prospects/tab";

export type BookingParams = {
  planBand?: string | string[];
  tab?: string | string[];
  opportunity?: string | string[];
  from?: string | string[];
};

const tabs = [
  ["pipeline", "Pipeline"],
  ["replies", "Replies"],
  ["venues", "Find venues"],
  ["campaigns", "Campaigns"],
  ["weekly-loop", "Weekly loop"]
] as const;

export function BookingTabs({ params }: { params: BookingParams }) {
  const tab = params.tab ?? "pipeline";
  return (
    <div className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
      <nav aria-label="Booking" className="flex flex-wrap gap-1 border-b border-[var(--border)] pb-2">
        {tabs.map(([key, label]) => (
          <Link key={key} href={`/booking?tab=${key}`} aria-current={tab === key ? "page" : undefined}
            className="sb-btn-ghost min-h-11 grow aria-[current=page]:bg-[var(--accent-muted)] aria-[current=page]:text-[var(--accent)] sm:grow-0">
            {label}
          </Link>
        ))}
      </nav>
      {tab === "replies" && <Replies />}
      {tab === "venues" && <FindVenues />}
      {tab === "campaigns" && <Campaigns searchParams={Promise.resolve(params)} />}
      {tab === "weekly-loop" && <WeeklyLoop />}
    </div>
  );
}
