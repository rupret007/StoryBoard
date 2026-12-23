"use client";

import type { SocialStatusPanel } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";

const LIST_CAP = 5;

export function SocialStatusLinkCard({ artistId }: { artistId: string }) {
  const [panel, setPanel] = useState<SocialStatusPanel | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    scopedApiFetch(artistId)<SocialStatusPanel>("/manager/social-status", { signal: controller.signal })
      .then((value) => { if (active) setPanel(value); })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : "Social status could not be loaded.");
      });
    return () => { active = false; controller.abort(); };
  }, [artistId]);

  return (
    <section className="min-w-0" aria-labelledby="social-status-heading" data-testid="social-status">
      <SurfaceCard className="space-y-3">
        <h2 id="social-status-heading" className="text-lg font-semibold">Social status</h2>
        {error ? <p className="text-sm text-[var(--danger)]" role="alert">{error}</p> : null}
        <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{panel?.scheduleNote ?? "Checking recorded posts for this band."}</p>
        {panel?.truncated ? <p className="text-sm">Only the 100 most recently updated posts are shown.</p> : null}
        <a className="inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline" href="/social?tab=analytics">Open Social</a>
      </SurfaceCard>
    </section>
  );
}

export function SocialStatusCard({ artistId }: { artistId: string }) {
  const [panel, setPanel] = useState<SocialStatusPanel | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setPanel(null);
    setError(null);
    scopedApiFetch(artistId)<SocialStatusPanel>("/manager/social-status", { signal: controller.signal })
      .then((value) => { if (active) setPanel(value); })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : "Social status could not be loaded.");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [artistId]);

  return <SocialStatusView panel={panel} error={error} />;
}

