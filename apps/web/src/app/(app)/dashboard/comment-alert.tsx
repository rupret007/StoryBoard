"use client";

import type { CommentAlerts } from "@storyboard/shared";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";

/** A read-only projection of open local drafts. No push, tracking or provider calls. */
export function CommentAlert({ artistId, artistName, initial }: { artistId: string; artistName?: string; initial: CommentAlerts | null }) {
  const [alerts, setAlerts] = useState<CommentAlerts | null>(initial);
  const [selected, setSelected] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(!initial);
  useEffect(() => {
    let controller: AbortController | undefined;
    function refresh() {
      if (document.visibilityState === "hidden") return;
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      scopedApiFetch(artistId)<CommentAlerts>("/manager/social-inbox/comment-alerts", {
        cache: "no-store", signal
      }).then((value) => {
        if (signal.aborted) return;
        setUnavailable(value.artistId !== artistId);
        setAlerts(value.artistId === artistId ? value : null);
      }).catch(() => {
        if (!signal.aborted) setUnavailable(true);
      });
    }
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller?.abort();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [artistId]);

  if (unavailable || (alerts?.truncated && !alerts.reviews.length)) {
    return <a className="sb-btn-ghost" href="/social?tab=inbox">Check Social inbox for replies</a>;
  }
  if (!alerts || alerts.artistId !== artistId || !alerts.reviews.length) return null;
  const index = Math.max(0, alerts.reviews.findIndex((row) => row.draftId === selected));
  const first = alerts.reviews[index];
  if (!first) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-3" data-testid="comment-alert">
      <div className="min-w-0">
        <span className="sb-kicker">Social inbox</span>
        <p aria-live="polite" className="text-sm font-semibold text-[var(--text-primary)]">
          {alerts.reviews.length === 1 && !alerts.truncated ? `${artistName ? `${artistName} · ` : ""}${first.platform} reply to review` : `${artistName ? `${artistName} · ` : ""}${first.platform} · ${index + 1} of ${alerts.reviews.length}${alerts.truncated ? "+" : ""}`}
        </p>
        <p className="text-xs text-[var(--text-secondary)]">Account unverified.</p>
      </div>
      <div className="flex flex-wrap gap-1">
        {alerts.reviews.length > 1 ? (
          <button type="button" className="sb-btn-ghost" onClick={() => setSelected(alerts.reviews[(index + 1) % alerts.reviews.length]?.draftId ?? null)}>
            Next reply
          </button>
        ) : null}
        <a className="sb-btn-secondary" href={`/social/review/${encodeURIComponent(first.draftId)}`}>Review reply</a>
      </div>
    </div>
  );
}
