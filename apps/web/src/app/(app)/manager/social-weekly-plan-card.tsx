"use client";

import { showPromotionHref, socialVoiceBadgeVariant, type BandPlan, type SocialAnalyticsCadence, type SocialAnalyticsMetrics, type SocialAnalyticsSnapshotList, type SocialAnalyticsSource, type SocialWeeklyPlanApprovalResult, type SocialWeeklyPlanList } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { useEffect, useState } from "react";
import { CampaignGuide, FreeCampaignLinks } from "../social/campaign-guide";
import { scopedApiFetch } from "@/lib/api";

const ITEM_CAP = 6;
type PlanningAccess = "checking" | "included" | "pro-required" | "unavailable";

const METRIC_LABELS: [keyof SocialAnalyticsMetrics, string][] = [
  ["reach", "Reach"],
  ["views", "Views"],
  ["followers", "Followers"],
  ["subscribers", "Subscribers"],
  ["landingArrivals", "Landing-page arrivals"],
  ["qualifyingPlays", "Qualifying plays"],
  ["spend", "Spend"],
  ["impressions", "Impressions"],
  ["likes", "Likes"],
  ["comments", "Comments"],
  ["shares", "Shares"],
  ["saves", "Saves"],
  ["followerChange", "Follower change"],
  ["engagements", "Engagements"],
  ["clicks", "Clicks"],
  ["plays", "Plays"],
  ["watchTimeSeconds", "Watch time (seconds)"],
  ["periodStart", "Period start"],
  ["periodEnd", "Period end"],
  ["note", "Note"],
  ["siteCode", "GoatCounter site code"],
  ["baselineKind", "Baseline kind"],
  ["utmSource", "utm_source"],
  ["utmMedium", "utm_medium"],
  ["utmCampaign", "utm_campaign"],
  ["utmContent", "utm_content"],
  ["goatcounterHit", "GoatCounter hit check"],
  ["utmCapture", "UTM capture check"],
  ["bioClickthrough", "Bio click-through check"]
];

const SOURCES: [SocialAnalyticsSource, string][] = [
  ["goatcounter", "GoatCounter"],
  ["facebook", "Facebook"],
  ["instagram", "Instagram"],
  ["youtube", "YouTube"]
];

export type AnalyticsSnapshotDraft = {
  platform: SocialAnalyticsSource;
  cadence: SocialAnalyticsCadence;
  periodStart: string;
  periodEnd: string;
  reach: string;
  views: string;
  followers: string;
  subscribers: string;
  landingArrivals: string;
  qualifyingPlays: string;
  spend: string;
  note: string;
  siteCode: string;
  baselineKind: "" | "historical_prelaunch" | "launch_refresh";
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  goatcounterHit: "" | "pass" | "fail";
  utmCapture: "" | "pass" | "fail";
  bioClickthrough: "" | "pass" | "fail";
};

const EMPTY_SNAPSHOT: AnalyticsSnapshotDraft = {
  platform: "facebook",
  cadence: "weekly",
  periodStart: "",
  periodEnd: "",
  reach: "",
  views: "",
  followers: "",
  subscribers: "",
  landingArrivals: "",
  qualifyingPlays: "",
  spend: "",
  note: "",
  siteCode: "",
  baselineKind: "",
  utmSource: "",
  utmMedium: "",
  utmCampaign: "",
  utmContent: "",
  goatcounterHit: "",
  utmCapture: "",
  bioClickthrough: ""
};

const COUNT_FIELDS: [keyof AnalyticsSnapshotDraft, string][] = [
  ["reach", "Reach"],
  ["views", "Views"],
  ["followers", "Followers"],
  ["subscribers", "Subscribers"],
  ["landingArrivals", "Landing-page arrivals"],
  ["qualifyingPlays", "Qualifying plays"],
  ["spend", "Spend"]
];

