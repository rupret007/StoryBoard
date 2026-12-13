"use client";

import {
  OFFER_QUESTIONS, SHOW_FORECAST_COPY, formatDealFee,
  type OfferCheckView, type OfferEvaluation, type ShowForecast, type ShowForecastRange
} from "@storyboard/shared";
import { Badge } from "@storyboard/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { scopedApiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";

const verdictLabel: Record<OfferEvaluation["verdict"], string> = {
  strong: "Strong", fair: "Fair", below_floor: "Below floor", unclear: "Unclear"
};

const dealLabel: Record<OfferEvaluation["dealKind"], string> = {
  guarantee: "Flat fee", door_split: "Door split", guarantee_vs_door: "Guarantee versus door",
  guarantee_plus_door: "Guarantee plus door", guarantee_plus_bonus: "Guarantee plus bonus", unclear: ""
};

function range(value: { lowMinor: number; highMinor: number }, currency: string) {
  const low = formatDealFee(value.lowMinor, currency);
  return value.lowMinor === value.highMinor ? low : `${low}–${formatDealFee(value.highMinor, currency)}`;
}

/** Always three points, even when they are equal. A forecast is never shown as one number. */
function forecastPoints(range: ShowForecastRange, format: (value: number) => string) {
  return `${format(range.low)} / ${format(range.likely)} / ${format(range.high)}`;
}

const pastShows = (n: number) => `${n} past ${n === 1 ? "show" : "shows"}`;

/** Internal read-only show forecast. Band members only; never part of a draft. */
export function ShowForecastBlock({ forecast }: { forecast: ShowForecast }) {
  if (forecast.status === "not_enough") {
    return (
      <div data-testid="show-forecast" className="space-y-1 rounded-md border border-[var(--border)] p-2">
        <p className="font-medium">{SHOW_FORECAST_COPY.heading}</p>
        <p className="text-[var(--text-secondary)]">
          {forecast.message}. {forecast.comparables} comparable {forecast.comparables === 1 ? "show" : "shows"} so far; {forecast.minimum} needed.
        </p>
      </div>
    );
  }
  const currency = forecast.currency;
  return (
    <div data-testid="show-forecast" className="space-y-1 rounded-md border border-[var(--border)] p-2">
      <p className="font-medium">{SHOW_FORECAST_COPY.heading} <span className="font-normal text-[var(--text-secondary)]">({SHOW_FORECAST_COPY.scale})</span></p>
      {forecast.draw ? (
        <p>{SHOW_FORECAST_COPY.draw}: {forecastPoints(forecast.draw, String)} tickets, from {pastShows(forecast.draw.n)}</p>
      ) : null}
      {forecast.bandNet && currency ? (
        <p>{SHOW_FORECAST_COPY.bandNet}: {forecastPoints(forecast.bandNet, (value) => formatDealFee(value, currency))}, from {pastShows(forecast.bandNet.n)}</p>
      ) : null}
      <details className="text-[var(--text-secondary)]">
        <summary className="min-h-11 cursor-pointer content-center font-medium">Which past shows</summary>
        <ul className="mt-1 space-y-1">
          {forecast.comparables.map((row, index) => (
            <li key={index}>{row.when} · {row.night} · {row.room} · {row.capacity}</li>
          ))}
        </ul>
        <p className="mt-1">From the band’s own {SHOW_FORECAST_COPY.basis}. For the band only; it never goes into a draft.</p>
      </details>
    </div>
  );
}

/** Always three points, even when they are equal. A forecast is never shown as one number. */
function forecastPoints(range: ShowForecastRange, format: (value: number) => string) {
  return `${format(range.low)} / ${format(range.likely)} / ${format(range.high)}`;
}

const pastShows = (n: number) => `${n} past ${n === 1 ? "show" : "shows"}`;

/** Internal read-only show forecast. Band members only; never part of a draft. */
export function ShowForecastBlock({ forecast }: { forecast: ShowForecast }) {
  if (forecast.status === "not_enough") {
    return (
      <div data-testid="show-forecast" className="space-y-1 rounded-md border border-[var(--border)] p-2">
        <p className="font-medium">{SHOW_FORECAST_COPY.heading}</p>
        <p className="text-[var(--text-secondary)]">
          {forecast.message}. {forecast.comparables} comparable {forecast.comparables === 1 ? "show" : "shows"} so far; {forecast.minimum} needed.
        </p>
      </div>
    );
  }
  const currency = forecast.currency;
  return (
    <div data-testid="show-forecast" className="space-y-1 rounded-md border border-[var(--border)] p-2">
      <p className="font-medium">{SHOW_FORECAST_COPY.heading} <span className="font-normal text-[var(--text-secondary)]">({SHOW_FORECAST_COPY.scale})</span></p>
      {forecast.draw ? (
        <p>{SHOW_FORECAST_COPY.draw}: {forecastPoints(forecast.draw, String)} tickets, from {pastShows(forecast.draw.n)}</p>
      ) : null}
      {forecast.bandNet && currency ? (
        <p>{SHOW_FORECAST_COPY.bandNet}: {forecastPoints(forecast.bandNet, (value) => formatDealFee(value, currency))}, from {pastShows(forecast.bandNet.n)}</p>
      ) : null}
      <details className="text-[var(--text-secondary)]">
        <summary className="min-h-11 cursor-pointer content-center font-medium">Which past shows</summary>
        <ul className="mt-1 space-y-1">
          {forecast.comparables.map((row, index) => (
            <li key={index}>{row.when} · {row.night} · {row.room} · {row.capacity}</li>
          ))}
        </ul>
        <p className="mt-1">From the band’s own {SHOW_FORECAST_COPY.basis}. For the band only; it never goes into a draft.</p>
      </details>
    </div>
  );
}

