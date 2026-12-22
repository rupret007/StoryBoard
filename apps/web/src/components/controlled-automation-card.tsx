"use client";

import { Badge, SurfaceCard } from "@storyboard/ui";
import {
  AUTOMATION_DAILY_CAP_MAX,
  AUTOMATION_DAILY_CAP_MIN,
  AUTOMATION_GUARDRAIL_COPY,
  automationChannelCopy,
  automationChannels,
  automationLevelCopy,
  automationLevels,
  automationReasonCopy,
  automationTopBannerCopy,
  describeAutomationState,
  formatAutomationRiskReason,
  type AutomationChannel,
  type AutomationChannelState,
  type AutomationRecentAction,
  type AutomationLevel,
  type BandAutomationSettings,
  type BandAutomationSettingsPatch,
  type BandAutomationView
} from "@storyboard/shared";
import { Pause, Play, RotateCw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ProvenanceBadge } from "@/components/provenance-badge";
import { apiFetch } from "@/lib/api";

export const CONTROLLED_AUTOMATION_ANCHOR = "controlled-automation";
export const CONTROLLED_AUTOMATION_HREF = `/settings#${CONTROLLED_AUTOMATION_ANCHOR}`;

const LEVEL_KEY: Record<AutomationChannel, "bookingEmailRepliesLevel" | "socialPostsLevel" | "socialRepliesLevel"> = {
  booking_email_replies: "bookingEmailRepliesLevel",
  social_posts: "socialPostsLevel",
  social_replies: "socialRepliesLevel"
};
const CAP_KEY: Record<AutomationChannel, "bookingEmailDailyCap" | "socialPostsDailyCap" | "socialRepliesDailyCap"> = {
  booking_email_replies: "bookingEmailDailyCap",
  social_posts: "socialPostsDailyCap",
  social_replies: "socialRepliesDailyCap"
};

