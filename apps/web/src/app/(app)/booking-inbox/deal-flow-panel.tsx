"use client";

import {
  COUNTER_TIER_LABEL, HOLD_CONFLICT_PREFIX, formatDealDate, formatDealFee, recommendedCounter,
  type OfferCheckView as OfferCoachView, type OfferMoveCounter, type RecordProvenance
} from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { Handshake } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";
import { captureBandEvent } from "@/lib/observability/band-events";
import { ProvenanceBadge } from "@/components/provenance-badge";
import { OfferCheckCard } from "./offer-check-card";

type Terms = { feeMinor: number | null; currency: string; date: string | null };

export type DealFlowItem = {
  replyId?: string | null;
  latestReply?: { id: string; excerpt: string } | null;
  id: string;
  updatedAt?: string;
  title: string;
  status: string;
  offer: Terms;
  counter: { feeMinor: number | null; date: string | null; note: string | null } | null;
  counterWaiting: boolean;
  terms: string | null;
  /** Venue wording kept beside the deal. It is not the accepted contract text. */
  materialConditions?: string | null;
  buyerName: string | null;
  hasBuyerEmail: boolean;
  opportunity: { id: string; title: string; stage: string } | null;
  eventId: string | null;
  nextStep: string;
  /** Rules check and same-night comparison; open offers only. Older APIs send nothing. */
  check?: OfferCheckView | null;
  /** Net after travel against the floor; open offers only. Older APIs send nothing. */
  net?: OfferNetView | null;
  offerCoach?: OfferCoachView | null;
  /** Where the offer came from, a link to open it, and whether it is seeded sample data. Older APIs send nothing. */
  provenance?: RecordProvenance | null;
};

export type OfferNetView = {
  netMinor: number | null;
  travelReason: string;
  status: "above_floor" | "below_floor" | "no_floor" | "no_fee";
  counterFeeMinor: number | null;
  counterReason: string | null;
  summary: string;
};

type RuleName = "fee_floor" | "night" | "drive" | "set_length";
export type OfferCheckView = {
  checks: { rule: RuleName; status: "ok" | "warn" | "unset" | "unknown"; message: string }[];
  needsPerson: boolean;
  rulesUnapproved: boolean;
  unset: RuleName[];
  counter: { feeMinor: number; reason: "fee_floor" | "same_night"; message: string } | null;
  sameNight: { id: string; title: string; feeMinor: number | null; currency: string }[];
  highestForNight: boolean | null;
};

const RULE_NAMES: Record<RuleName, string> = { fee_floor: "fee floor", night: "nights", drive: "drive limit", set_length: "set length" };

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft", proposed: "Offer in", negotiating: "Countered", accepted: "Booked", declined: "Passed", cancelled: "Cancelled", completed: "Done"
};
const OPEN = new Set(["draft", "proposed", "negotiating"]);

function termsLine(terms: { feeMinor: number | null; date: string | null }, currency: string) {
  const parts = [
    terms.feeMinor !== null ? formatDealFee(terms.feeMinor, currency) : "No fee yet",
    terms.date ? formatDealDate(terms.date) : "No date yet"
  ];
  return parts.join(" · ");
}

function errorText(cause: unknown, fallback: string) {
  return cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;
}

