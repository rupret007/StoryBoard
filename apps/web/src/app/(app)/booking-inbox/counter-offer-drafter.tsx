"use client";

import {
  COUNTER_RECOMMENDATION_COPY, COUNTER_TIER_LABEL, formatDealFee,
  type CounterOffers, type CounterTier, type OfferCheckView
} from "@storyboard/shared";
import { Badge } from "@storyboard/ui";
import { useState } from "react";
import { scopedApiFetch } from "@/lib/api";

type ReadyCounters = Extract<CounterOffers, { status: "ready" }>;

/**
 * Safe, target and stretch counters for one offer. Choosing one prepares a draft in Approvals with only
 * that amount in it; take-home, member shares and the recommendation stay on this screen.
 */
export function CounterOfferDrafter({ check, counters, artistId, canPrepare, primary, onPrepared }: {
  check: Pick<OfferCheckView, "id" | "source" | "version">;
  counters: ReadyCounters;
  artistId: string | null;
  canPrepare: boolean;
  primary: boolean;
  onPrepared: () => void;
}) {
  const [tier, setTier] = useState<CounterTier>(counters.recommended);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { currency } = counters;
  const money = (minor: number) => formatDealFee(minor, currency);
  const chosen = counters.options.find((option) => option.tier === tier) ?? counters.options[1]!;
  const label = COUNTER_TIER_LABEL[chosen.tier];

  async function prepare() {
    setBusy(true);
    setError("");
    try {
      await scopedApiFetch(artistId)(`/offer-check/${check.source}/${encodeURIComponent(check.id)}/prepare-counter`, {
        method: "POST", json: { version: check.version, tier: chosen.tier }
      });
      onPrepared();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not prepare the counter. Refresh Booking Inbox and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details open={primary} data-testid="counter-drafter" className="rounded-md border border-[var(--border)] p-2">
      <summary className="min-h-11 cursor-pointer content-center font-medium">Counter options</summary>
      <div className="mt-1 space-y-2">
        <p className="text-[var(--text-secondary)]">
          Each keeps the band’s take-home at or above its {money(counters.floorMinor)} floor
          {counters.costsMinor ? ` after ${money(counters.costsMinor)} in estimated costs` : ""}.
        </p>
        <fieldset className="min-w-0">
          <legend className="sr-only">Counter amount</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {counters.options.map((option) => {
              const selected = option.tier === chosen.tier;
              return (
                <label
                  key={option.tier}
                  data-testid={`counter-option-${option.tier}`}
                  className={`flex min-h-11 min-w-0 cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 ${
                    selected ? "border-[var(--accent)] bg-[var(--accent-muted)]" : "border-[var(--control-border)] bg-[var(--surface-0)]"
                  }`}
                >
                  <input
                    type="radio" name={`counter-${check.source}-${check.id}`} value={option.tier} checked={selected}
                    disabled={busy} onChange={() => setTier(option.tier)} className="mt-1 accent-[var(--accent)]"
                    aria-describedby={`counter-basis-${check.source}-${check.id}-${option.tier}`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-medium">{COUNTER_TIER_LABEL[option.tier]}</span>
                      {option.tier === counters.recommended ? <Badge variant="accent">Recommended</Badge> : null}
                    </span>
                    <span className="block text-base font-semibold tabular-nums wrap-anywhere">{money(option.amountMinor)}</span>
                    <span className="block text-xs text-[var(--text-secondary)] wrap-anywhere">Take-home {money(option.takeHomeMinor)}</span>
                    <span
                      id={`counter-basis-${check.source}-${check.id}-${option.tier}`} data-testid={`counter-basis-${option.tier}`}
                      className="mt-1 block text-xs text-[var(--text-muted)] wrap-anywhere"
                    >
                      {option.basis}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <p className="text-[var(--text-secondary)]">{COUNTER_RECOMMENDATION_COPY[counters.recommendedBecause]}</p>
        {chosen.members.length ? (
          <div>
            <p className="font-medium">Take-home per member at {money(chosen.amountMinor)}</p>
            <ul aria-label="Take-home per member" className="mt-1 space-y-1">
              {chosen.members.map((member, index) => (
                <li key={index} className="flex justify-between gap-3">
                  <span className="min-w-0 wrap-anywhere">{member.name}</span>
                  <span className="shrink-0 tabular-nums">{money(member.amountMinor)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {!counters.travelKnown ? <p className="text-[var(--warning)]">Travel isn’t known, so take-home leaves it out.</p> : null}
        <p className="text-xs text-[var(--text-muted)]">The venue sees only the amount. The counter waits in Approvals as a draft; nothing is sent.</p>
        {canPrepare ? (
          <button
            type="button" className={`${primary ? "sb-btn-primary" : "sb-btn-secondary"} min-h-11 w-full sm:w-auto`}
            disabled={busy} onClick={() => void prepare()}
          >
            {busy ? "Preparing…" : `Prepare ${label.toLowerCase()} counter at ${money(chosen.amountMinor)}`}
          </button>
        ) : null}
        {error ? <p role="alert" className="text-[var(--danger)]">{error}</p> : null}
      </div>
    </details>
  );
}