export function hourLabel(hour: number) {
  const h = ((hour % 24) + 24) % 24;
  const suffix = h < 12 ? "AM" : "PM";
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${twelve} ${suffix}`;
}

export function quietHoursLabel(settings: Pick<BandAutomationSettings, "quietHoursStart" | "quietHoursEnd" | "timeZone">) {
  if (settings.quietHoursStart === settings.quietHoursEnd) return `No quiet hours (${settings.timeZone})`;
  return `${hourLabel(settings.quietHoursStart)} to ${hourLabel(settings.quietHoursEnd)} (${settings.timeZone})`;
}

function actionLabel(action: string) {
  switch (action) {
    case "automation.booking_reply.auto_sent": return "Auto reply";
    case "automation.social_post.auto_published": return "Rule approval";
    case "automation.social_reply.auto_sent": return "Auto social reply";
    case "automation.held": return "Held for a person";
    case "automation.paused": return "Paused";
    case "automation.resumed": return "Resumed";
    default: return "Settings changed";
  }
}

/** Status badge for one receipt: live or simulated delivery, or why it held. */
export function receiptStatus(row: Pick<AutomationRecentAction, "action" | "delivery" | "reason">):
  { label: string; variant: "neutral" | "accent" | "warning" | "success" } | null {
  if (row.action === "automation.social_post.auto_published" && row.delivery !== "sent") {
    return { label: row.delivery === "simulated" ? "Simulation only" : "Check Social for results", variant: "warning" };
  }
  if (row.delivery === "simulated") return { label: "Simulated delivery", variant: "warning" };
  if (row.delivery === "sent") return { label: "Sent", variant: "success" };
  // A held receipt never shows the green "Ran automatically" badge, even for older rows.
  if (row.action === "automation.held" && (!row.reason || row.reason === "within_rules")) return { label: "Held for a person", variant: "warning" };
  if (row.reason) return { label: automationReasonCopy[row.reason], variant: row.reason === "within_rules" ? "success" : "warning" };
  if (row.action === "automation.held") return { label: "Held for a person", variant: "warning" };
  return null;
}

/** "Today: 2 of 10 auto runs · 8 left", or the cap-reached hold. */
export function quotaLabel(state: Pick<AutomationChannelState, "used" | "cap" | "remaining">) {
  const usage = `Today: ${state.used} of ${state.cap} auto runs`;
  if (state.remaining === 0) return `${usage} · Daily cap reached`;
  return `${usage} · ${state.remaining} left`;
}

const STATE_BADGE: Record<AutomationChannelState["state"], "neutral" | "accent" | "warning"> = {
  draft_only: "neutral",
  approve_first: "neutral",
  paused: "warning",
  cap_reached: "warning",
  quiet_hours: "warning",
  auto_active: "accent"
};

export function QuotaMeter({ state }: { state: AutomationChannelState }) {
  const capped = state.remaining === 0;
  const pct = state.cap > 0 ? Math.min(100, Math.round((state.used / state.cap) * 100)) : 0;
  const label = automationChannelCopy[state.channel].label;
  return (
    <div className="space-y-1.5" data-testid={`automation-quota-${state.channel}`}>
      <div
        role="progressbar"
        aria-label={`${label} auto runs used today`}
        aria-valuemin={0}
        aria-valuemax={state.cap}
        aria-valuenow={Math.min(state.used, state.cap)}
        aria-valuetext={quotaLabel(state)}
        className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-2)]"
      >
        <div className={["h-full rounded-full", capped ? "bg-amber-400" : "bg-[var(--accent)]"].join(" ")} style={{ width: `${pct}%` }} />
      </div>
      <p className={["text-sm tabular-nums", capped ? "text-amber-200" : "text-[var(--text-secondary)]"].join(" ")} data-testid={`automation-usage-${state.channel}`}>
        {quotaLabel(state)}
      </p>
    </div>
  );
}

function timeLabel(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function AutomationDial({
  channel,
  value,
  disabled,
  onChange
}: {
  channel: AutomationChannel;
  value: AutomationLevel;
  disabled: boolean;
  onChange: (level: AutomationLevel) => void;
}) {
  const label = automationChannelCopy[channel].label;
  return (
    <div role="radiogroup" aria-label={`${label} automation level`} className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-1">
      {automationLevels.map((level) => {
        const selected = level === value;
        return (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            data-level={level}
            onClick={() => onChange(level)}
            className={[
              "min-h-11 rounded-lg px-2 py-2 text-xs font-semibold leading-tight transition-colors disabled:opacity-45 sm:text-sm",
              selected
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"
            ].join(" ")}
          >
            {automationLevelCopy[level].label}
          </button>
        );
      })}
    </div>
  );
}

type LimitEdits = { caps: Set<AutomationChannel>; confidence: boolean; quietStart: boolean; quietEnd: boolean };

/** Only the limit fields the owner actually changed, so a save never overwrites someone else's newer limits. */
export function limitsPatch(edits: LimitEdits, caps: Record<AutomationChannel, string>, confidence: number, quiet: { start: number; end: number }): BandAutomationSettingsPatch {
  const patch: BandAutomationSettingsPatch = {};
  if (edits.caps.has("booking_email_replies")) patch.bookingEmailDailyCap = Number(caps.booking_email_replies);
  if (edits.caps.has("social_posts")) patch.socialPostsDailyCap = Number(caps.social_posts);
  if (edits.caps.has("social_replies")) patch.socialRepliesDailyCap = Number(caps.social_replies);
  if (edits.confidence) patch.minConfidenceScore = confidence;
  if (edits.quietStart) patch.quietHoursStart = quiet.start;
  if (edits.quietEnd) patch.quietHoursEnd = quiet.end;
  return patch;
}

export function ControlledAutomationCard({
  artistId,
  initial = null
}: {
  artistId: string;
  initial?: BandAutomationView | null;
}) {
  const [view, setView] = useState<BandAutomationView | null>(initial);
  const [caps, setCaps] = useState<Record<AutomationChannel, string> | null>(null);
  const [confidence, setConfidence] = useState(initial?.settings.minConfidenceScore ?? 80);
  const [quiet, setQuiet] = useState<{ start: number; end: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Which limit fields the owner edited and has not saved yet.
  const limitEdits = useRef<{ caps: Set<AutomationChannel>; confidence: boolean; quietStart: boolean; quietEnd: boolean }>({ caps: new Set(), confidence: false, quietStart: false, quietEnd: false });

  const sync = useCallback((next: BandAutomationView) => {
    setView(next);
    setConfidence(next.settings.minConfidenceScore);
    limitEdits.current = { caps: new Set(), confidence: false, quietStart: false, quietEnd: false };
    setCaps({
      booking_email_replies: String(next.settings.bookingEmailDailyCap),
      social_posts: String(next.settings.socialPostsDailyCap),
      social_replies: String(next.settings.socialRepliesDailyCap)
    });
    setQuiet({ start: next.settings.quietHoursStart, end: next.settings.quietHoursEnd });
  }, []);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    if (initial && loadAttempt === 0) {
      sync(initial);
      return;
    }
    let cancelled = false;
    setLoadError(null);
    apiFetch<BandAutomationView>("/automation", { artistId, cache: "no-store" })
      .then((next) => { if (!cancelled) sync(next); })
      .catch(() => { if (!cancelled) setLoadError("Automation settings could not load. Every channel stays on its saved level."); });
    return () => { cancelled = true; };
  }, [artistId, initial, sync, loadAttempt]);

  const retryLoad = useCallback(() => setLoadAttempt((n) => n + 1), []);

  // A dial or pause tap, or a background refresh, must not wipe limit edits the owner has not saved yet.
  // Keep only the fields the owner edited. Untouched fields take the fresh saved values,
  // so saving later cannot overwrite someone else's newer limits.
  function applyFresh(next: BandAutomationView) {
    const edits = limitEdits.current;
    if (!edits.caps.size && !edits.confidence && !edits.quietStart && !edits.quietEnd) { sync(next); return; }
    setView(next);
    if (!edits.confidence) setConfidence(next.settings.minConfidenceScore);
    setCaps((prev) => ({
      booking_email_replies: edits.caps.has("booking_email_replies") && prev ? prev.booking_email_replies : String(next.settings.bookingEmailDailyCap),
      social_posts: edits.caps.has("social_posts") && prev ? prev.social_posts : String(next.settings.socialPostsDailyCap),
      social_replies: edits.caps.has("social_replies") && prev ? prev.social_replies : String(next.settings.socialRepliesDailyCap)
    }));
    setQuiet((prev) => ({
      start: edits.quietStart && prev ? prev.start : next.settings.quietHoursStart,
      end: edits.quietEnd && prev ? prev.end : next.settings.quietHoursEnd
    }));
  }
  const applyFreshRef = useRef(applyFresh);
  applyFreshRef.current = applyFresh;

  // "Right now" state (quiet hours, daily counts) goes stale while the page sits open.
  // Refresh when the owner comes back to the tab and every minute, keeping unsaved edits.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      apiFetch<BandAutomationView>("/automation", { artistId, cache: "no-store" })
        .then((next) => applyFreshRef.current(next))
        .catch(() => { /* keep the last good view; the next refresh tries again */ });
    };
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => { document.removeEventListener("visibilitychange", refresh); window.clearInterval(timer); };
  }, [artistId]);

  async function send(path: string, init: { method: string; json?: BandAutomationSettingsPatch }, done: string, savesLimits = false) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const next = await apiFetch<BandAutomationView>(path, { ...init, artistId });
      if (savesLimits) sync(next);
      else applyFresh(next);
      setMessage(done);
    } catch (cause) {
      // Never fake success: the saved view and the owner's edits both stay as they were.
      setError(cause instanceof Error && cause.message ? cause.message : "That change did not save. Nothing else changed.");
    } finally {
      setBusy(false);
    }
  }

  if (!view) {
    return (
      <SurfaceCard>
        <section id={CONTROLLED_AUTOMATION_ANCHOR} aria-label="Controlled Automation" className="scroll-mt-20 space-y-3" data-testid="controlled-automation">
          <span className="sb-kicker">Controlled Automation</span>
          {loadError ? (
            <div role="alert" className="flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4" data-testid="automation-load-error">
              <p className="text-sm text-amber-200">{loadError}</p>
              <button type="button" className="sb-btn-secondary min-h-11 w-full sm:w-auto" onClick={retryLoad} data-testid="automation-retry">
                <RotateCw className="h-4 w-4" aria-hidden /> Retry
              </button>
            </div>
          ) : (
            <p className="text-sm text-[var(--text-secondary)]" role="status">Loading automation settings.</p>
          )}
        </section>
      </SurfaceCard>
    );
  }

  const { settings, canEdit, recent } = view;
  const paused = settings.pausedAll;
  const state = describeAutomationState(view);
  const capsValid = caps && automationChannels.every((channel) => {
    const n = Number(caps[channel]);
    return Number.isInteger(n) && n >= AUTOMATION_DAILY_CAP_MIN && n <= AUTOMATION_DAILY_CAP_MAX;
  });
  const limitsChanged = confidence !== settings.minConfidenceScore || Boolean(caps && automationChannels.some((channel) => Number(caps[channel]) !== settings[CAP_KEY[channel]])) ||
    Boolean(quiet && (quiet.start !== settings.quietHoursStart || quiet.end !== settings.quietHoursEnd));

  return (
    <SurfaceCard>
      <section id={CONTROLLED_AUTOMATION_ANCHOR} aria-label="Controlled Automation" className="scroll-mt-20 space-y-6" data-testid="controlled-automation">
        <div className="space-y-2">
          <span className="sb-kicker">Controlled Automation</span>
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">How much Duder does on its own</h2>
          <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
            Every band starts on Approve first. Booking email and social comment replies are simulated. Only eligible social posts can publish automatically.
          </p>
        </div>

        <div
          className={[
            "flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between",
            state.top === "paused" ? "border-amber-500/30 bg-amber-500/10"
              : state.top === "auto_active" ? "border-cyan-500/25 bg-[var(--accent-muted)]"
                : "border-[var(--border)] bg-[var(--surface-0)]"
          ].join(" ")}
          data-testid="automation-kill-switch"
          data-automation-top={state.top}
        >
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              {automationTopBannerCopy(state).title}
            </p>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              {automationTopBannerCopy(state).detail}
            </p>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              The booking agent can create, confirm or release holds on your calendar. It can update existing holds
              even if you pause these channels or the owner who set Auto loses access. Use the separate kill switch in Booking Agent.
            </p>
          </div>
          {canEdit ? (
            paused ? (
              <button type="button" className="sb-btn-primary min-h-11 w-full sm:w-auto" disabled={busy}
                onClick={() => send("/automation/resume", { method: "POST" }, "Channel automation resumed.")}>
                <Play className="h-4 w-4" aria-hidden /> {busy ? "Saving..." : "Resume channels"}
              </button>
            ) : (
              <button type="button" className="sb-btn-secondary min-h-11 w-full sm:w-auto" disabled={busy}
                onClick={() => send("/automation/pause", { method: "POST" }, "Channel automation paused.")}>
                <Pause className="h-4 w-4" aria-hidden /> {busy ? "Saving..." : "Pause channels"}
              </button>
            )
          ) : null}
        </div>

        <dl className="grid grid-cols-3 gap-2 text-center" data-testid="automation-summary">
          <div className="min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-2 py-2">
            <dt className="text-xs text-[var(--text-muted)]">Auto channels</dt>
            <dd className="text-sm font-semibold tabular-nums text-[var(--text-primary)]">
              {paused ? "Paused" : `${state.autoChannels} of ${automationChannels.length}`}
            </dd>
          </div>
          <div className="min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-2 py-2">
            <dt className="text-xs text-[var(--text-muted)]">Quiet hours</dt>
            <dd className={["text-sm font-semibold", view.inQuietHours ? "text-amber-200" : "text-[var(--text-primary)]"].join(" ")}>
              {view.inQuietHours ? "Quiet hours active now" : "Not now"}
            </dd>
          </div>
          <div className="min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-2 py-2">
            <dt className="text-xs text-[var(--text-muted)]">Auto runs today</dt>
            <dd className="text-sm font-semibold tabular-nums text-[var(--text-primary)]">{state.usedToday}</dd>
          </div>
        </dl>

        <div aria-live="polite" className="space-y-2">
          {busy ? <p className="text-sm text-[var(--text-secondary)]" role="status">Saving...</p> : null}
          {message && !busy ? <p className="text-sm text-[var(--text-secondary)]">{message}</p> : null}
          {error ? (
            <div role="alert" className="flex flex-col gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 sm:flex-row sm:items-center sm:justify-between" data-testid="automation-save-error">
              <p className="min-w-0 break-words text-sm text-amber-200">{error}</p>
              <button type="button" className="sb-btn-ghost min-h-11 w-full sm:w-auto" onClick={() => setError(null)}>Dismiss</button>
            </div>
          ) : null}
        </div>

        <p className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-3 py-2.5 text-sm text-[var(--text-secondary)]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
          <span>{AUTOMATION_GUARDRAIL_COPY} Daily caps and quiet hours apply to every auto run, and each one lands in the audit log.</span>
        </p>

        <ul className="space-y-5">
          {state.channels.map((channelState) => {
            const { channel, level, cap } = channelState;
            const copy = automationChannelCopy[channel];
            return (
              <li key={channel} className="space-y-3 border-t border-[var(--border)] pt-5 first:border-t-0 first:pt-0" data-channel={channel}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="min-w-0 text-sm font-semibold text-[var(--text-primary)]">{copy.label}</h3>
                  <span data-testid={`automation-mode-${channel}`} data-state={channelState.state}>
                    <Badge variant={STATE_BADGE[channelState.state]}>{channelState.label}</Badge>
                  </span>
                </div>
                <AutomationDial
                  channel={channel}
                  value={level}
                  disabled={!canEdit || busy}
                  onChange={(next) => {
                    if (next !== level) void send("/automation", { method: "PATCH", json: { [LEVEL_KEY[channel]]: next } }, `${copy.label}: ${automationLevelCopy[next].label}.`);
                  }}
                />
                <p className="text-sm text-[var(--text-secondary)]" data-testid={`automation-explain-${channel}`}>
                  {channelState.explanation}
                </p>
                <QuotaMeter state={channelState} />
                <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                  <label className="block sm:w-40">
                    <span className="sb-label">Daily auto cap</span>
                    <input
                      className="sb-input mt-1"
                      type="number"
                      inputMode="numeric"
                      min={AUTOMATION_DAILY_CAP_MIN}
                      max={AUTOMATION_DAILY_CAP_MAX}
                      disabled={!canEdit || busy}
                      value={caps?.[channel] ?? String(cap)}
                      onChange={(event) => { limitEdits.current.caps.add(channel); setCaps((prev) => prev && { ...prev, [channel]: event.target.value }); }}
                    />
                  </label>
                </div>
              </li>
            );
          })}
        </ul>

        <div className="space-y-3 border-t border-[var(--border)] pt-5">
          <label className="block text-sm font-semibold text-[var(--text-primary)]">
            Minimum Confidence Score · {confidence}/100
            <input type="range" min={60} max={95} value={confidence} disabled={busy || !canEdit}
              className="block min-h-11 w-full accent-[var(--accent)]"
              onChange={event => { limitEdits.current.confidence = true; setConfidence(event.target.valueAsNumber); }} />
          </label>
          <p className="text-sm text-[var(--text-secondary)]">
            Duder only runs automatically at or above this score. Lower scores wait for your tap.
          </p>
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">Quiet hours</h3>
          <p className="text-sm text-[var(--text-secondary)]">
            {quietHoursLabel(settings)}. Auto runs hold for a person during this window.
            {view.inQuietHours ? " Quiet hours are on right now." : ""}
          </p>
          {canEdit && quiet ? (
            <div className="grid grid-cols-2 gap-3 sm:max-w-sm">
              <label className="block">
                <span className="sb-label">Starts</span>
                <select className="sb-select mt-1" value={quiet.start} disabled={busy}
                  onChange={(event) => { limitEdits.current.quietStart = true; setQuiet({ ...quiet, start: Number(event.target.value) }); }}>
                  {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="sb-label">Ends</span>
                <select className="sb-select mt-1" value={quiet.end} disabled={busy}
                  onChange={(event) => { limitEdits.current.quietEnd = true; setQuiet({ ...quiet, end: Number(event.target.value) }); }}>
                  {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
                </select>
              </label>
            </div>
          ) : null}
          {canEdit ? (
            <button
              type="button"
              className="sb-btn-secondary w-full sm:w-auto"
              disabled={busy || !capsValid || !limitsChanged}
              onClick={() => caps && quiet && void send("/automation", { method: "PATCH", json: limitsPatch(limitEdits.current, caps, confidence, quiet) }, "Automation limits saved.", true)}
            >
              {busy ? "Saving..." : "Save automation limits"}
            </button>
          ) : (
            <p className="text-sm text-[var(--text-muted)]">Only the band owner can change automation.</p>
          )}
          {caps && !capsValid ? (
            <p className="text-sm text-amber-200" role="alert">Use a daily cap from {AUTOMATION_DAILY_CAP_MIN} to {AUTOMATION_DAILY_CAP_MAX}.</p>
          ) : null}
        </div>

        <div className="space-y-3 border-t border-[var(--border)] pt-5">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">Recent automated actions</h3>
          {recent.length ? (
            <ul className="space-y-2" data-testid="automation-recent">
              {recent.map((row) => {
                const status = receiptStatus(row);
                return (
                  <li key={row.id} className="flex min-w-0 flex-col gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-3 py-2" data-receipt={row.action}>
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                      {actionLabel(row.action)}
                      {row.channel ? <span className="text-xs font-normal text-[var(--text-muted)]">{automationChannelCopy[row.channel].label}</span> : null}
                    </span>
                    <time dateTime={row.createdAt} className="text-xs text-[var(--text-muted)]">{timeLabel(row.createdAt)}</time>
                    {status ? (
                      <span className="flex flex-wrap" data-testid="automation-receipt-status"><Badge variant={status.variant}>{status.label}</Badge></span>
                    ) : null}
                    {row.confidenceScore != null || row.riskReasons?.length ? (
                      <div className="flex flex-wrap gap-1 text-xs">
                        {row.confidenceScore != null && <span className="rounded bg-[var(--accent-muted)] px-2 py-1">Confidence {row.confidenceScore}/100</span>}
                        {row.riskReasons?.map(reason => <span key={reason} className="rounded bg-[var(--surface-2)] px-2 py-1">{formatAutomationRiskReason(reason)}</span>)}
                      </div>
                    ) : null}
                    {row.summary ? <span className="min-w-0 break-words text-sm text-[var(--text-secondary)]">{row.summary}</span> : null}
                    <ProvenanceBadge
                      provenance={row.provenance ?? null}
                      input={{ channel: "manual", noun: "receipt" }}
                      className="mt-0"
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-[var(--text-muted)]">No automated actions yet. Anything Duder runs on its own shows up here.</p>
          )}
        </div>
      </section>
    </SurfaceCard>
  );
}

/** Small link back to the dial, for Duder, Booking, and Social. */
export function ControlledAutomationLink({ className = "" }: { className?: string }) {
  return (
    <a href={CONTROLLED_AUTOMATION_HREF} className={["sb-btn-ghost gap-2", className].join(" ")} data-testid="controlled-automation-link">
      <ShieldCheck className="h-4 w-4 text-[var(--accent)]" aria-hidden />
      Automation settings
    </a>
  );
}
