import { Badge, MetricStat, PageHeader, SurfaceCard } from "@storyboard/ui";
import { serverApiFetch, serverBandAccess } from "@/lib/api-server";
import { ClosedDisclosure } from "@/components/closed-disclosure";
import { GetStartedCard } from "@/components/first-run-checklist";
import { HomeHub } from "./home-hub";
import type { CommentAlerts, HomeAutomationSummary, HomeScorecard, NextShowReadinessModel, SetupStatus } from "@storyboard/shared";
import type {
  DashboardBandWeek,
  DashboardInsights,
  DashboardStats,
  Task,
  WeeklySummary
} from "@/lib/types";
import { describeTaskDueDate, formatRecordedShowTime } from "@storyboard/shared";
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
import { BandmateHome, BandmateQuickStart, type BandmateShowSnapshot } from "./bandmate-quick-start";
import { ComingUpCard } from "./coming-up-card";
import { NextShowEmpty, NextShowReadiness } from "./next-show-readiness";
import { TodayCard, type ManagerToday } from "./today-card";
import { NetworkingLeadsCard, type NetworkingLeadList } from "./networking-leads-card";
import { WhatsWorkingCard, type WhatsWorkingView } from "./whats-working-card";
import { WhoWePitched, type PitchedCampaign } from "./who-we-pitched";

type DashboardHome = {
  commentAlerts?: CommentAlerts | null;
  scorecard?: HomeScorecard | null;
  automation?: HomeAutomationSummary | null;
  artistId: string;
  stats: DashboardStats | null;
  tasks: Pick<Task, "id" | "title" | "dueAt">[] | null;
  summary: Pick<WeeklySummary, "recommendations" | "bookingPipelineByStage"> | null;
  bandWeek: DashboardBandWeek | null;
  insights: Pick<DashboardInsights, "bookingHealth" | "priorityActions"> | null;
  today: ManagerToday | null;
  readiness: NextShowReadinessModel | null;
  whatsWorking: WhatsWorkingView | null;
  networkLeads: NetworkingLeadList | null;
  pitches: PitchedCampaign[] | null;
  setupStatus: SetupStatus | null;
  generatedAt?: string | null;
  bandmateShow?: BandmateShowSnapshot | null;
};

function bandmateSnapshot(home: DashboardHome | null, artistId: string | undefined): BandmateShowSnapshot | null {
  if (!artistId) return null;
  if (!home || home.artistId !== artistId) {
    return { artistId, state: "unavailable", generatedAt: null, show: null };
  }
  if (home.bandmateShow && home.bandmateShow.artistId === artistId) return home.bandmateShow;
  return { artistId, state: "unavailable", generatedAt: home.generatedAt ?? null, show: null };
}

function permissionDenied(error: unknown) {
  return Boolean(error && typeof error === "object" && "status" in error
    && ((error as { status?: number }).status === 401 || (error as { status?: number }).status === 403));
}