export function OfferCheckCard({ check, artistId, canManage }: { check: OfferCheckView; artistId: string | null; canManage: boolean }) {
  const router = useRouter();
  const { evaluation } = check;
  const { currency, dealKind, nextStep } = evaluation;
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    captureBandEvent("offer_evaluated", { verdict: evaluation.verdict });
  }, [check.id, check.version, evaluation.verdict]);
  const waiting = check.draftWaiting || prepared;
  const question = nextStep.kind === "clarify" ? OFFER_QUESTIONS[nextStep.question] : null;
  const counter = nextStep.kind === "counter" && currency && nextStep.amountMinor !== null ? formatDealFee(nextStep.amountMinor, currency) : null;
  const payout = evaluation.payout && currency ? range(evaluation.payout, currency) : null;
  const takeHome = evaluation.takeHome && currency ? range(evaluation.takeHome, currency) : null;
  const minimum = evaluation.minimumTakeHomeMinor !== null && currency ? formatDealFee(evaluation.minimumTakeHomeMinor, currency) : null;
  const history = evaluation.history;
  const canPrepare = Boolean(artistId && canManage && !waiting && !check.draftBlocked && nextStep.kind !== "accept");

  async function prepare() {
    setBusy(true);
    setError("");
    try {
      await scopedApiFetch(artistId)(`/offer-check/${check.source}/${encodeURIComponent(check.id)}/prepare-draft`, {
        method: "POST", json: { version: check.version }
      });
      setPrepared(true);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not prepare the draft. Refresh Booking Inbox and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Offer check" data-testid="offer-coach" className="mt-3 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface-0)] p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Offer check</h3>
        <Badge variant={evaluation.verdict === "below_floor" || evaluation.verdict === "unclear" ? "warning" : "neutral"}>
          {verdictLabel[evaluation.verdict]}
        </Badge>
        {dealLabel[dealKind] ? <span className="text-[var(--text-secondary)]">{dealLabel[dealKind]}</span> : null}
      </div>
      {takeHome ? (
        <p className="font-medium">Estimated take-home {takeHome}{payout && payout !== takeHome ? ` on ${payout} in performance pay` : ""}</p>
      ) : minimum ? <p className="font-medium">Estimated take-home from the guarantee {minimum}. Upside is unclear.</p> : null}
      {evaluation.reasons.map((reason) => <p key={reason} className="text-[var(--text-secondary)]">{reason}</p>)}
      {history && currency ? (
        <p className="text-[var(--text-secondary)]">
          Typical {history.scope === "venue" ? "pay here" : "pay at similar rooms nearby"} {formatDealFee(history.medianMinor, currency)} before band expenses
          {history.source === "settlements" ? ` from ${history.count} settled ${history.count === 1 ? "show" : "shows"}.`
            : ` from ${history.count} accepted ${history.count === 1 ? "deal" : "deals"}.`}
        </p>
      ) : currency ? <p className="text-[var(--text-secondary)]">No comparable past pay recorded.</p> : null}
      {check.forecast ? <ShowForecastBlock forecast={check.forecast} /> : null}
      {check.forecast ? <ShowForecastBlock forecast={check.forecast} /> : null}
      {evaluation.risks.map((risk) => <p key={risk} className="text-amber-100">{risk}</p>)}
      {evaluation.assumptions.length || evaluation.members.length ? (
        <details className="text-[var(--text-secondary)]">
          <summary className="min-h-11 cursor-pointer content-center font-medium">Estimate details{evaluation.members.length ? " and member shares" : ""}</summary>
          <div className="mt-1 space-y-1">
            {evaluation.assumptions.map((line) => <p key={line}>{line}</p>)}
            {currency && evaluation.members.length ? (
              <ul className="space-y-1">
                {evaluation.members.map((member, index) => (
                  <li key={index} className="wrap-anywhere">{member.name} · {range(member, currency)}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </details>
      ) : null}
      {nextStep.kind === "accept" ? <p className="font-medium">Accept after reviewing the date, pay, and contract terms.</p> : null}
      {nextStep.kind === "counter" ? <p className="font-medium">{counter ? `Ask for a ${counter} guarantee, the band’s saved floor.` : "Ask whether there’s room to raise the guaranteed fee."}</p> : null}
      {question ? <p className="font-medium">{question}</p> : null}
      {waiting ? (
        <p role={prepared ? "status" : undefined}>
          Draft waiting in <Link href="/approvals" className="underline">Approvals</Link>. Review pay and contract terms{check.source === "agent" ? " before copying it to email" : ""}.
        </p>
      ) : check.draftBlocked && nextStep.kind !== "accept" ? <p className="text-[var(--text-secondary)]">{check.draftBlocked}</p> : null}
      {canPrepare ? (
        <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => void prepare()}>
          {busy ? "Preparing…" : nextStep.kind === "counter" ? "Prepare counter" : "Prepare clarifying question"}
        </button>
      ) : null}
      {error ? <p role="alert" className="text-rose-200">{error}</p> : null}
    </section>
  );
}
