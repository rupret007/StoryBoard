"use client";

import type { MarketPitchDesk } from "@storyboard/shared";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";

const BUCKET_LABEL = {
  follow_up_due: "Follow-up due",
  ready_for_review: "Ready for human review",
  awaiting_reply: "Awaiting a reply",
  needs_research: "Needs research",
  blocked: "Blocked"
} as const;

export function MarketPitchDeskCard({ artistId }: { artistId: string }) {
  const [desk, setDesk] = useState<MarketPitchDesk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setDesk(null);
    setError(null);
    setCopied(false);
    scopedApiFetch(artistId)<MarketPitchDesk>("/manager/market-pitch-desk", { signal: controller.signal })
      .then((value) => { if (active) setDesk(value); })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : "The market list could not be loaded.");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [artistId]);

  async function copy() {
    if (!desk?.brief) return;
    try {
      await navigator.clipboard.writeText(desk.brief);
      setCopied(true);
    } catch {
      setError("The brief could not be copied on this device.");
    }
  }

  return (
    <MarketPitchDeskView
      desk={desk}
      error={error}
      copied={copied}
      onCopy={() => { void copy(); }}
    />
  );
}

export function MarketPitchDeskView({
  desk,
  error,
  copied,
  onCopy
}: {
  desk: MarketPitchDesk | null;
  error: string | null;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <section className="sb-card space-y-4 p-4 sm:p-5" aria-labelledby="market-pitch-heading" data-testid="market-pitch-desk">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="market-pitch-heading" className="text-lg font-semibold">Market pitch</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">Who can be pitched in this market, who needs a follow-up, and what is blocking the rest. Recorded facts only.</p>
        </div>
        <button type="button" className="sb-btn-secondary min-h-11" disabled={!desk?.brief} onClick={onCopy}>
          {copied ? "Copied" : "Copy brief"}
        </button>
      </div>
      {error ? <p className="text-sm text-[var(--danger)]" role="alert">{error}</p> : null}
      {!desk && !error ? <p className="text-sm text-[var(--text-secondary)]">Checking recorded rooms for this band.</p> : null}
      {desk ? (
        <div className="space-y-4">
          <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{desk.stateDetail}</p>
          {desk.venues.length ? (
            <ol className="space-y-3">
              {desk.venues.map((venue) => (
                <li key={venue.recordId} className="rounded-xl border border-[var(--border)] bg-[var(--surface-0)] p-3" data-testid={`market-pitch-${venue.recordId}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <a className="inline-flex min-h-11 items-center break-words text-[var(--accent)] underline" href={venue.href}>{venue.venueName}</a>
                    <span className="text-xs font-medium text-[var(--text-secondary)]">{BUCKET_LABEL[venue.bucket]}</span>
                  </div>
                  <p className="mt-1 text-sm text-[var(--text-primary)] [overflow-wrap:anywhere]">{venue.action}</p>
                  <p className="mt-1 text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">{venue.reason}</p>
                  <p className="mt-2 text-xs text-[var(--text-muted)] [overflow-wrap:anywhere]">
                    Evidence {venue.evidenceDate ?? "has no date"}{venue.stale ? " (stale)" : ""}.
                    {venue.sender ? ` Sender: ${venue.sender}.` : ""}
                  </p>
                </li>
              ))}
            </ol>
          ) : null}
          <p className="text-xs text-[var(--text-muted)]">Open a record to review a draft or record what you found. This list does not send, and it does not call a model.</p>
        </div>
      ) : null}
    </section>
  );
}
