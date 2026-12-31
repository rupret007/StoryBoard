"use client";

import {
  SETTLEMENT_DEAL_TYPES,
  SETTLEMENT_DEAL_TYPE_LABELS,
  SETTLEMENT_SPLIT_BASIS_POINTS,
  allocateSettlementSplits,
  equalActiveMemberSplits,
  parseCurrencyToMinor,
  settlementDealMemoSchema,
  settlementDealGross,
  formatRecordedShowTime,
  type SettlementDeal,
  type SettlementDealMemoInput,
  type SettlementDealType
} from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useEffect, useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";
import { formatSettlementSummary } from "@/lib/settlement-summary";
import type { Settlement } from "@/lib/types";

type Show = { id: string; title: string; type: string; startsAt?: string | null; timezone?: string | null };

export type SettlementSheet = {
  event: { id: string; title: string; startsAt?: string | null; timezone?: string | null };
  settlement: { id: string; status: string; updatedAt: string } | null;
  currency: string;
  terms: SettlementDeal | null;
  termsSource: "saved" | "deal" | "show" | null;
  acceptedDeal: { id: string; updatedAt: string; memoVersion: number | null; terms: SettlementDealMemoInput | null } | null;
  dealNeedsReview: boolean;
  showHasEnded: boolean;
  merch: { grossMinor: number; currencyMismatch: boolean };
  merchSuggestedMinor: number;
  agreedDepositMinor: number | null;
  currencyReviewMessage: string | null;
  balanceReceivedMinor: number | null;
  merchAppliedMinor: number;
  expenses: { id: string; description: string; amountMinor: number }[];
  otherCurrencyExpenses: number;
  expenseMinor: number;
  grossMinor: number | null;
  netMinor: number | null;
  grossEditedByHand: boolean;
  splits: { bandMemberId: string; name: string; basisPoints: number; amountMinor: number | null }[];
  splitsReason: string | null;
  members: { id: string; name: string }[];
};

type Fields = { type: SettlementDealType; guarantee: string; bonus: string; doorGross: string; doorCosts: string; share: string; deposit: string };

const toDollars = (minor: number | null | undefined) => (minor == null ? "" : (minor / 100).toFixed(2));
const usesGuarantee = (type: SettlementDealType) => type !== "door_split";
const usesDoor = (type: SettlementDealType) => type !== "guarantee";

export function settlementMoney(currency: string) {
  const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (minor: number) => formatter.format(minor / 100);
}

function fieldsFrom(terms: SettlementDeal | null): Fields {
  return {
    type: terms?.type ?? "guarantee",
    guarantee: toDollars(terms?.guaranteeMinor),
    bonus: toDollars(terms?.bonusMinor),
    doorGross: toDollars(terms?.doorGrossMinor),
    doorCosts: toDollars(terms?.doorCostsMinor),
    share: terms?.doorSplitBasisPoints == null ? "" : String(terms.doorSplitBasisPoints / 100),
    deposit: toDollars(terms?.depositReceivedMinor)
  };
}

/** Percent with up to two decimals to basis points, or an error. */
export function percentToBasisPoints(value: string): { ok: true; basisPoints: number | null } | { ok: false; message: string } {
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, basisPoints: null };
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(trimmed) || Number(trimmed) > 100) return { ok: false, message: "Enter the band's share as a percent from 0 to 100." };
  return { ok: true, basisPoints: Math.round(Number(trimmed) * 100) };
}

