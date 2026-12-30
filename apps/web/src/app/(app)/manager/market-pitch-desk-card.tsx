"use client";

import { bandShortDayLabel, type AskStoryBoardAnswer, type MarketPitchAction, type MarketPitchDesk } from "@storyboard/shared";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";

const BUCKET_LABEL = {
  follow_up_due: "Follow-up due",
  ready_for_review: "Ready to review",
  awaiting_reply: "Awaiting a reply",
  needs_research: "Needs research",
  blocked: "Blocked"
} as const;

type PitchList = NonNullable<AskStoryBoardAnswer["marketPitch"]> & { brief: string };

export function venueCopy(venue: MarketPitchAction, home = false) {
  const date = venue.evidenceDate ? bandShortDayLabel(venue.evidenceDate) : null;
  if (venue.bucket === "ready_for_review" && venue.evidenceKind === "gmail_draft") {
    return {
      reason: `I found a Gmail draft${date ? " from " + date : ""}.`,
      action: "Check Gmail’s Sent folder for this pitch before you decide whether to send it."
    };
  }
  if (venue.bucket === "ready_for_review" && venue.evidenceKind === "qualified_prospect") {
    return {
      reason: home ? venue.reason : "I found a booking email address.",
      action: home ? "Decide whether to draft a pitch for the band to review." : "Check the address, then decide whether to draft a pitch.",
      update: date
    };
  }
  if (!home && (venue.evidenceKind === "provider_send" || venue.evidenceKind === "manual_report") &&
      (venue.bucket === "follow_up_due" || venue.bucket === "awaiting_reply")) {
    const reported = venue.evidenceKind === "manual_report";
    const sent = reported ? "A bandmate reported sending a pitch" : "The pitch was sent";
    const reason = `${sent}${date ? " on " + date : ""}.`;
    if (venue.bucket === "follow_up_due") {
      return {
        reason,
        action: reported ? venue.action : "Check the original mailbox for a reply, then decide whether to follow up."
      };
    }
    // Older answers include the follow-up date only in the original explanation.
    if (venue.followUpDueOn !== undefined) {
      const timing = venue.followUpDueOn ? `Wait until ${bandShortDayLabel(venue.followUpDueOn)}.` : "No follow-up date is set.";
      return { reason, action: `${timing} Check the original mailbox before following up.` };
    }
  }
  return { reason: venue.reason, action: venue.action, update: date };
}

export function MarketPitchDeskCard({ artistId, answer, home }: { artistId: string; answer?: PitchList; home?: boolean }) {
  const [loaded, setLoaded] = useState<MarketPitchDesk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const desk = answer ?? loaded;

  useEffect(() => {
    if (answer) return;
    const controller = new AbortController();
    let active = true;
    setLoaded(null);
    setError(null);
    setCopied(false);
    scopedApiFetch(artistId)<MarketPitchDesk>("/manager/market-pitch-desk", { signal: controller.signal })
      .then((value) => { if (active) setLoaded(value); })
      .catch((failure: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : "The market list could not be loaded.");
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [artistId, answer]);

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
      home={home ?? false}
      error={error}
      copied={copied}
      onCopy={() => { void copy(); }}
    />
  );
}

export function MarketPitchDeskView({
  desk,
  home = false,
  error,
  copied,
  onCopy
}: {
  desk: MarketPitchDesk | PitchList | null;
  home?: boolean;
  error: string | null;
  copied: boolean;
  onCopy: () => void;
}) {
  const city = desk && "city" in desk ? desk.city : null;
  return (
    <section className="min-w-0 space-y-3 wrap-anywhere" aria-labelledby="market-pitch-heading" data-testid="market-pitch-desk">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="market-pitch-heading" className="text-lg font-semibold">{city ? `Venues in ${city}` : "Market pitch"}</h2>
        <button type="button" className="sb-btn-ghost" disabled={!desk?.brief} onClick={onCopy}>
          {copied ? "Copied" : "Copy brief"}
        </button>
      </div>
      {error ? <p className="text-sm text-[var(--danger)]" role="alert">{error}</p> : null}
      {!desk && !error ? <p className="text-sm text-[var(--text-secondary)]">Checking recorded rooms for this band.</p> : null}
      {desk && <>
        {desk.venues.length ? (
          <ol className="divide-y divide-[var(--border)]">
            {desk.venues.map(venue => {
              const { reason, action, update } = venueCopy(venue, home);
              return (
                <li key={venue.recordId} className="space-y-2 pb-3" data-testid={`market-pitch-${venue.recordId}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <a className="inline-flex min-h-11 items-center font-semibold text-[var(--accent)] underline" href={venue.href}>{venue.venueName}</a>
                    <span className="text-sm text-[var(--text-secondary)]">{BUCKET_LABEL[venue.bucket]}</span>
                  </div>
                  <p className="text-sm text-[var(--text-secondary)]">{reason}</p>
                  <p className="font-medium">{action}</p>
                  {(venue.sender || venue.stale || update) && <p className="text-sm text-[var(--text-muted)]">
                    {update && `Last update ${update}. `}
                    {venue.stale && "This information may be out of date. "}
                    {venue.sender === "Disconnected" ? "Gmail is disconnected." : venue.sender && `From ${venue.sender}`}
                  </p>}
                </li>
              );
            })}
          </ol>
        ) : <p className="text-sm">{desk.state === "unlinked_member"
          ? "Ask a band owner to link your account to the lineup before checking venues."
          : desk.state === "no_market" ? "Choose a city in Local booking pushes to see venues here."
          : "No venues are saved for this market. Check the city and dates in Local booking pushes."}</p>}
        {desk.incomplete && <p className="text-sm">Only part of the venue list is shown.</p>}
        <details className="text-sm text-[var(--text-secondary)]">
          <summary className="min-h-11 cursor-pointer content-center">What I checked</summary>
          <p>{desk.stateDetail}</p>
        </details>
      </>}
    </section>
  );
}
