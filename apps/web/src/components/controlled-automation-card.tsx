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
  type AutomationChannel,
  type AutomationLevel,
  type BandAutomationSettings,
  type BandAutomationSettingsPatch,
  type BandAutomationView
} from "@storyboard/shared";
import { Pause, Play, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
    case "automation.booking_reply.auto_sent": return "Auto reply sent";
    case "automation.social_post.auto_published": return "Auto post";
    case "automation.social_reply.auto_sent": return "Auto social reply";
    case "automation.held": return "Held for a person";
    case "automation.paused": return "Paused";
    case "automation.resumed": return "Resumed";
    default: return "Settings changed";
  }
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

  const sync = useCallback((next: BandAutomationView) => {
    setView(next);
    setConfidence(next.settings.minConfidenceScore);
    setCaps({
      booking_email_replies: String(next.settings.bookingEmailDailyCap),
      social_posts: String(next.settings.socialPostsDailyCap),
      social_replies: String(next.settings.socialRepliesDailyCap)
    });
    setQuiet({ start: next.settings.quietHoursStart, end: next.settings.quietHoursEnd });
  }, []);

  useEffect(() => {
    if (initial) {
      sync(initial);
      return;
    }
    let cancelled = false;
    apiFetch<BandAutomationView>("/automation", { artistId, cache: "no-store" })
      .then((next) => { if (!cancelled) sync(next); })
      .catch(() => { if (!cancelled) setError("Automation settings could not load. Every channel stays on its saved level."); });
    return () => { cancelled = true; };
  }, [artistId, initial, sync]);

  async function send(path: string, init: { method: string; json?: BandAutomationSettingsPatch }, done: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      sync(await apiFetch<BandAutomationView>(path, { ...init, artistId }));
      setMessage(done);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "That change did not save. Nothing else changed.");
    } finally {
      setBusy(false);
    }
  }

  if (!view) {
    return (
      <SurfaceCard>
        <section id={CONTROLLED_AUTOMATION_ANCHOR} aria-label="Controlled Automation" className="scroll-mt-20">
          <span className="sb-kicker">Controlled Automation</span>
          <p className="mt-2 text-sm text-[var(--text-secondary)]" role={error ? "alert" : "status"}>
            {error ?? "Loading automation settings."}
          </p>
        </section>
      </SurfaceCard>
    );
  }

  const { settings, canEdit, today, recent } = view;
  const paused = settings.pausedAll;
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
            Set each channel to Draft only, Approve first, or Auto within rules. Every band starts on Approve first.
          </p>
        </div>

        <div
          className={[
            "flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between",
            paused ? "border-amber-500/30 bg-amber-500/10" : "border-[var(--border)] bg-[var(--surface-0)]"
          ].join(" ")}
          data-testid="automation-kill-switch"
        >
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[var(--text-primary)]">
              {paused ? "Automation paused" : "Automation running inside your rules"}
            </p>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              {paused
                ? "Nothing runs on its own. Items wait in Approvals until you resume."
                : "Pause stops every auto run on every channel right away."}
            </p>
          </div>
          {canEdit ? (
            paused ? (
              <button type="button" className="sb-btn-primary w-full sm:w-auto" disabled={busy}
                onClick={() => send("/automation/resume", { method: "POST" }, "Automation resumed.")}>
                <Play className="h-4 w-4" aria-hidden /> Resume automation
              </button>
            ) : (
              <button type="button" className="sb-btn-secondary w-full sm:w-auto" disabled={busy}
                onClick={() => send("/automation/pause", { method: "POST" }, "All automation paused.")}>
                <Pause className="h-4 w-4" aria-hidden /> Pause all automation
              </button>
            )
          ) : null}
        </div>

        <p className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-3 py-2.5 text-sm text-[var(--text-secondary)]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
          <span>{AUTOMATION_GUARDRAIL_COPY} Daily caps and quiet hours apply to every auto run, and each one lands in the audit log.</span>
        </p>

        <ul className="space-y-5">
          {automationChannels.map((channel) => {
            const level = settings[LEVEL_KEY[channel]];
            const cap = settings[CAP_KEY[channel]];
            const copy = automationChannelCopy[channel];
            return (
              <li key={channel} className="space-y-3 border-t border-[var(--border)] pt-5 first:border-t-0 first:pt-0" data-channel={channel}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">{copy.label}</h3>
                  <Badge variant={level === "AUTO_WITHIN_RULES" ? (paused ? "warning" : "accent") : "neutral"}>
                    {level === "AUTO_WITHIN_RULES" && paused ? "Paused" : automationLevelCopy[level].label}
                  </Badge>
                </div>
                <AutomationDial
                  channel={channel}
                  value={level}
                  disabled={!canEdit || busy}
                  onChange={(next) => {
                    if (next !== level) void send("/automation", { method: "PATCH", json: { [LEVEL_KEY[channel]]: next } }, `${copy.label}: ${automationLevelCopy[next].label}.`);
                  }}
                />
                <p className="text-sm text-[var(--text-secondary)]">
                  {automationLevelCopy[level].summary}
                  {level === "AUTO_WITHIN_RULES" ? ` Routine here means: ${copy.routine.toLowerCase()}` : ""}
                </p>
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
                      onChange={(event) => setCaps((prev) => prev && { ...prev, [channel]: event.target.value })}
                    />
                  </label>
                  <p className="text-sm tabular-nums text-[var(--text-secondary)]" data-testid={`automation-usage-${channel}`}>
                    Today: {today[channel]} of {cap} auto runs
                  </p>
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
              onChange={event => setConfidence(event.target.valueAsNumber)} />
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
                  onChange={(event) => setQuiet({ ...quiet, start: Number(event.target.value) })}>
                  {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="sb-label">Ends</span>
                <select className="sb-select mt-1" value={quiet.end} disabled={busy}
                  onChange={(event) => setQuiet({ ...quiet, end: Number(event.target.value) })}>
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
              onClick={() => caps && quiet && send("/automation", { method: "PATCH", json: {
                bookingEmailDailyCap: Number(caps.booking_email_replies),
                socialPostsDailyCap: Number(caps.social_posts),
                socialRepliesDailyCap: Number(caps.social_replies),
                minConfidenceScore: confidence,
                quietHoursStart: quiet.start,
                quietHoursEnd: quiet.end
              } }, "Automation limits saved.")}
            >
              Save automation limits
            </button>
          ) : (
            <p className="text-sm text-[var(--text-muted)]">Only the band owner can change automation.</p>
          )}
          {caps && !capsValid ? (
            <p className="text-sm text-amber-200" role="alert">Use a daily cap from {AUTOMATION_DAILY_CAP_MIN} to {AUTOMATION_DAILY_CAP_MAX}.</p>
          ) : null}
        </div>

        <div aria-live="polite" className="space-y-1">
          {message ? <p className="text-sm text-[var(--text-secondary)]">{message}</p> : null}
          {error ? <p className="text-sm text-amber-200" role="alert">{error}</p> : null}
        </div>

        <div className="space-y-3 border-t border-[var(--border)] pt-5">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">Recent automated actions</h3>
          {recent.length ? (
            <ul className="space-y-2" data-testid="automation-recent">
              {recent.map((row) => (
                <li key={row.id} className="flex flex-col gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] px-3 py-2">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                    {actionLabel(row.action)}
                    {row.channel ? <span className="text-xs font-normal text-[var(--text-muted)]">{automationChannelCopy[row.channel].label}</span> : null}
                  </span>
                  <div className="flex flex-wrap gap-1 text-xs">
                    {row.confidenceScore != null && <span className="rounded bg-[var(--accent-muted)] px-2 py-1">Confidence {row.confidenceScore}/100</span>}
                    {row.riskReasons?.map(reason => <span key={reason} className="rounded bg-[var(--surface-2)] px-2 py-1">{reason.replaceAll("_", " ")}</span>)}
                  </div>
                  {row.summary ? <span className="min-w-0 break-words text-sm text-[var(--text-secondary)]">{row.summary}</span> : null}
                  <time dateTime={row.createdAt} className="text-xs text-[var(--text-muted)]">{timeLabel(row.createdAt)}</time>
                </li>
              ))}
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