/** Turn the form into deal terms, or say what is wrong. Never invents a figure. */
export function dealFromFields(fields: Fields): { ok: true; deal: SettlementDeal } | { ok: false; message: string } {
  const money = (value: string) => parseCurrencyToMinor(value);
  const guarantee = money(fields.guarantee);
  const bonus = money(fields.bonus ?? "");
  const doorGross = money(fields.doorGross);
  const doorCosts = money(fields.doorCosts);
  const deposit = money(fields.deposit);
  for (const parsed of [guarantee, bonus, doorGross, doorCosts, deposit]) if (!parsed.ok) return { ok: false, message: parsed.message };
  const share = percentToBasisPoints(fields.share);
  if (!share.ok) return share;
  const value = (parsed: typeof guarantee) => (parsed.ok ? parsed.amountMinor : null);
  if (usesGuarantee(fields.type) && value(guarantee) == null) return { ok: false, message: "Enter the guarantee from the deal." };
  if (usesDoor(fields.type) && value(doorGross) == null) return { ok: false, message: "Enter what the door took." };
  if (usesDoor(fields.type) && share.basisPoints == null) return { ok: false, message: "Enter the band's share of the door." };
  return {
    ok: true,
    deal: {
      type: fields.type,
      guaranteeMinor: usesGuarantee(fields.type) ? value(guarantee) : null,
      ...(value(bonus) != null && { bonusMinor: value(bonus) }),
      doorGrossMinor: usesDoor(fields.type) ? value(doorGross) : null,
      doorCostsMinor: usesDoor(fields.type) ? value(doorCosts) : null,
      doorSplitBasisPoints: usesDoor(fields.type) ? share.basisPoints : null,
      depositReceivedMinor: value(deposit)
    }
  };
}

