import { Badge, MetricStat, PageHeader, SurfaceCard } from "@storyboard/ui";
import { serverApiFetch } from "@/lib/api-server";
import { ClosedDisclosure } from "@/components/closed-disclosure";
import { GetStartedCard } from "@/components/first-run-checklist";
import { getSetupStatus } from "@/lib/setup-status";
import type {
  BookingCampaign,
  DashboardBandWeek,
  DashboardInsights,
  DashboardStats,
  Task,
  WeeklySummary
} from "@/lib/types";
import { describeTaskDueDate } from "@storyboard/shared";
import { bookingStageLabel } from "@/lib/booking-stage-labels";
import {
  ArrowRight,
  CircleAlert,
  ClipboardList,
  ListTodo,
  Sparkles
} from "lucide-react";
import Link from "next/link";
import type { TodayNextShow } from "@/lib/band-manager-view";
import { BandmateQuickStart } from "./bandmate-quick-start";
import { ComingUpCard } from "./coming-up-card";
import { NextShowEmpty, NextShowReadiness } from "./next-show-readiness";
import {
  buildNextShowReadiness,
  inProgressReadinessShows,
  pickNextShowForReadiness,
  settledData,
  showReadinessTiming,
  type NextShowReadinessModel
} from "./next-show-readiness-model";
import { TodayCard, type ManagerToday } from "./today-card";
import { NetworkingLeadsCard, type NetworkingLeadList } from "./networking-leads-card";
import { WhatsWorkingCard, type WhatsWorkingView } from "./whats-working-card";
import { WhoWePitched } from "./who-we-pitched";

type TodayMemberships = {
  currentArtistId: string | null;
  memberships: { artistId: string; artistName: string }[];
  operator?: { id?: string | null } | null;
};