const VALUE_LABELS: Record<string, string> = {
  historical_prelaunch: "Historical pre-launch",
  launch_refresh: "Launch refresh",
  pass: "Pass",
  fail: "Fail",
  not_checked: "Not checked"
};

function metricLines(metrics: SocialAnalyticsMetrics): string[] {
  return METRIC_LABELS.flatMap(([key, label]) => {
    const value = metrics[key];
    if (value === undefined) return [];
    return [`${label}: ${VALUE_LABELS[String(value)] ?? String(value)}`];
  });
}

function wholeCount(value: string, label: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!/^\d{1,13}$/.test(trimmed)) throw new Error(`${label} must be a whole number. Nothing was saved.`);
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed > 1_000_000_000_000) throw new Error(`${label} is too large. Nothing was saved.`);
  return parsed;
}

export function SocialWeeklyPlanCard({ artistId, canManage, part = "all" }: { artistId: string; canManage: boolean; part?: "all" | "plan" | "analytics" }) {
  const [planningAccess, setPlanningAccess] = useState<PlanningAccess>("checking");
  const [plans, setPlans] = useState<SocialWeeklyPlanList | null>(null);
  const [snapshots, setSnapshots] = useState<SocialAnalyticsSnapshotList | null>(null);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [snapshotsError, setSnapshotsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [snapshotDraft, setSnapshotDraft] = useState<AnalyticsSnapshotDraft>(EMPTY_SNAPSHOT);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setPlans(null);
    setSnapshots(null);
    setPlansError(null);
    setSnapshotsError(null);
    setSaveError(null);
    setApproveError(null);
    setRecordError(null);
    setSnapshotDraft(EMPTY_SNAPSHOT);
    const fetchForBand = scopedApiFetch(artistId);
    if (part !== "analytics") {
      setPlanningAccess("checking");
      fetchForBand<BandPlan>("/plan", { signal: controller.signal })
        .then((plan) => {
          if (!active) return;
          if (plan.artistId !== artistId) return setPlanningAccess("unavailable");
          setPlanningAccess(plan.features.includes("batch_weekly_plan") ? "included" : "pro-required");
        })
        .catch(() => { if (active) setPlanningAccess("unavailable"); });
    }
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
  }, [artistId, part]);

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

  async function approve() {
    const current = plans?.plans.find((plan) => plan.weekStart === plans.currentWeekStart) ?? null;
    if (!current) return;
    setApproving(true);
    setApproveError(null);
    try {
      const next = await scopedApiFetch(artistId)<SocialWeeklyPlanApprovalResult>(`/manager/social-weekly-plans/${encodeURIComponent(current.id)}/approve`, { method: "POST", json: {} });
      setPlans(next.list);
    } catch (failure: unknown) {
      setApproveError(failure instanceof Error ? failure.message : "This week was not approved. Nothing was posted.");
    } finally {
      setApproving(false);
    }
  }

  async function recordSnapshot() {
    setRecording(true);
    setRecordError(null);
    try {
      const body: Record<string, string | number> = {
        platform: snapshotDraft.platform,
        cadence: snapshotDraft.cadence
      };
      if (snapshotDraft.periodStart) body.periodStart = snapshotDraft.periodStart;
      if (snapshotDraft.periodEnd) body.periodEnd = snapshotDraft.periodEnd;
      for (const [key, label] of COUNT_FIELDS) {
        const count = wholeCount(snapshotDraft[key], label);
        if (count !== undefined) body[key] = count;
      }
      const note = snapshotDraft.note.trim();
      if (note) body.note = note;
      if (snapshotDraft.platform === "goatcounter" && snapshotDraft.siteCode.trim()) {
        const siteCode = snapshotDraft.siteCode.trim().toLowerCase();
        if (!/^[a-z0-9_]{1,16}$/.test(siteCode)) throw new Error("That site code cannot be stored. Nothing was saved.");
        body.siteCode = siteCode;
      }
      if (snapshotDraft.cadence === "baseline" && snapshotDraft.baselineKind) body.baselineKind = snapshotDraft.baselineKind;
      const utm = {
        utmSource: snapshotDraft.utmSource.trim(),
        utmMedium: snapshotDraft.utmMedium.trim(),
        utmCampaign: snapshotDraft.utmCampaign.trim(),
        utmContent: snapshotDraft.utmContent.trim()
      };
      const utmValues = [utm.utmSource, utm.utmMedium, utm.utmCampaign, utm.utmContent].filter(Boolean);
      if (utmValues.length > 0) {
        if (!utm.utmSource || !utm.utmMedium || !utm.utmCampaign) {
          throw new Error("UTM attribution needs a source, medium, and campaign. Content is optional. Nothing was saved.");
        }
        if (utmValues.some((value) => !/^[a-z0-9_]{1,48}$/.test(value))) {
          throw new Error("UTM values use lowercase letters, numbers, and underscores. Nothing was saved.");
        }
        body.utmSource = utm.utmSource;
        body.utmMedium = utm.utmMedium;
        body.utmCampaign = utm.utmCampaign;
        if (utm.utmContent) body.utmContent = utm.utmContent;
      }
      if (snapshotDraft.goatcounterHit) body.goatcounterHit = snapshotDraft.goatcounterHit;
      if (snapshotDraft.utmCapture) body.utmCapture = snapshotDraft.utmCapture;
      if (snapshotDraft.bioClickthrough) body.bioClickthrough = snapshotDraft.bioClickthrough;
      const next = await scopedApiFetch(artistId)<SocialAnalyticsSnapshotList>("/manager/social-analytics-snapshots", { method: "POST", json: body });
      setSnapshots(next);
      setSnapshotDraft((current) => ({
        ...EMPTY_SNAPSHOT,
        platform: current.platform,
        cadence: current.cadence
      }));
    } catch (failure: unknown) {
      setRecordError(failure instanceof Error ? failure.message : "The snapshot was not saved. Nothing was sent.");
    } finally {
      setRecording(false);
    }
  }

  return (
    <>
      {part === "plan" && canManage && planningAccess === "included" ? (
        <SurfaceCard className="mb-4 min-w-0">
          <CampaignGuide key={artistId} artistId={artistId} />
        </SurfaceCard>
      ) : null}
      <SocialWeeklyPlanView
        planningAccess={planningAccess}
        plans={plans}
        snapshots={snapshots}
        plansError={plansError}
        snapshotsError={snapshotsError}
        canManage={canManage}
        saving={saving}
        saveError={saveError}
        onDraft={() => { void draft(); }}
        approving={approving}
        approveError={approveError}
        onApprove={() => { void approve(); }}
        recording={recording}
        recordError={recordError}
        snapshotDraft={snapshotDraft}
        onSnapshotDraft={setSnapshotDraft}
        onRecordSnapshot={() => { void recordSnapshot(); }}
        part={part}
      />
    </>
  );
}