/** Show-night settlement sheet: deal terms in, band gross, net and member shares out. Records only. */
export function SettlementSheetCard({ artistId, canManage, isOwner, initialEventId, shows, settlements, onSaved, loadOutKey }: {
  artistId: string; canManage: boolean; isOwner: boolean; initialEventId?: string | null;
  shows: Show[]; settlements: Settlement[]; onSaved: () => void; loadOutKey?: string;
}) {
  const [eventId, setEventId] = useState(initialEventId ?? "");
  const [loaded, setLoaded] = useState<SettlementSheet | null>(null);
  const [revision, setRevision] = useState(0);
  const [changes, setChanges] = useState<Partial<Fields>>({});
  const [merchChoice, setMerchChoice] = useState<boolean | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [memberPercents, setMemberPercents] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const gigs = shows.filter((show) => show.type === "gig");
  const finalized = settlements.some((row) => row.event.id === eventId && row.status === "finalized");
  const sheet = loaded?.event.id === eventId && (!finalized || loaded.settlement?.status === "finalized") ? loaded : null;

  const fields = { ...fieldsFrom(sheet?.terms ?? null), ...changes };
  const includeMerch = merchChoice ?? (sheet?.merchSuggestedMinor ?? 0) > 0;
  const dirty = Object.keys(changes).length > 0 || merchChoice != null || memberPercents != null;

  function resetEdits() {
    setChanges({});
    setMemberPercents(null);
    setMerchChoice(null);
  }

  useEffect(() => {
    if (!eventId) return;
    let cancelled = false;
    setRefreshing(true);
    setMessage("");
    setError("");
    setCopyState("idle");
    scopedApiFetch(artistId)<SettlementSheet>(`/settlement-sheets/${encodeURIComponent(eventId)}`, { cache: "no-store" })
      .then((next) => {
        if (cancelled) return;
        // Keep local edits and their original version across receipt, expense
        // and merch refreshes. A concurrent settlement edit still conflicts.
        setLoaded((previous) => {
          if (!loadOutKey || !previous || next.settlement?.status === "finalized" ||
              previous.settlement?.updatedAt === next.settlement?.updatedAt) return next;
          return previous;
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded(null);
          setError("The sheet could not be loaded.");
        }
      })
      .finally(() => { if (!cancelled) setRefreshing(false); });
    return () => { cancelled = true; };
  }, [artistId, eventId, finalized, revision, loadOutKey]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sheet || !editable || busy) return;
    const parsed = dealFromFields(fields);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    const splits = [];
    if (memberPercents && (sheet.splits.length || Object.values(memberPercents).some((value) => value.trim()))) {
      for (const member of sheet.members) {
        const share = percentToBasisPoints(memberPercents[member.id] ?? "");
        if (!share.ok) {
          setError(`Enter ${member.name}'s share as a percent from 0 to 100 with up to two decimal places.`);
          return;
        }
        if (share.basisPoints) splits.push({ bandMemberId: member.id, basisPoints: share.basisPoints });
      }
      if (splits.reduce((sum, split) => sum + split.basisPoints, 0) !== SETTLEMENT_SPLIT_BASIS_POINTS) {
        setError("Member splits must total 100%.");
        return;
      }
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const saved = await scopedApiFetch(artistId)<SettlementSheet>(`/settlement-sheets/${encodeURIComponent(sheet.event.id)}`, {
        method: "PUT", json: { currency: sheet.currency, deal: parsed.deal, expectedUpdatedAt: sheet.settlement?.updatedAt ?? null,
          ...(includeMerch && { includeRecordedMerch: true }), ...(splits.length ? { splits } : {}) }
      });
      setLoaded(saved);
      resetEdits();
      setMessage("Settlement sheet saved as a draft. Nothing was paid or sent.");
      onSaved();
    } catch (cause) {
      setError(cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : "The sheet did not save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function finalize() {
    if (!sheet?.settlement || !isOwner || !editable || busy || dirty || refreshing) return;
    if (!window.confirm("Finalize the saved settlement and lock expenses and member shares? No money will move.")) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await scopedApiFetch(artistId)(`/settlements/${encodeURIComponent(sheet.settlement.id)}/finalize`, {
        method: "POST", json: { expectedUpdatedAt: sheet.settlement.updatedAt }
      });
      setRevision((value) => value + 1);
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Check the settlement before trying again.");
    } finally {
      setBusy(false);
    }
  }

  async function saveDealTerms() {
    if (!isOwner || !sheet?.acceptedDeal || busy) return;
    const bonus = parseCurrencyToMinor(fields.bonus);
    const share = percentToBasisPoints(usesDoor(fields.type) ? fields.share : "");
    if (!bonus.ok) return setError(bonus.message);
    if (!share.ok) return setError(share.message);
    const terms = settlementDealMemoSchema.safeParse({ type: fields.type, bonusMinor: bonus.amountMinor, doorSplitBasisPoints: share.basisPoints });
    if (!terms.success) return setError(terms.error.issues[0]?.message ?? "Check the accepted deal terms.");
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const deal = sheet.acceptedDeal;
      const next = await scopedApiFetch(artistId)<SettlementSheet>(`/settlement-sheets/${encodeURIComponent(sheet.event.id)}/deal-terms`, {
        method: "PUT", json: { dealId: deal.id, expectedUpdatedAt: deal.updatedAt, expectedMemoVersion: deal.memoVersion, terms: terms.data }
      });
      setLoaded(next);
      setMessage("Payout terms saved to the accepted deal.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the deal terms.");
    } finally {
      setBusy(false);
    }
  }

  const money = settlementMoney(sheet?.currency ?? "USD");
  const draft = sheet ? dealFromFields(fields) : null;
  const locked = sheet?.settlement && sheet.settlement.status !== "draft" && sheet.settlement.status !== "ready";
  const readFinalized = sheet?.settlement?.status === "finalized";
  const currentExpenseMinor = sheet?.expenses.reduce((sum, expense) => sum + expense.amountMinor, 0);
  const preview = !locked && draft?.ok ? settlementDealGross(draft.deal) : null;
  const editable = canManage && !locked && !refreshing;
  const recordedMerch = sheet?.merch?.grossMinor ?? 0;
  const savedMerch = sheet?.merchAppliedMinor ?? 0;
  const draftMerch = includeMerch ? recordedMerch : savedMerch;
  const previewNet = (!sheet?.settlement || dirty) && preview?.ok && currentExpenseMinor != null
    ? preview.dealGrossMinor + draftMerch - currentExpenseMinor : null;
  const edited = memberPercents && sheet ? sheet.members.map((member) => {
    const percent = percentToBasisPoints(memberPercents[member.id] ?? "");
    return { bandMemberId: member.id, name: member.name, basisPoints: percent.ok ? percent.basisPoints ?? 0 : NaN, amountMinor: null };
  }) : null;
  const specs = edited ? (edited.reduce((sum, row) => sum + row.basisPoints, 0) === SETTLEMENT_SPLIT_BASIS_POINTS
    ? edited.filter((row) => row.basisPoints > 0) : []) : sheet?.splits ?? [];
  const splitAmounts = previewNet != null && previewNet >= 0 && specs.length
    ? allocateSettlementSplits(previewNet, specs) : null;
  const memberShares = specs.map((split, index) => ({
    ...split, amountMinor: previewNet != null && previewNet < 0 ? null : splitAmounts?.[index]?.amountMinor ?? split.amountMinor
  }));
  const set = (key: keyof Fields) => (event: { target: { value: string } }) => {
    const value = event.target.value;
    setChanges((current) => ({ ...current, [key]: value }));
  };
  const summary = sheet ? formatSettlementSummary(sheet) : "";

  async function copySummary() {
    try {
      await navigator.clipboard.writeText(summary);
      setCopyState("copied");
    } catch {
      setCopyState("manual");
    }
  }

  return (
    <SurfaceCard className="min-w-0">
      <section id="settlement-sheet" aria-labelledby="settlement-sheet-heading" data-testid="settlement-sheet" className="min-w-0 [overflow-wrap:anywhere]">
        <h2 id="settlement-sheet-heading" className="font-semibold">Show-night settlement sheet</h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">Work the band&apos;s pay out from the deal terms, take off this show&apos;s expenses, and split the rest. This records the numbers only. Nothing is paid or sent.</p>
        {!loadOutKey ? <label className="mt-3 block text-sm">
          <span className="sb-label">Show</span>
          <select aria-label="Show" className="sb-select mt-1.5" value={eventId} disabled={busy} onChange={(event) => {
            setLoaded(null);
            resetEdits();
            setMessage("");
            setError("");
            setEventId(event.target.value);
          }}>
            <option value="">Choose a show</option>
            {gigs.map((show) => <option key={show.id} value={show.id}>{show.startsAt ? `${show.title} · ${formatRecordedShowTime(show.startsAt, show.timezone)}` : show.title}</option>)}
          </select>
        </label> : null}
        {!gigs.length ? <p className="mt-2 text-xs text-[var(--text-muted)]">No shows to settle yet.</p> : null}
        {sheet ? (
          <>
          <div className="mt-3 min-w-0 space-y-2">
            <button type="button" className="sb-btn-secondary min-h-11 w-full min-w-0" data-testid="copy-settlement-summary" onClick={() => copySummary()}>Copy settlement summary</button>
            {copyState === "idle" ? <p className="text-xs text-[var(--text-muted)]">Copies the recorded payout onto this device. Nothing is sent.</p> : (
              <p role="status" className="text-xs text-[var(--text-muted)]">
                {copyState === "copied" ? "Settlement summary copied. Nothing was sent." : "Select and copy the settlement summary. Nothing was sent."}
              </p>
            )}
            {copyState === "manual" ? (
              <textarea aria-label="Settlement summary" className="sb-input box-border min-h-11 w-full min-w-0 max-w-full" readOnly value={summary} rows={8} />
            ) : null}
          </div>
          <form className="mt-4 space-y-3 text-sm" onSubmit={(event) => void save(event)}>
            {sheet.currencyReviewMessage ? <p role="status" className="text-xs text-[var(--warning)]">{sheet.currencyReviewMessage}</p> : null}
            {sheet.termsSource === "deal" ? <p className="text-xs text-[var(--text-muted)]">Filled in from the accepted deal terms. Check them against the night.</p> : null}
            {sheet.termsSource === "show" ? <p className="text-xs text-[var(--text-muted)]">Filled in from the show. Check it against the night.</p> : null}
            {sheet.dealNeedsReview && !locked ? <p role="status" className="text-xs text-amber-100">The owner needs to review the deal’s door or bonus terms.</p> : null}
            {sheet.termsSource === null && !locked ? <p className="text-xs text-[var(--text-muted)]">No deal terms on file. Enter them from the deal.</p> : null}
            {locked ? <p role="status" className="text-xs">This settlement is {sheet.settlement?.status}. Its sheet can no longer change.</p> : null}
            {(!locked || sheet.terms) ? <fieldset disabled={!editable || busy} className="grid gap-3 sm:grid-cols-2">
              <label className="block sm:col-span-2">
                <span className="sb-label">Deal</span>
                <select className="sb-select mt-1.5" value={fields.type} onChange={set("type")}>
                  {SETTLEMENT_DEAL_TYPES.map((type) => <option key={type} value={type}>{SETTLEMENT_DEAL_TYPE_LABELS[type]}</option>)}
                </select>
              </label>
              {usesGuarantee(fields.type) ? (
                <label className="block"><span className="sb-label">Guarantee ({sheet.currency})</span>
                  <input className="sb-input mt-1.5" inputMode="decimal" value={fields.guarantee} onChange={set("guarantee")} /></label>
              ) : null}
              {usesDoor(fields.type) ? (
                <>
                  <label className="block"><span className="sb-label">Door take ({sheet.currency})</span>
                    <input className="sb-input mt-1.5" inputMode="decimal" value={fields.doorGross} onChange={set("doorGross")} /></label>
                  <label className="block"><span className="sb-label">House costs off the door ({sheet.currency})</span>
                    <input className="sb-input mt-1.5" inputMode="decimal" value={fields.doorCosts} onChange={set("doorCosts")} /></label>
                  <label className="block"><span className="sb-label">Band share of the door (%)</span>
                    <input className="sb-input mt-1.5" inputMode="decimal" value={fields.share} onChange={set("share")} /></label>
                </>
              ) : null}
              <label className="block"><span className="sb-label">Bonus ({sheet.currency})</span>
                <input className="sb-input mt-1.5" inputMode="decimal" value={fields.bonus} onChange={set("bonus")} /></label>
              <label className="block"><span className="sb-label">Deposit already received ({sheet.currency})</span>
                <input className="sb-input mt-1.5" inputMode="decimal" value={fields.deposit} onChange={set("deposit")} /></label>
            </fieldset> : null}
            {editable && isOwner && sheet.acceptedDeal ? <div className="space-y-1">
              <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => void saveDealTerms()}>Save payout terms to deal</button>
              <p className="text-xs text-[var(--text-muted)]">Record the agreed deal type, door share, and any fixed bonus. Keep conditional bonuses for show-night review.</p>
            </div> : null}
            {editable && sheet.showHasEnded && !sheet.merch.currencyMismatch && recordedMerch !== savedMerch ? <label className="flex items-center gap-2">
              <input type="checkbox" className="min-h-11 min-w-11" checked={includeMerch} disabled={busy} onChange={(event) => setMerchChoice(event.target.checked)} />
              Include recorded merch sales ({money(recordedMerch)})
            </label> : null}
            {sheet.merch?.currencyMismatch ? <p className="text-xs text-amber-100">Review merch sold in another currency before including it.</p> : null}
            {!locked && sheet.agreedDepositMinor != null ? <p className="text-xs text-[var(--text-muted)]">The deal asked for a {money(sheet.agreedDepositMinor)} deposit. Enter it above only once it has arrived.</p> : null}
            {preview?.ok ? (
              <dl className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--border-subtle)] p-3" data-testid="settlement-sheet-preview">
                {usesDoor(fields.type) ? <><dt>Door after costs</dt><dd>{money(preview.doorNetMinor)}</dd><dt>Band share of door</dt><dd>{money(preview.doorShareMinor)}</dd></> : null}
                <dt>Deal pays</dt><dd>{money(preview.dealGrossMinor)}{preview.versusPaid ? ` (the ${preview.versusPaid} was more)` : ""}</dd>
                <dt>Still to collect tonight</dt><dd>{money(Math.max(0, preview.dueAtShowMinor - (sheet.balanceReceivedMinor ?? 0)))}</dd>
                {preview.depositOverMinor ? <><dt>Deposit over the deal</dt><dd>{money(preview.depositOverMinor)}</dd></> : null}
              </dl>
            ) : null}
            <dl className="grid grid-cols-2 gap-1">
              {sheet.settlement && sheet.grossMinor != null ? <><dt>{readFinalized ? "Finalized gross" : "Saved gross"}</dt><dd>{money(sheet.grossMinor)}</dd></> : null}
              <dt>Merch included</dt><dd>{money(previewNet == null ? savedMerch : draftMerch)}</dd>
              <dt>{sheet.settlement && !readFinalized ? "Saved show expenses" : "Show expenses"}</dt><dd>{money(sheet.expenseMinor)}</dd>
              {sheet.settlement && sheet.netMinor != null ? <><dt>{readFinalized ? "Finalized net" : "Saved net to split"}</dt><dd>{money(sheet.netMinor)}</dd></> : null}
              {previewNet != null ? <><dt>Estimated net to split</dt><dd>{money(previewNet)}</dd></> : null}
            </dl>
            {!locked && sheet.settlement && currentExpenseMinor != null && currentExpenseMinor !== sheet.expenseMinor ? (
              <p className="text-xs text-amber-100">Current show expenses are {money(currentExpenseMinor)}. Review the change before saving or finalizing.</p>
            ) : null}
            {sheet.otherCurrencyExpenses ? <p className="text-xs text-amber-100">{sheet.otherCurrencyExpenses} expense(s) in another currency are not counted here.</p> : null}
            {sheet.grossEditedByHand ? <p className="text-xs text-amber-100">The settlement gross was changed by hand after this sheet was saved. Saving the sheet again replaces it.</p> : null}
            {memberShares.length ? (
              <ul className="space-y-1" aria-label="Member shares">
                {memberShares.map((split) => (
                  <li key={split.bandMemberId} className="flex justify-between gap-2">
                    <span>{split.name} · {split.basisPoints / 100}%</span>
                    <span>{split.amountMinor == null ? "-" : money(split.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-[var(--text-muted)]">{sheet.splitsReason ?? "No member splits yet."}</p>}
            {editable && sheet.members.length > 0 ? (
              <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => {
                const equal = equalActiveMemberSplits(sheet.members.map(({ id }) => ({ id, active: true })));
                setMemberPercents(Object.fromEntries(equal.map((split) => [split.bandMemberId, String(split.basisPoints / 100)])));
              }}>Split equally</button>
            ) : null}
            {editable && sheet.splits.length > 0 && sheet.members.length > 0 && memberPercents === null ? (
              <button type="button" className="sb-btn-secondary" disabled={busy} onClick={() => {
                setMemberPercents(Object.fromEntries(sheet.splits.map((split) => [split.bandMemberId, String(split.basisPoints / 100)])));
              }}>Edit member shares</button>
            ) : null}
            {editable && sheet.members.length > 0 && (!sheet.splits.length || memberPercents !== null) ? (
              <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
                <legend className="sb-label">Member shares (%)</legend>
                {sheet.members.map((member) => (
                  <label key={member.id} className="block">
                    <span className="sb-label">{member.name}</span>
                    <input className="sb-input mt-1.5" inputMode="decimal" value={memberPercents?.[member.id] ?? ""}
                      onChange={(event) => {
                        const value = event.target.value;
                        setMemberPercents((current) => ({ ...current, [member.id]: value }));
                      }} />
                  </label>
                ))}
              </fieldset>
            ) : null}
            {editable && !sheet.splits.length && !sheet.members.length ? <p className="text-xs text-[var(--text-muted)]">Add active members on the Band page to assign shares.</p> : null}
            {editable ? <button type="submit" className="sb-btn-primary min-h-11" disabled={busy}>{busy ? "Saving…" : "Save settlement sheet"}</button> : null}
          </form>
          {loadOutKey && editable && sheet.settlement ? (
            isOwner ? <div className="mt-3 space-y-2">
              <p className="text-xs text-[var(--text-muted)]">{dirty || currentExpenseMinor !== sheet.expenseMinor
                ? "Save and review your changes before finalizing."
                : "Finalizing locks expenses and shares and adds them to the ledger. Nobody is paid here."}</p>
              <button type="button" className="sb-btn-secondary min-h-11"
                disabled={busy || dirty || currentExpenseMinor !== sheet.expenseMinor || !sheet.settlement.updatedAt}
                onClick={() => void finalize()}>Finalize settlement</button>
            </div> : <p className="mt-3 text-sm">An owner finalizes the settlement.</p>
          ) : null}
          </>
        ) : eventId && !error ? <p role="status" className="mt-3 text-sm">Loading settlement sheet…</p> : null}
        {message ? <p role="status" className="mt-3 text-sm">{message}</p> : null}
        {error ? <p role="alert" className="mt-3 text-sm text-amber-100">{error} {!sheet ? <button type="button" className="min-h-11 underline" onClick={() => setRevision((value) => value + 1)}>Reload sheet</button> : null}</p> : null}
      </section>
    </SurfaceCard>
  );
}
