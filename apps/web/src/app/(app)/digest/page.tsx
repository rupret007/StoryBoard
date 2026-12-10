import type { CombinedWeeklyReport, WeeklyManagerReport } from "@storyboard/shared";
import { PageHeader, SurfaceCard } from "@storyboard/ui";
import Link from "next/link";
import { serverApiFetch } from "@/lib/api-server";
import type { ManagerTodayHidden, ManagerTodayItem } from "../dashboard/today-card";
import { WeeklyReport } from "./weekly-report";

export type DailyDigest = {
  date: string;
  zone: string;
  generatedAt: string;
  delivery: "in_app_only";
  needsYou: { items: ManagerTodayItem[]; hiddenCount: number };
  hiddenByYou: ManagerTodayHidden[];
  showsThisWeek: { id: string; title: string; venueName: string | null; on: string }[];
  tasksDue: { id: string; title: string; dueOn: string; overdue: boolean }[];
  tasksDueMore: number;
  finishedToday: string[];
  comingBack: { title: string; until: string }[];
  weekly?: WeeklyManagerReport;
  combined?: CombinedWeeklyReport | null;
};

function Section({ title, empty, children, count }: { title: string; empty: string; children: React.ReactNode; count: number }) {
  return (
    <SurfaceCard elevated>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h2>
        {count ? children : <p className="text-sm text-[var(--text-secondary)]">{empty}</p>}
      </section>
    </SurfaceCard>
  );
}

/** The daily digest, in the app only. Read-only; nothing here is emailed or sent. */
export default async function DigestPage() {
  let digest: DailyDigest | null = null;
  try {
    digest = await serverApiFetch<DailyDigest>("/manager/today/digest", { cache: "no-store" });
  } catch {
    digest = null;
  }
  return (
    <div className="space-y-6">
      <PageHeader title="Daily digest" description="What needs you, what is coming up and what you set aside. It stays in the app; nothing is emailed." />
      {!digest ? (
        <p role="alert" className="text-sm text-amber-100">The digest could not be loaded. Refresh to try again; a missing digest is not a quiet day.</p>
      ) : (
        <>
          <p className="text-sm text-[var(--text-secondary)]">For {digest.date} ({digest.zone}).</p>
          <Section title="Needs you" count={digest.needsYou.items.length} empty="Nothing needs you right now.">
            <ol className="space-y-1 text-sm">
              {digest.needsYou.items.map((item) => (
                <li key={item.key}><Link href={item.href} className="underline">{item.title}</Link> — {item.detail}</li>
              ))}
            </ol>
            {digest.needsYou.hiddenCount ? <p className="text-sm text-[var(--text-secondary)]">{digest.needsYou.hiddenCount} more after these on the dashboard.</p> : null}
          </Section>
          <Section title="Shows this week" count={digest.showsThisWeek.length} empty="No shows in the next 7 days.">
            <ul className="space-y-1 text-sm">
              {digest.showsThisWeek.map((show) => <li key={show.id}>{show.on}: {show.title}{show.venueName ? ` at ${show.venueName}` : ""}</li>)}
            </ul>
          </Section>
          <Section title="Tasks due by tomorrow" count={digest.tasksDue.length} empty="No tasks due by tomorrow.">
            <ul className="space-y-1 text-sm">
              {digest.tasksDue.map((task) => <li key={task.id}>{task.overdue ? "Late" : "Due"} {task.dueOn}: {task.title}</li>)}
            </ul>
            {digest.tasksDueMore ? <p className="text-sm text-[var(--text-secondary)]">{digest.tasksDueMore} more on <Link href="/tasks" className="underline">Tasks</Link>.</p> : null}
          </Section>
          <Section title="Set aside" count={digest.hiddenByYou.length + digest.comingBack.length + digest.finishedToday.length} empty="Nothing hidden from Today.">
            <ul className="space-y-1 text-sm">
              {digest.finishedToday.map((title) => <li key={`done-${title}`}>Done today: {title}</li>)}
              {digest.comingBack.map((row) => <li key={`back-${row.title}`}>Back on Today within a day: {row.title}</li>)}
              {digest.hiddenByYou.map((row) => <li key={`hidden-${row.key}`}>{row.state === "never" ? "Never suggested" : row.state === "done" ? "Marked done" : "Snoozed"}: {row.title}</li>)}
            </ul>
            <p className="text-sm text-[var(--text-secondary)]">Undo any of these from Today on the <Link href="/dashboard" className="underline">dashboard</Link>.</p>
          </Section>
          {digest.weekly ? <WeeklyReport report={digest.weekly} combined={digest.combined ?? null} artistId={digest.weekly.artistId} /> : null}
        </>
      )}
    </div>
  );
}
