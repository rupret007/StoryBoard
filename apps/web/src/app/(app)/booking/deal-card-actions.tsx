"use client";

import { useEffect, useRef, useState } from "react";
import { bookingActionLink, formatDealSummaryCopyText, type DealSummaryCopyInput } from "@/lib/booking-deal-copy";

type CopyState = { mode: "copied" | "manual"; text: string };

/** Copy, next workspace, and Grok review for one deal card. Nothing is sent. */
export function DealCardActions({
  opportunity,
  artistId,
  canManage
}: {
  opportunity: DealSummaryCopyInput & { id: string; stage: string; approvals?: { id: string }[] | null };
  artistId: string | null;
  canManage: boolean;
}) {
  const [copy, setCopy] = useState<CopyState | null>(null);
  const artistRef = useRef(artistId);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  artistRef.current = artistId;
  const next = opportunity.stage === "offer" && opportunity.campaignRecipients?.[0]
    ? { href: "/booking?tab=replies", label: "Check for replies" }
    : bookingActionLink(opportunity, canManage);

  function clearCopyTimer() {
    if (copyTimer.current != null) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (copyTimer.current != null) {
        clearTimeout(copyTimer.current);
        copyTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setCopy(null);
    clearCopyTimer();
  }, [artistId]);

  async function copyDeal() {
    clearCopyTimer();
    const text = formatDealSummaryCopyText(opportunity, { canManage, now: new Date() });
    const requestedArtist = artistRef.current;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
      if (!mounted.current || artistRef.current !== requestedArtist) return;
      setCopy({ mode: "copied", text });
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null;
        if (mounted.current) setCopy((current) => current?.mode === "copied" ? null : current);
      }, 2500);
    } catch {
      if (!mounted.current || artistRef.current !== requestedArtist) return;
      setCopy({ mode: "manual", text });
    }
  }

  return <>
    <button type="button" className="sb-btn-secondary min-h-11 max-w-full min-w-0 whitespace-normal" data-testid={`copy-deal-summary-${opportunity.id}`} onClick={() => void copyDeal()}>
      Copy deal summary
    </button>
    {copy?.mode === "copied" ? <span role="status" data-testid={`copy-deal-summary-status-${opportunity.id}`} className="inline-flex min-h-11 items-center rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] px-3 text-sm font-medium text-[var(--text-secondary)]">Copied</span> : null}
    {copy?.mode === "manual" ? <div className="min-w-0 max-w-full" data-testid={`copy-deal-fallback-wrap-${opportunity.id}`}>
      <p role="status" className="text-xs text-[var(--text-muted)]">Select and copy the deal summary. Nothing was sent.</p>
      <textarea aria-label="Deal summary" data-testid={`copy-deal-fallback-${opportunity.id}`} className="sb-input box-border mt-1.5 min-h-11 w-full min-w-0 max-w-full" readOnly value={copy.text} rows={6} />
      <button type="button" className="sb-btn-secondary mt-2 min-h-11 max-w-full whitespace-normal" data-testid={`copy-deal-dismiss-${opportunity.id}`} onClick={() => { clearCopyTimer(); setCopy(null); }}>Dismiss</button>
    </div> : null}
    {!next.href.startsWith("/booking?opportunity=") ? <a className="inline-flex min-h-11 max-w-full items-center text-sm font-medium text-[var(--accent)]" data-testid={`booking-open-next-${opportunity.id}`} href={next.href}>
      {next.label}
    </a> : null}
    {opportunity.approvals?.[0] ? <a className="inline-flex min-h-11 max-w-full items-center text-sm font-medium text-[var(--accent)]" data-testid={`booking-review-result-${opportunity.id}`} href={`/approvals#approval-${encodeURIComponent(opportunity.approvals[0].id)}`}>
      Review Grok Bot result
    </a> : null}
  </>;
}