/** Offers the band is deciding on. Counters and acceptances only ever land in Approvals. */
export function DealFlowPanel({ artistId, canManage, deals, loadError }: {
  artistId: string | null; canManage: boolean; deals: DealFlowItem[] | null; loadError: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [counterReply, setCounterReply] = useState<string | undefined>(undefined);
  const [counterFor, setCounterFor] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{
    id: string;
    basis: "their_offer" | "our_counter";
    expectedUpdatedAt: string | undefined;
    reviewedReplyId: string | undefined;
    schedulingWarning?: string;
  } | null>(null);
  const [passing, setPassing] = useState<string | null>(null);
  /** The deal the typed counter belongs to, so one venue's terms never carry into another's counter. */
  const [draftFor, setDraftFor] = useState<string | null>(null);
  const [fee, setFee] = useState("");
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** The recommended counter the form opened with, so its basis line shows only while that amount is untouched. */
  const [prefill, setPrefill] = useState<{ dealId: string; amount: string; counter: OfferMoveCounter } | null>(null);

  function openCounter(dealId: string, suggestedFee?: string, counter: OfferMoveCounter | null = null) {
    setPrefill(counter && suggestedFee !== undefined ? { dealId, amount: suggestedFee, counter } : null);
    if (draftFor !== dealId) {
      setDraftFor(dealId);
      setFee("");
      setDate("");
      setNote("");
    }
    if (suggestedFee !== undefined) setFee(suggestedFee);
    const item = deals?.find(deal => deal.id === dealId);
    setCounterReply(item?.latestReply?.id ?? item?.replyId ?? undefined);
    setCounterFor(dealId);
    setConfirming(null);
    setPassing(null);
  }

  type RunResult = { draftSkipped?: string | null } | null;
  /** `onSuccess` runs only after the server agreed, so telemetry never records a failed action. */
  async function run(key: string, path: string, json: unknown, done: string | ((result: RunResult) => string), onSuccess?: () => void) {
    setBusy(key);
    setError(null);
    setMessage(null);
    try {
      const result = await scopedApiFetch(artistId)<RunResult>(path, { method: "POST", json });
      if (path.endsWith("/accept")) captureBandEvent("show_created", { status: "confirmed" });
      onSuccess?.();
      setMessage(typeof done === "function" ? done(result) : done);
      setCounterFor(null);
      setConfirming(null);
      setPassing(null);
      setDraftFor(null);
      setFee("");
      setDate("");
      setNote("");
      router.refresh();
    } catch (cause) {
      if (confirming && key === `accept-${confirming.id}` && cause instanceof ApiHttpError &&
          cause.status === 409 && cause.message.startsWith(HOLD_CONFLICT_PREFIX)) {
        setConfirming({ ...confirming, schedulingWarning: cause.message });
        return;
      }
      setError(errorText(cause, "That did not work. Nothing was sent. Try again."));
    } finally {
      setBusy(null);
    }
  }

  function submitCounter(deal: DealFlowItem) {
    if (counterReply !== (deal.latestReply?.id ?? deal.replyId ?? undefined)) return;
    const dollars = fee.trim() ? Number(fee) : null;
    if (dollars !== null && (!Number.isFinite(dollars) || dollars < 0)) {
      setError("Enter the fee as a number, like 500.");
      return;
    }
    const json = {
      ...(counterReply ? { reviewedReplyId: counterReply } : {}),
      ...(dollars !== null ? { feeMinor: Math.round(dollars * 100) } : {}),
      ...(date ? { date } : {}),
      ...(note.trim() ? { note: note.trim() } : {})
    };
    void run(`counter-${deal.id}`, `/deal-flow/${encodeURIComponent(deal.id)}/prepare-counter`, json,
      `Your counter to ${deal.title} is waiting in Approvals as a Gmail draft. Nothing was sent.`);
  }

  return (
    <SurfaceCard>
      <section aria-labelledby="deals-heading" data-testid="deal-flow">
        <div className="flex items-center gap-2">
          <Handshake className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h2 id="deals-heading" className="text-lg font-semibold">Offers and deals</h2>
        </div>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Offers a venue made you. Each card shows who it is from, where it came from, the terms, and your next step. Nothing is sent until you approve it.
        </p>
        {loadError || !deals ? (
          <p role="alert" className="mt-3 text-sm text-amber-100">Deals could not be loaded. Refresh to try again; a missing list does not mean there are no offers.</p>
        ) : deals.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--text-secondary)]">No open offers. Start a deal from an offer in Needs you.</p>
        ) : (
          <ol className="mt-4 space-y-3">
            {deals.map((deal) => {
              const open = OPEN.has(deal.status);
              const coached = deal.offerCoach;
              const needsReviewedTerms = Boolean(coached && (
                coached.evaluation.dealKind !== "guarantee" ||
                coached.evaluation.date !== deal.offer.date ||
                coached.evaluation.payout?.lowMinor !== deal.offer.feeMinor ||
                coached.evaluation.currency !== deal.offer.currency.toUpperCase()
              ));
              const counterWaiting = deal.counterWaiting || coached?.draftWaiting;
              const ruleCounter = coached ? null : deal.check?.counter?.feeMinor ?? null;
              const netCounter = coached ? null : deal.net?.counterFeeMinor ?? null;
              // The higher of the two suggestions prefills the counter form. It still goes to Approvals.
              const suggestion = netCounter !== null && (ruleCounter === null || netCounter > ruleCounter)
                ? { feeMinor: netCounter }
                : ruleCounter !== null ? { feeMinor: ruleCounter } : null;
              // Offer Check's recommended counter (the shared move) fills the form, so Counter never opens blank.
              const coachedCounter = coached
                ? coached.move?.counter ?? (coached.evaluation?.nextStep ? recommendedCounter(coached.evaluation, coached.counters) : null)
                : null;
              const reviewedReplyId = deal.latestReply?.id ?? deal.replyId ?? undefined;
              const changed = confirming?.expectedUpdatedAt !== deal.updatedAt || confirming?.reviewedReplyId !== reviewedReplyId;
              const prefillShown = prefill && prefill.dealId === deal.id && fee.trim() === prefill.amount ? prefill.counter : null;
              return (
                <li key={deal.id} id={`deal-${deal.id}`} className="scroll-mt-6 rounded-lg border border-[var(--border-subtle)] p-3">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge variant={open ? "warning" : "neutral"}>{STATUS_LABELS[deal.status] ?? deal.status}</Badge>
                    <span className="font-semibold wrap-anywhere">{deal.title}</span>
                    {deal.buyerName ? <span className="text-[var(--text-secondary)] wrap-anywhere">{deal.buyerName}</span> : null}
                  </div>
                  {open && deal.latestReply ? (
                    <div className="mt-2 rounded-lg bg-[var(--surface-0)] px-3 pt-3 text-sm wrap-anywhere" data-testid="deal-latest-reply">
                      <p className="font-semibold">New reply from the venue</p>
                      <p className="mt-1">{deal.latestReply.excerpt}</p>
                      <a className="inline-flex min-h-11 items-center text-[var(--accent)] underline" href={`#reply-${encodeURIComponent(deal.latestReply.id)}`}>Review latest reply</a>
                    </div>
                  ) : null}
                  {deal.provenance ? <ProvenanceBadge provenance={deal.provenance} /> : null}
                  <p className="mt-1 text-sm" data-testid="deal-key-terms">
                    {needsReviewedTerms ? (deal.offer.date ? formatDealDate(deal.offer.date) : "No date yet") : `Their offer: ${termsLine(deal.offer, deal.offer.currency)}`}
                  </p>
                  {deal.counter ? (
                    <p className="mt-1 text-sm">Your counter: {termsLine({ feeMinor: deal.counter.feeMinor ?? deal.offer.feeMinor, date: deal.counter.date ?? deal.offer.date }, deal.offer.currency)}</p>
                  ) : null}
                  {deal.terms ? <p className="mt-1 text-sm text-[var(--text-secondary)] wrap-anywhere">Terms: {deal.terms}</p> : null}
                  {deal.materialConditions ? <p className="mt-1 text-sm text-[var(--text-secondary)] wrap-anywhere" data-testid="deal-material-conditions">In their words, still to review: {deal.materialConditions}</p> : null}
                  {open && coached ? <OfferCheckCard key={coached.version} check={coached} artistId={artistId} canManage={canManage} /> : null}
                  {open && !coached && deal.check ? (
                    <div className="mt-2 space-y-1 text-sm" data-testid="offer-check">
                      {deal.check.checks.filter((check) => check.status === "warn" || check.status === "ok").map((check) => (
                        <p key={check.rule} className={check.status === "warn" ? "text-amber-100" : "text-[var(--text-secondary)]"}>
                          {check.status === "warn" ? "Check: " : "OK: "}{check.message}
                        </p>
                      ))}
                      {deal.check.unset.length ? (
                        <p className="text-[var(--text-secondary)]">Not set in band rules: {deal.check.unset.map((rule) => RULE_NAMES[rule]).join(", ")}.</p>
                      ) : null}
                      {deal.check.rulesUnapproved ? <p className="text-[var(--text-secondary)]">The band rules are not approved by an owner yet.</p> : null}
                      {deal.check.sameNight.length ? (
                        <p>
                          Also for that night: {deal.check.sameNight.map((other) => `${other.title} (${other.feeMinor !== null ? formatDealFee(other.feeMinor, other.currency) : "no fee yet"})`).join("; ")}.
                          {deal.check.highestForNight === true ? " This is the highest offer for that night." : deal.check.highestForNight === false ? " Another offer for that night is higher." : ""}
                        </p>
                      ) : null}
                      {deal.check.counter ? <p className="font-medium">{deal.check.counter.message}</p> : null}
                    </div>
                  ) : null}
                  {open && !coached && deal.net ? (
                    <div className="mt-2 space-y-1 text-sm" data-testid="offer-net">
                      <p className={deal.net.status === "below_floor" ? "text-amber-100" : "text-[var(--text-secondary)]"}>Net: {deal.net.summary}</p>
                      {deal.net.status !== "no_fee" ? <p className="text-[var(--text-secondary)]">{deal.net.travelReason}.</p> : null}
                      {deal.net.counterReason ? <p className="font-medium">{deal.net.counterReason}</p> : null}
                    </div>
                  ) : null}
                  {!coached || deal.counterWaiting ? <p className="mt-2 text-sm font-medium" data-testid="deal-next-step">Next step: {deal.nextStep}</p> : null}
                  {open && canManage ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {!counterWaiting ? (
                        <button type="button" className="sb-btn-secondary min-h-11" disabled={busy !== null} onClick={() => {
                          if (counterFor === deal.id) setCounterFor(null);
                          else if (coachedCounter) openCounter(deal.id, String(coachedCounter.amountMinor / 100), coachedCounter);
                          else openCounter(deal.id);
                        }}>
                          Counter
                        </button>
                      ) : null}
                      {!counterWaiting && suggestion ? (
                        <button type="button" className="sb-btn-secondary min-h-11" disabled={busy !== null}
                          onClick={() => openCounter(deal.id, String(suggestion.feeMinor / 100))}>
                          {`Counter at ${formatDealFee(suggestion.feeMinor, deal.offer.currency)}`}
                        </button>
                      ) : null}
                      {!needsReviewedTerms ? (
                        <button type="button" className="sb-btn-primary min-h-11" disabled={busy !== null} onClick={() => { setConfirming({ id: deal.id, basis: "their_offer", expectedUpdatedAt: deal.updatedAt, reviewedReplyId }); setCounterFor(null); setPassing(null); }}>
                          Accept their offer
                        </button>
                      ) : null}
                      {deal.counter && !deal.counterWaiting ? (
                        <button type="button" className="sb-btn-primary min-h-11" disabled={busy !== null} onClick={() => { setConfirming({ id: deal.id, basis: "our_counter", expectedUpdatedAt: deal.updatedAt, reviewedReplyId }); setCounterFor(null); setPassing(null); }}>
                          They said yes to our counter
                        </button>
                      ) : null}
                      <button type="button" className="sb-btn-secondary min-h-11" disabled={busy !== null}
                        onClick={() => { setPassing(deal.id); setConfirming(null); setCounterFor(null); }}>
                        Pass
                      </button>
                    </div>
                  ) : null}
                  {open && canManage && passing === deal.id ? (
                    <div className="mt-3 rounded-lg border border-[var(--border-subtle)] p-3 text-sm" data-testid="deal-pass-confirm">
                      <p>
                        Pass on {deal.title}? This marks the offer passed{deal.opportunity?.stage === "hold" ? ", releases the hold on that date," : ""} and
                        closes its open tasks. Nothing is sent to the venue.
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" className="sb-btn-primary min-h-11" disabled={busy !== null}
                          onClick={() => void run(`pass-${deal.id}`, `/deal-flow/${encodeURIComponent(deal.id)}/pass`, {}, `Passed on ${deal.title}. Nothing was sent.`,
                            deal.opportunity?.stage === "hold" ? () => captureBandEvent("hold_released", { reason: "offer_passed" }) : undefined)}>
                          {busy === `pass-${deal.id}` ? "Passing…" : "Yes, pass"}
                        </button>
                        <button type="button" className="sb-btn-secondary min-h-11" disabled={busy !== null} onClick={() => setPassing(null)}>Not yet</button>
                      </div>
                    </div>
                  ) : null}
                  {open && canManage && confirming?.id === deal.id && (!needsReviewedTerms || confirming.basis === "our_counter") ? (
                    <div className="mt-3 rounded-lg border border-[var(--border-subtle)] p-3 text-sm" data-testid="deal-accept-confirm">
                      <p>Accept only when the venue has offered or agreed to these terms. This books the show.{deal.hasBuyerEmail ? " If email is available, a draft goes to Approvals." : ""} Nothing is sent until you approve it.</p>
                      {confirming.schedulingWarning ? <p role="alert" className="mt-2 text-amber-200">{confirming.schedulingWarning}</p> : null}
                      {changed ? <p role="alert">The offer changed. Review it again before booking.</p> : null}
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" className="sb-btn-primary min-h-11" disabled={busy !== null || changed}
                          onClick={() => void run(`accept-${deal.id}`, `/deal-flow/${encodeURIComponent(deal.id)}/accept`, {
                            basis: confirming.basis,
                            ...(confirming.reviewedReplyId && { reviewedReplyId: confirming.reviewedReplyId }),
                            ...(confirming.expectedUpdatedAt && { expectedUpdatedAt: confirming.expectedUpdatedAt }),
                            ...(confirming.schedulingWarning && { acknowledgeConflicts: true })
                          },
                            // A do-not-contact venue is booked, but nothing is drafted to it.
                            (result) => result?.draftSkipped ? `Booked ${deal.title}. ${result.draftSkipped}`
                              : deal.hasBuyerEmail ? `Booked ${deal.title}. The reply is waiting in Approvals. Nothing was sent.` : `Booked ${deal.title}. Add the venue's email to prepare a reply.`)}>
                          {busy === `accept-${deal.id}` ? "Booking…" : confirming.schedulingWarning ? "Book despite conflicts" : "Yes, book it"}
                        </button>
                        <button type="button" className="sb-btn-secondary min-h-11" disabled={busy !== null} onClick={() => setConfirming(null)}>Not yet</button>
                      </div>
                    </div>
                  ) : null}
                  {open && canManage && !counterWaiting && counterFor === deal.id ? (
                    <form className="mt-3 grid gap-2 text-sm sm:grid-cols-3" onSubmit={(event) => { event.preventDefault(); submitCounter(deal); }}>
                      <label className="grid gap-1">Fee ({deal.offer.currency})<input className="sb-input" inputMode="decimal" value={fee} onChange={(event) => setFee(event.target.value)} placeholder="500" aria-describedby={prefillShown ? `counter-prefill-${deal.id}` : undefined} /></label>
                      <label className="grid gap-1">Date<input className="sb-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
                      {prefillShown ? (
                        <p id={`counter-prefill-${deal.id}`} data-testid="counter-prefill-basis" className="text-[var(--text-secondary)] sm:col-span-3 wrap-anywhere">
                          {prefillShown.tier ? `Filled in with the recommended ${COUNTER_TIER_LABEL[prefillShown.tier].toLowerCase()} counter` : "Filled in with your fee floor"}
                          {` at ${formatDealFee(prefillShown.amountMinor, prefillShown.currency)}. ${prefillShown.basis}`}
                        </p>
                      ) : null}
                      <label className="grid gap-1 sm:col-span-3">Note<textarea className="sb-input" value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} /></label>
                      <div className="sm:col-span-3">
                        <button type="submit" className="sb-btn-primary min-h-11" disabled={busy !== null || !deal.hasBuyerEmail || counterReply !== reviewedReplyId}>
                          {busy === `counter-${deal.id}` ? "Preparing…" : "Prepare counter for approval"}
                        </button>
                        {counterReply !== reviewedReplyId ? <p role="alert">The message changed. Check it and reopen Counter.</p> : null}
                        {!deal.hasBuyerEmail ? <p className="mt-1 text-[var(--text-secondary)]">Add the venue&apos;s email to the deal first.</p> : null}
                      </div>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
        {message ? <p role="status" className="mt-3 text-sm font-semibold">{message} <Link href="/approvals" className="underline">Open Approvals</Link></p> : null}
        {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}
