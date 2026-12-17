"use client";

import { socialVoiceBadgeVariant, type SocialAnalyticsMetrics, type SocialAnalyticsSnapshotList, type SocialWeeklyPlanList } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";

const ITEM_CAP = 6;

const METRIC_LABELS: [keyof SocialAnalyticsMetrics, string][] = [
  ["impressions", "Impressions"],
  ["reach", "Reach"],
  ["views", "Views"],
  ["likes", "Likes"],
  ["comments", "Comments"],
  ["shares", "Shares"],
  ["saves", "Saves"],
  ["followers", "Followers"],
  ["followerChange", "Follower change"],
  ["engagements", "Engagements"],
  ["clicks", "Clicks"],
  ["plays", "Plays"],
  ["watchTimeSeconds", "Watch time (seconds)"],
  ["periodStart", "Period start"],
  ["periodEnd", "Period end"],
  ["note", "Note"]
];

function metricLines(metrics: SocialAnalyticsMetrics): string[] {
  return METRIC_LABELS.flatMap(([key, label]) => {
    const value = metrics[key];
    return value === undefined ? [] : [`${label}: ${String(value)}`];
  });
}

export function SocialWeeklyPlanCard({ artistId, canManage }: { artistId: string; canManage: boolean }) {
  const [plans, setPlans] = useState<SocialWeeklyPlanList | null>(null);
  const [snapshots, setSnapshots] = useState<SocialAnalyticsSnapshotList | null>(null);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [snapshotsError, setSnapshotsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setPlans(null);
    setSnapshots(null);
    setPlansError(null);
    setSnapshotsError(null);
    setSaveError(null);
    const fetchForBand = scopedApiFetch(artistId);
    fetchForBand<SocialWeeklyPlanList>("/manager/social-weekly-plans", { signal: controller.signal })
      .then((value) => { if (active) setPlans(value); })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) return;
        setPlansError(failure instanceof Error ? failure.message : "The weekly plan did not load. Reload to try again.");
      });
    fetchForBand<SocialAnalyticsSnapshotList>("/manager/social-analytics-snapshots", { signal: controller.signal })
      .then((value) => { if (active) setSnapshots(value); })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) return;
        setSnapshotsError(failure instanceof Error ? failure.message : "Recorded analytics did not load. Reload to try again.");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [artistId]);

  async function draft() {
    setSaving(true);
    setSaveError(null);
    try {
      const next = await scopedApiFetch(artistId)<SocialWeeklyPlanList>("/manager/social-weekly-plans/draft", { method: "POST", json: {} });
      setPlans(next);
    } catch (failure: unknown) {
      setSaveError(failure instanceof Error ? failure.message : "The draft was not saved. Nothing was posted.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <SocialWeeklyPlanView
      plans={plans}
      snapshots={snapshots}
      plansError={plansError}
      snapshotsError={snapshotsError}
      canManage={canManage}
      saving={saving}
      saveError={saveError}
      onDraft={() => { void draft(); }}
    />
  );
}

export function SocialWeeklyPlanView({
  plans,
  snapshots,
  plansError,
  snapshotsError,
  canManage,
  saving,
  saveError,
  onDraft
}: {
  plans: SocialWeeklyPlanList | null;
  snapshots: SocialAnalyticsSnapshotList | null;
  plansError: string | null;
  snapshotsError: string | null;
  canManage: boolean;
  saving: boolean;
  saveError: string | null;
  onDraft: () => void;
}) {
  const current = plans?.plans.find((plan) => plan.weekStart === plans.currentWeekStart) ?? null;
  const voice = current?.voiceKey ?? plans?.voiceKey ?? "unknown";
  const locked = current?.status === "approved" || current?.status === "pending_approval";

  return (
    <section className="min-w-0" aria-labelledby="social-weekly-plan-heading" data-testid="social-weekly-plan" data-voice={voice}>
      <SurfaceCard className="space-y-4">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="social-weekly-plan-heading" className="text-lg font-semibold">Weekly plan</h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
              Monday draft from confirmed shows and saved media. Recorded analytics sit underneath. Nothing is posted.
            </p>
          </div>
          {canManage ? (
            <button type="button" className="sb-btn-secondary min-h-11 shrink-0" disabled={saving || !plans || locked} onClick={onDraft}>
              {saving ? "Saving draft" : "Draft this week"}
            </button>
          ) : (
            <p className="text-sm text-[var(--text-secondary)]">You can read saved drafts. A member saves a new one.</p>
          )}
        </div>
        <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{plans?.notice ?? "A draft stays in StoryBoard. Nothing is posted, scheduled, or sent."}</p>
        {plansError ? <p className="text-sm text-[var(--danger)]" role="alert">{plansError}</p> : null}
        {saveError ? <p className="text-sm text-[var(--danger)]" role="alert">{saveError}</p> : null}
        {!plans && !plansError ? <p className="text-sm text-[var(--text-secondary)]">Checking this week’s draft.</p> : null}
        {plans ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2" data-testid="social-weekly-voice">
              <Badge variant={socialVoiceBadgeVariant(voice)}>{plans.voiceLabel}</Badge>
              <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{plans.voiceNote}</p>
            </div>
            <p className="text-sm text-[var(--text-primary)]">Week of {plans.currentWeekStart} through {plans.currentWeekEnd} ({plans.timeZone}).</p>
            {plans.emptyDetail && !current ? <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{plans.emptyDetail}</p> : null}
            {current ? (
              <div className="space-y-3" data-testid="social-weekly-items">
                <p className="text-sm text-[var(--text-secondary)]">{`${current.statusLabel}. ${current.voiceLabel} voice.`}</p>
                {current.unreadable ? <p className="text-sm text-[var(--text-primary)]">This saved plan could not be read.</p> : null}
                {current.items.length === 0 && !current.unreadable ? <p className="text-sm text-[var(--text-primary)]">Nothing is due this week from confirmed shows, and no saved media is ready.</p> : null}
                <ul className="space-y-3">
                  {current.items.slice(0, ITEM_CAP).map((item) => (
                    <li key={item.id} className="min-w-0">
                      <p className="text-sm font-semibold text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.title}</p>
                      <p className="mt-1 text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.idea}</p>
                      <p className="mt-1 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{item.detail}</p>
                      <a className="inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline" href={item.href}>
                        {item.kind === "filler" ? "Open social" : "Open promotion kit"}
                      </a>
                    </li>
                  ))}
                </ul>
                {current.items.length > ITEM_CAP ? (
                  <p className="text-sm text-[var(--text-secondary)]">{`${current.items.length - ITEM_CAP} more on this draft.`}</p>
                ) : null}
              </div>
            ) : null}
            {current && current.undatedConfirmedShows > 0 ? (
              <p className="text-sm text-[var(--text-secondary)]">
                {`${current.undatedConfirmedShows} confirmed ${current.undatedConfirmedShows === 1 ? "show has" : "shows have"} no start time, so ${current.undatedConfirmedShows === 1 ? "it is" : "they are"} not on this plan.`}
              </p>
            ) : null}
            {plans.plans.filter((plan) => plan.weekStart !== plans.currentWeekStart).length > 0 ? (
              <ul className="space-y-2">
                {plans.plans.filter((plan) => plan.weekStart !== plans.currentWeekStart).slice(0, 4).map((plan) => (
                  <li key={plan.id} className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">
                    {`${plan.weekStart} · ${plan.statusLabel} · ${plan.items.length} ${plan.items.length === 1 ? "item" : "items"}`}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <div className="space-y-3 border-t border-[var(--border)] pt-4" data-testid="social-analytics-snapshots">
          <h3 className="text-base font-semibold">Analytics snapshots</h3>
          <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{snapshots?.notice ?? "Counts already stored for this band. No platform is called."}</p>
          {snapshotsError ? <p className="text-sm text-[var(--danger)]" role="alert">{snapshotsError}</p> : null}
          {!snapshots && !snapshotsError ? <p className="text-sm text-[var(--text-secondary)]">Checking recorded analytics.</p> : null}
          {snapshots?.emptyDetail ? <p className="text-sm text-[var(--text-primary)]">{snapshots.emptyDetail}</p> : null}
          {snapshots && snapshots.snapshots.length > 0 ? (
            <ul className="space-y-3">
              {snapshots.snapshots.slice(0, 4).map((snapshot) => {
                const lines = metricLines(snapshot.metrics);
                return (
                  <li key={snapshot.id} className="min-w-0 rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface-0)] p-3">
                    <p className="text-sm font-semibold text-[var(--text-primary)]">{snapshot.platformLabel}</p>
                    <p className="mt-1 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{snapshot.capturedLabel}</p>
                    {snapshot.redacted ? <p className="mt-1 text-sm text-[var(--text-secondary)]">Some stored fields were hidden.</p> : null}
                    {lines.length > 0 ? (
                      <ul className="mt-2 space-y-1">
                        {lines.map((line) => <li key={line} className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{line}</li>)}
                      </ul>
                    ) : <p className="mt-2 text-sm text-[var(--text-secondary)]">No public counts were stored.</p>}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </SurfaceCard>
    </section>
  );
}
