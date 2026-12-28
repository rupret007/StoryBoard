"use client";

import { bandShortDayLabel, type AskStoryBoardAnswer, type MarketPitchDesk } from "@storyboard/shared";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";

const BUCKET_LABEL = {
  follow_up_due: "Follow-up due",
  ready_for_review: "Ready to review",
  awaiting_reply: "Awaiting a reply",
  needs_research: "Needs info",
  blocked: "Needs a check"
} as const;
// A venue that answered or booked the band is not "blocked".
const SETTLED_LABEL: Partial<Record<MarketPitchDesk["venues"][number]["evidenceKind"], string>> = {
  reply: "Replied", hold: "On hold", confirmed_booking: "Booked"
};

type PitchList = NonNullable<AskStoryBoardAnswer["marketPitch"]> & { brief: string };

export function MarketPitchDeskCard({ artistId, answer }: { artistId: string; answer?: PitchList }) {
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
  desk: MarketPitchDesk | PitchList | null;
  error: string | null;
  copied: boolean;
  onCopy: () => void;
}) {
  const city = desk && "city" in desk ? desk.city : null;
  const sender = desk?.venues.find(venue => venue.sender)?.sender;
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
              const draft = venue.bucket === "ready_for_review" && venue.evidenceKind === "gmail_draft";
              const newPitch = venue.bucket === "ready_for_review" && venue.evidenceKind === "qualified_prospect";
              return (
                <li key={venue.recordId} className="space-y-2 pb-3" data-testid={`market-pitch-${venue.recordId}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <a className="inline-flex min-h-11 items-center font-semibold text-[var(--accent)] underline" href={venue.href}>{venue.venueName}</a>
                    <span className="text-sm text-[var(--text-secondary)]">{(venue.bucket === "blocked" && SETTLED_LABEL[venue.evidenceKind]) || BUCKET_LABEL[venue.bucket]}</span>
                  </div>
                  <p className="font-medium">{draft ? "Check Gmail’s Sent folder for this pitch before you decide whether to send it."
                    : newPitch ? "Decide whether to draft a pitch for the band to review." : venue.action}</p>
                  <p className="text-sm text-[var(--text-secondary)]">{draft
                    ? `I found a Gmail draft${venue.evidenceDate ? " from " + bandShortDayLabel(venue.evidenceDate) : ""}.`
                    : venue.reason}</p>
                  {(venue.stale || (!draft && venue.evidenceDate)) && <p className="text-sm text-[var(--text-muted)]">
                    {!draft && venue.evidenceDate && `Last update ${bandShortDayLabel(venue.evidenceDate)}. `}
                    {venue.stale && "This information may be out of date."}
                  </p>}
                </li>
              );
            })}
          </ol>
        ) : <p className="text-sm">{desk.state === "unlinked_member"
          ? "Ask a band owner to link your account to the lineup before checking venues."
          : desk.state === "no_market" ? "Choose a city in Local booking pushes to see venues here."
          : "No venues are saved for this market. Check the city and dates in Local booking pushes."}</p>}
        {/* One sender covers the whole list, so say it once. */}
        {sender && <p className="text-sm text-[var(--text-muted)]">{sender === "Disconnected" ? "Gmail is disconnected." : `Pitches go out from ${sender}.`}</p>}
        {desk.incomplete && <p className="text-sm">Only part of the venue list is shown.</p>}
        <details className="text-sm text-[var(--text-secondary)]">
          <summary className="min-h-11 cursor-pointer content-center">What I checked</summary>
          <p>{desk.stateDetail}</p>
        </details>
      </>}
    </section>
  );
}