export function SocialWeeklyPlanView({
  planningAccess,
  plans,
  snapshots,
  plansError,
  snapshotsError,
  canManage,
  saving,
  saveError,
  onDraft,
  approving = false,
  approveError = null,
  onApprove,
  recording = false,
  recordError = null,
  snapshotDraft = EMPTY_SNAPSHOT,
  onSnapshotDraft,
  onRecordSnapshot,
  part
}: {
  planningAccess: PlanningAccess;
  plans: SocialWeeklyPlanList | null;
  snapshots: SocialAnalyticsSnapshotList | null;
  plansError: string | null;
  snapshotsError: string | null;
  canManage: boolean;
  saving: boolean;
  saveError: string | null;
  onDraft: () => void;
  approving?: boolean;
  approveError?: string | null;
  onApprove?: () => void;
  recording?: boolean;
  recordError?: string | null;
  snapshotDraft?: AnalyticsSnapshotDraft;
  onSnapshotDraft?: (next: AnalyticsSnapshotDraft) => void;
  onRecordSnapshot?: () => void;
  part?: "all" | "plan" | "analytics";
}) {
  const section = part ?? "all";
  const current = plans?.plans.find((plan) => plan.weekStart === plans.currentWeekStart) ?? null;
  const voice = current?.voiceKey ?? plans?.voiceKey ?? "unknown";
  const locked = current?.status === "approved" || current?.status === "pending_approval";
  const canApprove = Boolean(canManage && current && current.status === "drafted" && !current.unreadable && current.items.length > 0);

  function setField<Key extends keyof AnalyticsSnapshotDraft>(key: Key, value: AnalyticsSnapshotDraft[Key]) {
    onSnapshotDraft?.({ ...snapshotDraft, [key]: value });
  }

  return (
    <section className="min-w-0" aria-labelledby="social-weekly-plan-heading" data-testid="social-weekly-plan" data-voice={voice}>
      <SurfaceCard className="space-y-4">
        {section === "analytics" ? <h2 id="social-weekly-plan-heading" className="text-lg font-semibold">Analytics</h2> : null}
        {section !== "analytics" ? <>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="social-weekly-plan-heading" className="text-lg font-semibold">Weekly plan</h2>
            {plans ? <p className="mt-1 text-sm text-[var(--text-secondary)]">Week of {plans.currentWeekStart} through {plans.currentWeekEnd} ({plans.timeZone}).</p> : null}
          </div>
          {planningAccess === "checking" ? <p role="status">Checking weekly planning access.</p> : null}
          {planningAccess === "unavailable" ? <p role="alert">Couldn’t check the band’s plan. Reload to try again.</p> : null}
          {planningAccess === "pro-required" ? (
            <section aria-label="Show campaign" className="space-y-2 text-sm">
              <p className="font-medium">Weekly planning requires Pro. An Admin can upgrade the band.</p>
              <FreeCampaignLinks canManage={canManage} />
            </section>
          ) : null}
          {planningAccess === "included" && canManage ? (
            <div className="flex min-w-0 flex-wrap gap-2">
              <button type="button" className="sb-btn-secondary min-h-11 shrink-0" disabled={saving || approving || !plans || locked} onClick={onDraft}>
                {saving ? "Saving draft" : "Draft this week"}
              </button>
              {canApprove ? (
                <button type="button" className="sb-btn-primary min-h-11 shrink-0" data-testid="approve-social-week" disabled={approving || saving} onClick={onApprove}>
                  {approving ? "Approving week" : "Approve week"}
                </button>
              ) : null}
            </div>
          ) : null}
          {planningAccess === "included" && !canManage ? (
            <p className="text-sm text-[var(--text-secondary)]">You can view this week. An Admin or Manager can draft and approve the week and record counts.</p>
          ) : null}
        </div>
        {plansError ? <p className="text-sm text-[var(--danger)]" role="alert">{plansError}</p> : null}
        {saveError ? <p className="text-sm text-[var(--danger)]" role="alert">{saveError}</p> : null}
        {approveError ? <p className="text-sm text-[var(--danger)]" role="alert">{approveError}</p> : null}
        {!plans && !plansError ? <p className="text-sm text-[var(--text-secondary)]">Checking this week’s draft.</p> : null}
        {plans ? (
          <div className="space-y-4">
            {plans.emptyDetail && !current ? (
              <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">
                {planningAccess === "included" ? plans.emptyDetail : "No weekly plan is saved."}
              </p>
            ) : null}
            {current ? (
              <div className="space-y-3" data-testid="social-weekly-items">
                <p className="text-sm text-[var(--text-secondary)]">{`${current.statusLabel}. ${current.voiceLabel} voice.`}</p>
                {current.status === "approved" ? <p className="text-sm text-[var(--text-primary)]">This week is approved in BandDuder.</p> : null}
                {current.unreadable ? <p className="text-sm text-[var(--text-primary)]">This saved plan could not be read.</p> : null}
                {current.items.length === 0 && !current.unreadable ? <p className="text-sm text-[var(--text-primary)]">Nothing is due this week from confirmed shows, and no saved media is ready.</p> : null}
                <ul className="space-y-3">
                  {current.items.slice(0, ITEM_CAP).map((item) => (
                    <li key={item.id} className="min-w-0">
                      <p className="text-sm font-semibold text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.title}</p>
                      <p className="mt-1 text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.idea}</p>
                      <p className="mt-1 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{item.detail}</p>
                      {locked && item.step === "day-of" && item.eventId ? (
                        <p className="mt-1 text-sm text-[var(--text-secondary)]">After you mark the show completed, review the thank-you in the promotion kit. This week stays as saved.</p>
                      ) : null}
                      <a className="inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline"
                        href={locked && item.step === "day-of" && item.eventId ? showPromotionHref(item.eventId) : item.href}>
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
            {current || planningAccess === "included" ? (
              <div className="flex flex-wrap items-center gap-2" data-testid="social-weekly-voice">
                <Badge variant={socialVoiceBadgeVariant(voice)}>{plans.voiceLabel}</Badge>
                <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{plans.voiceNote}</p>
              </div>
            ) : null}
            {current ? <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{plans.notice}</p> : null}
          </div>
        ) : null}
        </> : null}
        {section !== "plan" ? <div className="space-y-3 border-t border-[var(--border)] pt-4" data-testid="social-analytics-snapshots">
          <h3 className="text-base font-semibold">Analytics snapshots</h3>
          <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{snapshots?.notice ?? "Counts recorded for this band. No platform is called."}</p>
          {canManage ? (
            <form className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="record-analytics-form" onSubmit={(event) => { event.preventDefault(); onRecordSnapshot?.(); }}>
              <label className="block min-w-0">
                <span className="sb-label">Source</span>
                <select className="sb-select mt-1" value={snapshotDraft.platform} onChange={(event) => setField("platform", event.target.value as SocialAnalyticsSource)}>
                  {SOURCES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="block min-w-0">
                <span className="sb-label">Kind</span>
                <select className="sb-select mt-1" value={snapshotDraft.cadence} onChange={(event) => setField("cadence", event.target.value as SocialAnalyticsCadence)}>
                  <option value="baseline">Baseline</option>
                  <option value="weekly">Weekly</option>
                </select>
              </label>
              {snapshotDraft.cadence === "baseline" ? (
                <label className="block min-w-0 sm:col-span-2">
                  <span className="sb-label">Baseline layer</span>
                  <select className="sb-select mt-1" data-testid="analytics-baseline-kind" value={snapshotDraft.baselineKind} onChange={(event) => setField("baselineKind", event.target.value as AnalyticsSnapshotDraft["baselineKind"])}>
                    <option value="">Unspecified baseline</option>
                    <option value="historical_prelaunch">Historical pre-launch</option>
                    <option value="launch_refresh">Launch refresh</option>
                  </select>
                </label>
              ) : null}
              {snapshotDraft.platform === "goatcounter" ? (
                <>
                  <label className="block min-w-0 sm:col-span-2">
                    <span className="sb-label">GoatCounter site code</span>
                    <input className="sb-input mt-1" data-testid="analytics-site-code" maxLength={16} value={snapshotDraft.siteCode} onChange={(event) => setField("siteCode", event.target.value)} />
                  </label>
                  {([
                    ["utmSource", "utm_source"],
                    ["utmMedium", "utm_medium"],
                    ["utmCampaign", "utm_campaign"],
                    ["utmContent", "utm_content"]
                  ] as const).map(([key, label]) => (
                    <label key={key} className="block min-w-0">
                      <span className="sb-label">{label}</span>
                      <input className="sb-input mt-1" data-testid={`analytics-${key}`} maxLength={48} value={snapshotDraft[key]} onChange={(event) => setField(key, event.target.value)} />
                    </label>
                  ))}
                  {([
                    ["goatcounterHit", "GoatCounter hit check"],
                    ["utmCapture", "UTM capture check"],
                    ["bioClickthrough", "Bio click-through check"]
                  ] as const).map(([key, label]) => (
                    <label key={key} className="block min-w-0">
                      <span className="sb-label">{label}</span>
                      <select className="sb-select mt-1" data-testid={`analytics-${key}`} value={snapshotDraft[key]} onChange={(event) => setField(key, event.target.value as AnalyticsSnapshotDraft[typeof key])}>
                        <option value="">Not recorded</option>
                        <option value="pass">Pass</option>
                        <option value="fail">Fail</option>
                      </select>
                    </label>
                  ))}
                </>
              ) : null}
              <label className="block min-w-0">
                <span className="sb-label">Period start</span>
                <input className="sb-input mt-1" type="date" value={snapshotDraft.periodStart} onChange={(event) => setField("periodStart", event.target.value)} />
              </label>
              <label className="block min-w-0">
                <span className="sb-label">Period end</span>
                <input className="sb-input mt-1" type="date" value={snapshotDraft.periodEnd} onChange={(event) => setField("periodEnd", event.target.value)} />
              </label>
              {COUNT_FIELDS.map(([key, label]) => (
                <label key={key} className="block min-w-0">
                  <span className="sb-label">{label}</span>
                  <input className="sb-input mt-1" inputMode="numeric" value={snapshotDraft[key]} onChange={(event) => setField(key, event.target.value)} />
                </label>
              ))}
              <label className="block min-w-0 sm:col-span-2">
                <span className="sb-label">Note</span>
                <input className="sb-input mt-1" maxLength={160} value={snapshotDraft.note} onChange={(event) => setField("note", event.target.value)} />
              </label>
              <div className="sm:col-span-2">
                <button type="submit" className="sb-btn-secondary min-h-11" data-testid="record-analytics-snapshot" disabled={recording}>
                  {recording ? "Recording snapshot" : "Record analytics snapshot"}
                </button>
                <p className="mt-2 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">Paste counts you already have. Leave the GoatCounter site code blank to use this band&apos;s code. A launch refresh does not replace the Dec 17 historical counts. This does not call GoatCounter, Facebook, Instagram, YouTube, or TikTok.</p>
              </div>
            </form>
          ) : (
            <p className="text-sm text-[var(--text-secondary)]">An Admin or Manager can record a snapshot.</p>
          )}
          {snapshotsError ? <p className="text-sm text-[var(--danger)]" role="alert">{snapshotsError}</p> : null}
          {recordError ? <p className="text-sm text-[var(--danger)]" role="alert">{recordError}</p> : null}
          {!snapshots && !snapshotsError ? <p className="text-sm text-[var(--text-secondary)]">Checking recorded analytics.</p> : null}
          {snapshots?.emptyDetail ? <p className="text-sm text-[var(--text-primary)]">{snapshots.emptyDetail}</p> : null}
          {snapshots && snapshots.snapshots.length > 0 ? (
            <ul className="space-y-3">
              {snapshots.snapshots.slice(0, 4).map((snapshot) => {
                const lines = metricLines(snapshot.metrics);
                return (
                  <li key={snapshot.id} className="min-w-0 rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface-0)] p-3">
                    <p className="text-sm font-semibold text-[var(--text-primary)] [overflow-wrap:anywhere]">{[snapshot.platformLabel, snapshot.cadenceLabel, snapshot.baselineKindLabel, snapshot.siteCode].filter(Boolean).join(" · ")}</p>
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
        </div> : null}
      </SurfaceCard>
    </section>
  );
}