export default async function DashboardPage() {
  let home: DashboardHome | null = null;
  let access: Awaited<ReturnType<typeof serverBandAccess>> | null = null;
  let denied = false;
  try {
    access = await serverBandAccess();
    const result = await serverApiFetch<DashboardHome>("/dashboard/home", {
      artistId: access.artistId, cache: "no-store"
    });
    if (result.artistId === access.artistId) home = result;
  } catch (error) {
    denied = permissionDenied(error);
    // Keep the unavailable state separate from a band with no work.
  }

  const activeBandId = access?.artistId;
  const bandNames = access?.memberships.map(({ artistName }) => artistName) ?? [];
  const stats = home?.stats ?? null;
  const overdueList = home?.tasks ?? [];
  const summary = home?.summary ?? null;
  const insights = home?.insights ?? null;
  const statsLoadError = !stats;
  const tasksLoadError = !home?.tasks;
  const summaryLoadError = !summary;
  const insightsLoadError = !insights;
  const commandCenterUnavailable = statsLoadError && tasksLoadError && summaryLoadError && insightsLoadError;
  const bandWeek = home?.bandWeek ?? null;
  const readiness = home?.readiness ?? null;
  const next = bandWeek?.nextShow;
  const nextShows: TodayNextShow[] = next && access
    ? [{ ...next, artistId: access.artistId, artistName: access.artistName }] : [];
  const list = home?.today;
  const today = access && list && list.artistId === activeBandId ? {
    ...list,
    scope: {
      activeArtistId: access.artistId,
      bands: [{ artistId: access.artistId, artistName: access.artistName, list }],
      contextUnavailable: false,
      operatorId: access.operatorId
    }
  } : null;
  const todayLoadError = !today;
  const networkLeads = home?.networkLeads ?? null;
  const networkLoadError = !networkLeads;
  const whatsWorking = home?.whatsWorking && home.whatsWorking.artistId === activeBandId ? home.whatsWorking : null;
  const whatsWorkingLoadError = !whatsWorking;
  const pitches = home?.pitches ?? null;
  const pitchesLoadError = !pitches;
  const setupStatus = access?.canManage && home?.setupStatus?.artistId === access.artistId
    ? { ...home.setupStatus, operatorId: access.operatorId, role: access.role } : null;
  const setupCard = setupStatus ? <GetStartedCard status={setupStatus} /> : null;
  const now = new Date();

  const hub = access ? (
    <HomeHub key={access.artistId} artistId={access.artistId} artistName={access.artistName}
      operatorId={access.operatorId} canManage={access.canManage} isOwner={access.isOwner}
      commentAlerts={access.isOwner ? home?.commentAlerts ?? null : null}
      scorecard={home?.scorecard ?? null} automation={home?.automation ?? null} />
  ) : <PageHeader title="Home" description="Your band could not be verified. Refresh to try again." />;
  const gig = bandmateSnapshot(home, activeBandId);
  const viewerHome = access?.role === "viewer" && home?.artistId === access.artistId;

  if (viewerHome && access) {
    const show = gig?.state === "ready" ? gig.show : null;
    return (
      <div className="space-y-5" data-testid="dashboard-viewer-home">
        <BandmateHome
          key={access.artistId}
          operatorId={access.operatorId}
          artistId={access.artistId}
          artistName={access.artistName}
          snapshot={gig}
          permissionDenied={denied}
        >
          {hub}
          <SurfaceCard>
            <h2 className="text-lg font-semibold">Next show</h2>
            {gig?.state === "empty" ? (
              <p className="mt-2 text-sm text-[var(--text-secondary)]">No upcoming show is recorded for this band.</p>
            ) : null}
            {gig?.state === "unavailable" || !gig ? (
              <p role="alert" className="mt-2 text-sm text-[var(--text-secondary)]">
                Show details could not be loaded. A missing show is not an empty calendar.
              </p>
            ) : null}
            {show ? (
              <div className="mt-2 space-y-1 text-sm text-[var(--text-secondary)]">
                <p className="font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">{show.title}</p>
                <p>{show.venueName ?? "Venue not recorded"}</p>
                <p>{formatRecordedShowTime(show.startsAt, show.timezone)}</p>
              </div>
            ) : null}
            <p className="mt-3 text-sm text-[var(--text-secondary)]">
              Viewing this show does not approve or send anything.
            </p>
          </SurfaceCard>
        </BandmateHome>
      </div>
    );
  }

  if (commandCenterUnavailable) {
    return (
      <div className="space-y-6" data-testid="dashboard-api-unavailable">
        {access ? (
          <BandmateHome
            key={access.artistId}
            operatorId={access.operatorId}
            artistId={access.artistId}
            artistName={access.artistName}
            snapshot={denied ? { artistId: access.artistId, state: "unavailable", generatedAt: null, show: null } : gig}
            permissionDenied={denied}
          >
            {setupCard}
            {hub}
            <TodayCard today={today} loadError={todayLoadError} nextShows={nextShows} />
            {readiness ? <NextShowReadiness model={readiness} /> : <NextShowEmpty />}
            <ComingUpCard week={bandWeek} />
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
          </BandmateHome>
        ) : (
          <>
            {setupCard}
            {hub}
            <TodayCard today={today} loadError={todayLoadError} nextShows={nextShows} />
            {readiness ? <NextShowReadiness model={readiness} /> : <NextShowEmpty />}
            <ComingUpCard week={bandWeek} />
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
          </>
        )}
      </div>
    );
  }

  const approvalAttention = stats?.approvalAttention;
  const pendingDecisions = approvalAttention?.pendingDecision ?? 0;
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
    <div className="space-y-5" data-testid="dashboard-loaded">
      <BandmateHome
        key={access?.artistId ?? "unverified"}
        operatorId={access?.operatorId ?? ""}
        artistId={access?.artistId ?? ""}
        artistName={access?.artistName ?? ""}
        snapshot={denied && access ? { artistId: access.artistId, state: "unavailable", generatedAt: null, show: null } : gig}
        permissionDenied={denied}
      >
      {access?.canManage && pendingDecisions > 0 ? (
        <section aria-labelledby="approvals-waiting-heading" data-testid="approvals-waiting">
          <h2 id="approvals-waiting-heading" className="text-lg font-semibold text-[var(--text-primary)]">
            {pendingDecisions === 1 ? "1 request is waiting for you" : `${pendingDecisions} requests are waiting for you`}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--text-secondary)]">
            {pendingDecisions === 1
              ? "This request hasn’t been sent. Approve or reject it."
              : "These requests haven’t been sent. Approve or reject each one."}
          </p>
          <Link href="/approvals#pending-decisions" className="sb-btn-primary mt-3 w-full sm:w-auto">
            Review approvals
          </Link>
        </section>
      ) : null}
      {setupCard}
      {hub}
      <TodayCard today={today} loadError={todayLoadError} nextShows={nextShows} />
      {readiness ? <NextShowReadiness model={readiness} /> : <NextShowEmpty />}
      <ComingUpCard week={bandWeek} />

      {approvalAttention && approvalAttention.needsReconciliation > 0 ? (
        <SurfaceCard elevated className="border-red-500/30 bg-red-500/5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex gap-3">
              <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-300" aria-hidden />
              <div>
                <h2 className="font-semibold text-red-100">Approval results to check</h2>
                <p className="mt-1 max-w-2xl text-sm leading-relaxed text-red-200/80">
                  {approvalAttention.needsReconciliation} {approvalAttention.needsReconciliation === 1 ? "result needs" : "results need"} a check. Open Approvals to check what happened before preparing a new request. BandDuder will not retry this work automatically.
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
      <WhoWePitched campaigns={pitches} loadError={pitchesLoadError} bandKnown={Boolean(activeBandId)} artistSlug={access?.artistSlug ?? null} />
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
                Nothing urgent - you are caught up.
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
              No automated recommendations this week - data looks quiet.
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
                - move deals stage by stage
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
                  ? ` - ${approvalAttention.pendingDecision} to review · ${approvalAttention.readyToExecute} ready · ${approvalAttention.needsReconciliation} to check`
                  : statsLoadError
                    ? " - approval counts unavailable"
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
                - audited changes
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
            {overdueList.map((t) => (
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
                    if (!due) return "-";
                    return due.timing === "past" ? `${due.label} (overdue)` : due.label;
                  })()}
                </span>
              </li>
            ))}
          </ul>
          {stats && stats.overdueTasks > overdueList.length ? (
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              +{stats.overdueTasks - overdueList.length} more in Tasks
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
      </BandmateHome>
    </div>
  );
}