export function SocialStatusView({
  panel,
  error
}: {
  panel: SocialStatusPanel | null;
  error: string | null;
}) {
  const daysDark = panel?.daysDark;
  const approvals = panel?.pendingApprovals.items.slice(0, LIST_CAP) ?? [];
  const kits = panel?.promotionKit.items.slice(0, LIST_CAP) ?? [];
  const stuck = panel?.stuckReceipts.items.slice(0, LIST_CAP) ?? [];
  const savedReferences = panel?.savedReferences?.items.slice(0, LIST_CAP) ?? [];

  return (
    <section className="min-w-0" aria-labelledby="social-status-heading" data-testid="social-status">
      <SurfaceCard className="space-y-4">
        <div className="min-w-0">
          <h2 id="social-status-heading" className="text-lg font-semibold">Social status</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">Last public post, approvals waiting, stuck receipts, and promotion kits due in the next 14 days. Recorded facts only.</p>
        </div>
        {error ? <p className="text-sm text-[var(--danger)]" role="alert">{error}</p> : null}
        {!panel && !error ? <p className="text-sm text-[var(--text-secondary)]">Checking recorded posts for this band.</p> : null}
        {panel ? (
          <div className="space-y-4">
            {panel.empty ? <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{panel.emptyDetail}</p> : null}
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0 rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface-0)] p-3" data-testid="social-status-days-dark">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">Days dark</p>
                <p className="mt-2 text-3xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)]">{daysDark === null || daysDark === undefined ? "-" : String(daysDark)}</p>
                <p className="mt-2 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                  {panel.lastConfirmedPost
                    ? `${panel.lastConfirmedPost.dateLabel}. ${panel.lastConfirmedPost.platform}.`
                    : "No confirmed public post is recorded."}
                </p>
              </div>
              <div className="min-w-0 rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface-0)] p-3" data-testid="social-status-approvals">
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">Approvals waiting</p>
                <p className="mt-2 text-3xl font-semibold tabular-nums tracking-tight text-[var(--text-primary)]">{String(panel.pendingApprovals.count)}</p>
                <a className="mt-2 inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline" href={panel.pendingApprovals.href}>Open approvals</a>
              </div>
            </div>
            {panel.lastConfirmedPost ? (
              <p className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]" data-testid="social-status-last-post">
                Last confirmed public post: {panel.lastConfirmedPost.label}.{" "}
                <a className="inline-flex min-h-11 items-center text-[var(--accent)] underline" href={panel.lastConfirmedPost.href}>Open social</a>
              </p>
            ) : (
              <p className="text-sm text-[var(--text-primary)]" data-testid="social-status-last-post">
                <a className="inline-flex min-h-11 items-center text-[var(--accent)] underline" href="/social">Open social</a>
              </p>
            )}
            {panel.stuckReceipts.count > 0 ? (
              <div role="status" data-testid="social-status-stuck">
                <Badge variant="warning">{`${panel.stuckReceipts.count} stuck ${panel.stuckReceipts.count === 1 ? "receipt" : "receipts"}`}</Badge>
                <ul className="mt-2 space-y-2">
                  {stuck.map((item) => (
                    <li key={item.id} className="text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.summary}</li>
                  ))}
                </ul>
                <a className="inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline" href={panel.stuckReceipts.href}>Review receipts</a>
              </div>
            ) : null}
            {panel.youtubeReleases?.items.length ? (
              <div data-testid="social-status-youtube">
                <p className="text-sm font-semibold text-[var(--text-primary)]">YouTube, as last checked</p>
                <ul className="mt-2 space-y-2">
                  {panel.youtubeReleases.items.map((item) => (
                    <li key={item.id} className="min-w-0 text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.summary}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {approvals.length ? (
              <ul className="space-y-2">
                {approvals.map((item) => (
                  <li key={item.id} className="min-w-0" data-testid={`social-status-approval-${item.id}`}>
                    <a className="inline-flex min-h-11 items-center break-words text-sm text-[var(--accent)] underline [overflow-wrap:anywhere]" href={item.href}>{item.title}</a>
                    <p className="text-xs text-[var(--text-muted)]">{item.status === "proposed" ? "Proposed" : "Pending"}</p>
                  </li>
                ))}
              </ul>
            ) : null}
            {panel.pendingApprovals.count > LIST_CAP ? (
              <a className="inline-flex min-h-11 items-center text-sm text-[var(--accent)] underline" href={panel.pendingApprovals.href}>Open approvals for the rest</a>
            ) : null}
            {kits.length ? (
              <div data-testid="social-status-kit">
                <p className="text-sm font-semibold text-[var(--text-primary)]">Promotion kit due in 14 days</p>
                <ul className="mt-2 space-y-2">
                  {kits.map((item) => (
                    <li key={item.id} className="min-w-0">
                      <a className="inline-flex min-h-11 items-center break-words text-sm text-[var(--accent)] underline [overflow-wrap:anywhere]" href={item.href}>{item.title}</a>
                      <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                        {item.dateLabel} · {item.timeZone}{item.eventTitle ? ` · ${item.eventTitle}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {savedReferences.length ? (
              <div data-testid="social-status-saved-references">
                <p className="text-sm font-semibold text-[var(--text-primary)]">Saved references awaiting verification</p>
                <ul className="mt-2 space-y-2">
                  {savedReferences.map((item) => (
                    <li key={item.id} className="min-w-0 text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.summary}</li>
                  ))}
                </ul>
                {panel.savedReferences.count > LIST_CAP ? <p>Showing {LIST_CAP} of {panel.savedReferences.count} references.</p> : null}
              </div>
            ) : null}
            {panel.truncated ? (
              <p className="text-xs text-[var(--text-muted)] [overflow-wrap:anywhere]" data-testid="social-status-truncated">Showing the 100 most recently updated posts. Older posts are not included.</p>
            ) : null}
            <p className="text-xs text-[var(--text-muted)] [overflow-wrap:anywhere]">{panel.scheduleNote} This card does not post.</p>
          </div>
        ) : null}
      </SurfaceCard>
    </section>
  );
}