export default async function DashboardPage() {
  let stats: DashboardStats | null = null;
  let tasks: Task[] = [];
  let summary: WeeklySummary | null = null;
  let bandWeek: DashboardBandWeek | null = null;
  let insights: DashboardInsights | null = null;
  let today: ManagerToday | null = null;
  let todayLoadError = false;
  let nextShows: Array<TodayNextShow & { endsAt?: string | null; curfewAt?: string | null }> = [];
  let readiness: NextShowReadinessModel | null = null;
  let whatsWorking: WhatsWorkingView | null = null;
  let whatsWorkingLoadError = false;
  let networkLeads: NetworkingLeadList | null = null;
  let networkLoadError = false;
  let pitches: BookingCampaign[] | null = null;
  let pitchesLoadError = false;
  let activeBandId: string | null = null;
  let setupStatus: Awaited<ReturnType<typeof getSetupStatus>> | null = null;
  let statsLoadError = false;
  let tasksLoadError = false;
  let summaryLoadError = false;
  let insightsLoadError = false;
  let dashboardLoadError = false;
  let bandNames: string[] = [];
  try {
    const [statsResult, tasksResult, summaryResult, insightsResult, setupResult, bandWeekResult, todayResult, membershipsResult, networkResult] =
      await Promise.allSettled([
        serverApiFetch<DashboardStats>("/dashboard/stats", { cache: "no-store" }),
        serverApiFetch<Task[]>("/tasks", { cache: "no-store" }),
        serverApiFetch<WeeklySummary>("/weekly-summary", { cache: "no-store" }),
        serverApiFetch<DashboardInsights>("/dashboard/insights", {
          cache: "no-store"
        }),
        getSetupStatus(),
        serverApiFetch<DashboardBandWeek>("/dashboard/band-week", { cache: "no-store" }),
        serverApiFetch<ManagerToday>("/manager/today", { cache: "no-store" }),
        serverApiFetch<TodayMemberships>("/auth/me", { cache: "no-store" }),
        serverApiFetch<NetworkingLeadList>("/networking/connections?view=leads&limit=3", { cache: "no-store" })
      ]);
    if (statsResult.status === "fulfilled") stats = statsResult.value;
    else statsLoadError = true;
    if (tasksResult.status === "fulfilled") tasks = tasksResult.value;
    else tasksLoadError = true;
    if (summaryResult.status === "fulfilled") summary = summaryResult.value;
    else summaryLoadError = true;
    if (insightsResult.status === "fulfilled") insights = insightsResult.value;
    else insightsLoadError = true;
    if (setupResult.status === "fulfilled") setupStatus = setupResult.value;
    if (bandWeekResult.status === "fulfilled") bandWeek = bandWeekResult.value;
    if (todayResult.status === "fulfilled") today = todayResult.value;
    else todayLoadError = true;
    if (networkResult.status === "fulfilled") networkLeads = networkResult.value;
    else networkLoadError = true;

    if (membershipsResult.status === "fulfilled" && Array.isArray(membershipsResult.value.memberships)) {
      const { memberships, currentArtistId, operator } = membershipsResult.value;
      bandNames = memberships.flatMap((membership) => {
        const name = typeof membership.artistName === "string" ? membership.artistName.trim() : "";
        return name ? [name] : [];
      });
      const activeArtistId = memberships.find(({ artistId }) => artistId === currentArtistId)?.artistId
        ?? memberships[0]?.artistId ?? null;
      const bandResults = await Promise.allSettled(memberships.map(async ({ artistId }) =>
        today?.artistId === artistId
          ? today
          : serverApiFetch<ManagerToday>("/manager/today", { cache: "no-store", artistId })
      ));
      const scopedToday = memberships.map((membership, index) => {
        const result = bandResults[index];
        const list = result?.status === "fulfilled" ? result.value : null;
        return { ...membership, list: list?.artistId === membership.artistId ? list : null };
      });
      const first = scopedToday.find((band) => band.list)?.list;
      if (first) {
        today = { ...first, scope: {
          activeArtistId,
          bands: scopedToday,
          contextUnavailable: false,
          operatorId: typeof operator?.id === "string" ? operator.id : null
        } };
        todayLoadError = false;
      } else {
        today = null;
        todayLoadError = true;
      }
      const weekResults = await Promise.allSettled(memberships.map(({ artistId }) =>
        serverApiFetch<DashboardBandWeek>("/dashboard/band-week", { cache: "no-store", artistId })
      ));
      nextShows = memberships.flatMap((membership, index) => {
        const result = weekResults[index];
        const show = result?.status === "fulfilled" ? result.value.nextShow : null;
        if (!show?.id || !show.startsAt) return [];
        return [{
          artistId: membership.artistId,
          artistName: membership.artistName,
          id: show.id,
          title: show.title,
          startsAt: show.startsAt,
          timezone: show.timezone,
          locationName: show.locationName,
          status: show.status,
          ...showReadinessTiming(show)
        }];
      });
    } else if (today) {
      today = { ...today, scope: {
        activeArtistId: today.artistId,
        bands: [{ artistId: today.artistId, list: today, artistName: "" }],
        contextUnavailable: true
      } };
    }
    if (nextShows.length === 0 && bandWeek?.nextShow?.id && bandWeek.nextShow.startsAt && today?.artistId) {
      const show = bandWeek.nextShow;
      nextShows = [{
        artistId: today.artistId,
        artistName: "",
        id: show.id,
        title: show.title,
        startsAt: show.startsAt,
        timezone: show.timezone,
        locationName: show.locationName,
        status: show.status,
        ...showReadinessTiming(show)
      }];
    }
    // What's working is read for the active band by id. The Today list above can
    // come from another band, so the answer must echo the band it was asked for.
    const whatsWorkingBand = today?.scope?.activeArtistId ?? today?.artistId ?? null;
    activeBandId = whatsWorkingBand;
    const whatsWorkingRequest = whatsWorkingBand
      ? serverApiFetch<WhatsWorkingView>("/manager/today/whats-working", { cache: "no-store", artistId: whatsWorkingBand })
        .then((snapshot) => (snapshot?.artistId === whatsWorkingBand ? snapshot : null), () => null)
      : Promise.resolve(null);
    try {
      const activeArtistId = today?.scope?.activeArtistId ?? today?.artistId ?? null;
      const listed = activeArtistId
        ? await Promise.allSettled([
          serverApiFetch<unknown>("/events", { cache: "no-store", artistId: activeArtistId })
        ])
        : [];
      const show = pickNextShowForReadiness([
        ...nextShows,
        ...inProgressReadinessShows(listed[0] ? settledData(listed[0]) : null, activeArtistId ?? "")
      ], activeArtistId);
      if (show) {
        const options = { cache: "no-store" as const, artistId: show.artistId };
        const [eventResult, songsResult, dealsResult] = await Promise.allSettled([
          serverApiFetch<unknown>(`/events/${encodeURIComponent(show.id)}`, options),
          serverApiFetch<unknown>("/songs", options),
          serverApiFetch<unknown>("/deals", options)
        ]);
        readiness = buildNextShowReadiness({
          show,
          event: settledData(eventResult),
          songs: settledData(songsResult),
          deals: settledData(dealsResult)
        });
      }
    } catch {
      readiness = null;
    }
    if (whatsWorkingBand) {
      const campaignRequest = serverApiFetch<BookingCampaign[]>("/booking-campaigns", {
        cache: "no-store",
        artistId: whatsWorkingBand
      }).then((rows) => (Array.isArray(rows) ? rows : null), () => null);
      const [working, campaignRows] = await Promise.all([whatsWorkingRequest, campaignRequest]);
      whatsWorking = working;
      whatsWorkingLoadError = whatsWorking === null;
      pitches = campaignRows;
      pitchesLoadError = campaignRows === null;
    }
  } catch {
    dashboardLoadError = true;
    networkLoadError = true;
    pitchesLoadError = true;
  }

  const commandCenterUnavailable =
    dashboardLoadError ||
    (statsLoadError && tasksLoadError && summaryLoadError && insightsLoadError);
  const setupCard = setupStatus?.role === "owner" ? <GetStartedCard status={setupStatus} /> : null;

  const now = new Date();
  const overdueList = tasksLoadError
    ? []
    : tasks.filter((t) => {
        if (t.status === "done" || !t.dueAt) return false;
        const due = describeTaskDueDate(t.dueAt, now);
        return due?.timing === "past";
      });

  if (commandCenterUnavailable) {
    return (
      <div className="space-y-6" data-testid="dashboard-api-unavailable">
        <PageHeader
          title="Home"
          description="What needs you, the next show, and who you pitched."
        />
        {setupCard}
        <TodayCard today={today} loadError={todayLoadError} nextShows={nextShows} />
        {readiness ? <NextShowReadiness model={readiness} /> : <NextShowEmpty />}
        <ComingUpCard week={bandWeek} />
        <WhoWePitched campaigns={pitches} loadError={pitchesLoadError} bandKnown={Boolean(activeBandId)} />
        <SurfaceCard elevated className="border-amber-500/20 bg-amber-950/20">
          <div className="flex gap-3">
            <CircleAlert className="h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <p role="alert" className="text-sm text-amber-100">
                The dashboard could not be loaded. Refresh the page. If it still won&apos;t load, open Booking or Tasks from the menu.
              </p>
            </div>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  const approvalAttention = stats?.approvalAttention;
  const statCards = stats && approvalAttention
    ? [
        { label: "Venues", value: stats.venues, href: "/venues" },
        { label: "Contacts", value: stats.contacts, href: "/contacts" },
        { label: "Potential bookings", value: stats.bookingOpportunities, href: "/booking" },
        { label: "Open bookings", value: stats.activeOpportunities, href: "/booking" },
        { label: "Tasks", value: stats.tasks, href: "/tasks" },
        { label: "Overdue", value: stats.overdueTasks, href: "/tasks" },
        { label: "Approval decisions", value: approvalAttention.pendingDecision, href: "/approvals#pending-decisions" },
        { label: "Ready to carry out", value: approvalAttention.readyToExecute, href: "/approvals#ready-to-execute" },
        { label: "Work in progress", value: approvalAttention.executionInProgress, href: "/approvals#execution-in-progress" },
        { label: "Results to check", value: approvalAttention.needsReconciliation, href: "/approvals#needs-reconciliation" }
      ]
    : [];
  return (
    <div className="space-y-10" data-testid="dashboard-loaded">
      <PageHeader
        title="Home"
        description="What needs you, the next show, and who you pitched."
      />

      {setupCard}
      <TodayCard today={today} loadError={todayLoadError} nextShows={nextShows} />
      {readiness ? <NextShowReadiness model={readiness} /> : <NextShowEmpty />}
      <ComingUpCard week={bandWeek} />
      <WhoWePitched campaigns={pitches} loadError={pitchesLoadError} bandKnown={Boolean(activeBandId)} />

      {approvalAttention && approvalAttention.needsReconciliation > 0 ? (
        <SurfaceCard elevated className="border-red-500/30 bg-red-500/5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex gap-3">
              <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-300" aria-hidden />
              <div>
                <h2 className="font-semibold text-red-100">Approval results to check</h2>
                <p className="mt-1 max-w-2xl text-sm leading-relaxed text-red-200/80">
                  {approvalAttention.needsReconciliation} {approvalAttention.needsReconciliation === 1 ? "result needs" : "results need"} a check. Open Approvals to check what happened before preparing a new request. StoryBoard will not retry this work automatically.
                </p>
              </div>
            </div>
            <Link href="/approvals#needs-reconciliation" className="sb-btn-secondary min-h-11 shrink-0 border-red-500/30">
              Check in Approvals
              <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          </div>
        </SurfaceCard>
      ) : null}

      <ClosedDisclosure title="More numbers & tools" testId="home-more-tools" className="rounded-2xl border border-[var(--border)] bg-[var(--surface-1)] px-4 py-1" panelClassName="space-y-8 pb-4">
      <NetworkingLeadsCard list={networkLeads} loadError={networkLoadError} />
      {whatsWorking || whatsWorkingLoadError ? <WhatsWorkingCard snapshot={whatsWorking} loadError={whatsWorkingLoadError} /> : null}
      <BandmateQuickStart bands={bandNames} />
      <p className="text-sm text-[var(--text-secondary)]">
        <Link href="/digest" className="inline-flex min-h-11 items-center underline">Open today&apos;s digest</Link> for the weekly report, shows this week, tasks due and what you hid. The digest stays in the app; nothing is emailed.
      </p>
      <p className="text-sm">
        <Link href="/summary" className="inline-flex min-h-11 items-center gap-2 text-[var(--accent)]">
          <ClipboardList className="h-4 w-4" />
          Weekly summary
        </Link>
      </p>

      {statsLoadError ? (
        <SurfaceCard elevated className="border-amber-500/20 bg-amber-950/20">
          <p role="alert" className="text-sm text-amber-100">
            Home counts could not be loaded. Refresh to try again; missing counts are not a quiet band.
          </p>
        </SurfaceCard>
      ) : (
        <section>
          <div className="mb-4 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              At a glance
            </h2>
          </div>
          <div data-testid="dashboard-metrics" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 [&>a]:min-w-0 [&>a]:wrap-anywhere">
            {statCards.map((card) => (
              <MetricStat
                key={card.label}
                label={card.label}
                value={card.value}
                href={card.href}
              />
            ))}
          </div>
        </section>
      )}

      {insightsLoadError ? (
        <SurfaceCard elevated className="border-amber-500/20 bg-amber-950/20">
          <p role="alert" className="text-sm text-amber-100">
            Booking health and priority actions could not be loaded. Refresh to try again; a missing score is not a healthy pipeline.
          </p>
        </SurfaceCard>
      ) : insights ? (
        <section className="grid gap-6 lg:grid-cols-2">
          <SurfaceCard elevated>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Booking health
              </h2>
              <Badge
                variant={
                  insights.bookingHealth.label === "Healthy"
                    ? "success"
                    : insights.bookingHealth.label === "Attention"
                      ? "warning"
                      : "danger"
                }
              >
                {insights.bookingHealth.label}
              </Badge>
            </div>
            <p className="font-mono text-4xl font-bold tabular-nums text-[var(--text-primary)]">
              {insights.bookingHealth.score}
              <span className="ml-1 text-lg font-normal text-[var(--text-muted)]">
                /100
              </span>
            </p>
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              Overdue tasks, late follow-ups, approvals waiting for review, and early bookings lower the score.
            </p>
            {(insights.bookingHealth.urgentCount ?? 0) > 0 && insights.bookingHealth.score >= 80 ? (
              <p data-testid="booking-health-urgent-cap" className="mt-2 text-xs text-[var(--warning)]">
                Not Healthy while {insights.bookingHealth.urgentCount} urgent{" "}
                {insights.bookingHealth.urgentCount === 1 ? "item is" : "items are"} open in Priority actions.
              </p>
            ) : null}
            {insights.bookingHealth.factors.length > 0 ? (
              <ul className="mt-4 space-y-2 border-t border-[var(--border)] pt-4 text-sm text-[var(--text-secondary)]">
                {insights.bookingHealth.factors.slice(0, 5).map((f) => (
                  <li
                    key={f.code}
                    className="flex justify-between gap-2 border-l-2 border-amber-500/40 pl-3"
                  >
                    <span>{f.detail}</span>
                    <span className="shrink-0 text-[var(--text-muted)]">
                      −{f.impact}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-[var(--text-muted)]">
                No negative factors detected.
              </p>
            )}
          </SurfaceCard>

          <SurfaceCard elevated>
            <div className="mb-4 flex items-center gap-2">
              <ListTodo className="h-4 w-4 text-[var(--accent)]" />
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Priority actions
              </h2>
            </div>
            {insights.priorityActions.length > 0 ? (
              <ul className="space-y-3">
                {insights.priorityActions.map((a) => (
                  <li key={a.id}>
                    <Link
                      href={a.href}
                      className="group block rounded-lg border border-[var(--border)] bg-[var(--surface-1)] px-3 py-3 transition hover:border-[var(--accent)]/40"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                          {a.title}
                        </span>
                        <Badge
                          variant={
                            a.severity === "high"
                              ? "danger"
                              : a.severity === "med"
                                ? "warning"
                                : "neutral"
                          }
                        >
                          {a.severity === "high" ? "Urgent" : a.severity === "med" ? "Soon" : "When you can"}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                        {a.reason}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-[var(--text-muted)]">
                Nothing urgent — you are caught up.
              </p>
            )}
          </SurfaceCard>
        </section>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <SurfaceCard elevated>
          <div className="mb-4 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Manager briefing
            </h2>
            <Link
              href="/summary"
              className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-[var(--accent)] hover:text-[var(--accent-hover)]"
            >
              Full summary
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          {summaryLoadError ? (
            <p role="alert" className="text-sm text-amber-100">
              Manager briefing could not be loaded. Refresh to try again; a missing briefing is not a quiet week.
            </p>
          ) : summary && summary.recommendations.length > 0 ? (
            <ul className="space-y-3 text-sm text-[var(--text-secondary)]">
              {summary.recommendations.slice(0, 4).map((r, i) => (
                <li
                  key={i}
                  className="flex gap-3 border-l-2 border-[var(--accent-muted)] pl-3 leading-relaxed"
                >
                  {r}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--text-muted)]">
              No automated recommendations this week — data looks quiet.
            </p>
          )}
          {summary ? (
            <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--border)] pt-4">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                Pipeline
              </span>
              {Object.entries(summary.bookingPipelineByStage)
                .filter(([, n]) => n > 0)
                .slice(0, 6)
                .map(([stage, count]) => (
                  <span
                    key={stage}
                    className="rounded-md bg-[var(--surface-2)] px-2 py-1 text-xs text-[var(--text-secondary)]"
                  >
                    {bookingStageLabel(stage)}:{" "}
                    <span className="font-mono text-[var(--text-primary)]">
                      {count}
                    </span>
                  </span>
                ))}
            </div>
          ) : null}
        </SurfaceCard>

        <SurfaceCard>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Quick links
          </h2>
          <ul className="mt-4 space-y-2 text-sm">
            <li>
              <Link
                href="/booking"
                className="inline-flex min-h-11 items-center text-[var(--accent)] hover:text-[var(--accent-hover)]"
              >
                Booking
              </Link>
              <span className="text-[var(--text-muted)]">
                {" "}
                — move deals stage by stage
              </span>
            </li>
            <li>
              <Link
                href="/booking-loop"
                className="inline-flex min-h-11 items-center text-[var(--accent)] hover:text-[var(--accent-hover)]"
              >
                Weekly loop
              </Link>
            </li>
            <li>
              <Link
                href="/approvals"
                className="inline-flex min-h-11 items-center text-[var(--accent)] hover:text-[var(--accent-hover)]"
              >
                Approvals
              </Link>
              <span className="text-[var(--text-muted)]">
                {approvalAttention
                  ? ` — ${approvalAttention.pendingDecision} to review · ${approvalAttention.readyToExecute} ready · ${approvalAttention.needsReconciliation} to check`
                  : statsLoadError
                    ? " — approval counts unavailable"
                    : ""}
              </span>
            </li>
            <li>
              <Link
                href="/activity"
                className="inline-flex min-h-11 items-center text-[var(--accent)] hover:text-[var(--accent-hover)]"
              >
                Activity log
              </Link>
              <span className="text-[var(--text-muted)]">
                {" "}
                — audited changes
              </span>
            </li>
          </ul>
        </SurfaceCard>
      </div>

      {tasksLoadError ? (
        <SurfaceCard elevated className="border-amber-500/20 bg-amber-950/20">
          <p role="alert" className="text-sm text-amber-100">
            Overdue task details could not be loaded. Refresh to try again; a missing list is not a clear desk.
          </p>
        </SurfaceCard>
      ) : overdueList.length > 0 ? (
        <SurfaceCard className="border-amber-500/25 bg-amber-950/10">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-100">
            <CircleAlert className="h-4 w-4" />
            Overdue by due date
          </h2>
          <ul className="mt-4 divide-y divide-[var(--border)]">
            {overdueList.slice(0, 8).map((t) => (
              <li
                key={t.id}
                className="flex justify-between gap-4 py-3 text-sm first:pt-0"
              >
                <span className="text-[var(--text-primary)]">{t.title}</span>
                <span
                  className="shrink-0 tabular-nums text-[var(--text-muted)]"
                  data-testid={`dashboard-overdue-due-${t.id}`}
                >
                  {(() => {
                    const due = describeTaskDueDate(t.dueAt, now);
                    if (!due) return "—";
                    return due.timing === "past" ? `${due.label} (overdue)` : due.label;
                  })()}
                </span>
              </li>
            ))}
          </ul>
          {overdueList.length > 8 ? (
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              +{overdueList.length - 8} more in Tasks
            </p>
          ) : null}
          <Link
            href="/tasks"
            className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-[var(--accent)]"
          >
            Open tasks
            <ArrowRight className="h-3 w-3" />
          </Link>
        </SurfaceCard>
      ) : null}
      </ClosedDisclosure>
    </div>
  );
}
