"use client";

import { Badge, SurfaceCard } from "@storyboard/ui";
import {
  SETTLEMENT_DEAL_TYPES,
  SETTLEMENT_DEAL_TYPE_LABELS,
  SHOW_EXPENSE_CATEGORIES,
  SHOW_EXPENSE_CATEGORY_LABELS,
  SHOW_MONEY_MISSING_COPY,
  parseCurrencyToMinor,
  showExpenseBucket,
  type SettlementDealType
} from "@storyboard/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { MerchSales, type ShowMerch } from "../../merch-cards";
import { PayoutsCard } from "../../payouts-card";
import { SettlementSheetCard } from "../../settlement-sheet-card";
import { ApiHttpError, scopedApiFetch } from "@/lib/api";
import {
  DEPOSIT_BADGES,
  dayValue,
  dollarsValue,
  moneyText,
  noonUtc,
  parsePercent,
  percentValue,
  type ShowMoneyResponse
} from "@/lib/money";

const PAYOUT_SOURCE_COPY = {
  settlement: "From the saved settlement splits.",
  member_defaults: "From each member's saved share.",
  equal: "Split equally between active members."
} as const;

const AMOUNT_FIELDS = [["guaranteeMinor", "guarantee"], ["bonusMinor", "bonus"], ["expectedDoorGrossMinor", "doorGross"], ["depositMinor", "deposit"]] as const;
const PERCENT_FIELDS = [["doorSplitBasisPoints", "doorShare"], ["agentCommissionBasisPoints", "agent"], ["merchHouseCutBasisPoints", "house"]] as const;
const DATE_FIELDS = [["depositDueAt", "depositDue"], ["balanceDueAt", "balanceDue"]] as const;

function Field({ label, name, value, type = "text", inputMode }: { label: string; name: string; value: string; type?: string; inputMode?: "decimal" }) {
  return (
    <label className="block min-w-0">
      <span className="sb-label">{label}</span>
      <input className="sb-input mt-1.5 min-h-11 w-full min-w-0" name={name} type={type} defaultValue={value} {...(inputMode ? { inputMode } : {})} />
    </label>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-[var(--text-muted)]">{label}</dt>
      <dd className="mt-1 break-words text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/** Deal, deposit, expenses, profit and member shares for one show. Records only; nothing is sent or charged. */
export function ShowMoneyCard({ artistId, canManage, isOwner, initial, merch, loadOut }: {
  artistId: string; canManage: boolean; isOwner: boolean; initial: ShowMoneyResponse; merch: ShowMerch | null; loadOut: boolean;
}) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  // Merch records and wrap-up changes refresh the server page in place.
  useEffect(() => { setView(initial); }, [initial]);
  const [dealType, setDealType] = useState<SettlementDealType | "">(initial.plan.dealType ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const { summary, plan, payouts } = view;
  const [showSheet, setShowSheet] = useState(loadOut || Boolean(initial.settlementId));
  const money = (minor: number | null, unknown?: string) => moneyText(minor, summary.currency, unknown);
  const api = scopedApiFetch(artistId);
  const eventPath = `/show-money/${encodeURIComponent(view.event.id)}`;

  async function run(done: string, work: () => Promise<ShowMoneyResponse>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const next = await work();
      setView(next);
      setDealType(next.plan.dealType ?? "");
      setMessage(done);
    } catch (failure) {
      if (failure instanceof ApiHttpError && failure.status === 409) {
        const next = await api<ShowMoneyResponse>(eventPath, { cache: "no-store" }).catch(() => null);
        if (next) setView(next);
      }
      setError(failure instanceof Error ? failure.message : "That change could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  const patch = (done: string, fields: Record<string, unknown>) =>
    run(done, async () => {
      const next = await api<ShowMoneyResponse>(eventPath, { method: "PATCH", json: { expectedUpdatedAt: view.event.updatedAt, ...fields } });
      // The day-of checkpoint also reads the show's terms and receipts.
      router.refresh();
      return next;
    });

  function saveDetails(submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    const form = new FormData(submit.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const changed: Record<string, unknown> = {};
    if ((dealType || null) !== plan.dealType) changed.dealType = dealType || null;
    const current = {
      guaranteeMinor: plan.guaranteeMinor, bonusMinor: plan.bonusMinor, expectedDoorGrossMinor: plan.doorGrossMinor, depositMinor: plan.depositMinor
    };
    for (const [key, name] of AMOUNT_FIELDS) {
      if (!form.has(name)) continue;
      const parsed = parseCurrencyToMinor(text(name));
      if (!parsed.ok) { setError(parsed.message); return; }
      if (parsed.amountMinor !== current[key]) changed[key] = parsed.amountMinor;
    }
    for (const [key, name] of PERCENT_FIELDS) {
      if (!form.has(name)) continue;
      const parsed = parsePercent(text(name));
      if (!parsed.ok) { setError(parsed.message); return; }
      if (parsed.basisPoints !== plan[key]) changed[key] = parsed.basisPoints;
    }
    for (const [key, name] of DATE_FIELDS) {
      const day = text(name);
      if (day !== dayValue(plan[key])) changed[key] = day ? noonUtc(day) : null;
    }
    if (!Object.keys(changed).length) { setError(""); setMessage("Nothing changed."); return; }
    void patch("Money details saved.", changed);
  }

  function recordReceipt(part: "deposit" | "balance", submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    const form = new FormData(submit.currentTarget);
    const parsed = parseCurrencyToMinor(String(form.get("amount") ?? ""), { empty: "reject", minMinor: 1 });
    const day = String(form.get("day") ?? "");
    if (!parsed.ok || !day) { setError(parsed.ok ? "Choose the date it arrived." : parsed.message); return; }
    void patch(part === "deposit" ? "Deposit recorded as received." : "Balance recorded as received.", {
      [`${part}ReceivedMinor`]: parsed.amountMinor, [`${part}ReceivedAt`]: noonUtc(day)
    });
  }

  function addExpense(submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    const element = submit.currentTarget;
    const form = new FormData(element);
    const parsed = parseCurrencyToMinor(String(form.get("amount") ?? ""), { empty: "reject", minMinor: 1 });
    if (!parsed.ok) { setError(parsed.message); return; }
    const category = String(form.get("category"));
    void run("Expense recorded.", async () => {
      await api("/expenses", { method: "POST", json: {
        eventId: view.event.id, category, description: String(form.get("description") ?? "").trim(),
        amountMinor: parsed.amountMinor, currency: summary.currency, incurredAt: view.event.startsAt ?? new Date().toISOString()
      } });
      element.reset();
      return api<ShowMoneyResponse>(eventPath, { cache: "no-store" });
    });
  }

  function saveShares(submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    const form = new FormData(submit.currentTarget);
    const shares = view.members.map((member) => {
      const parsed = parsePercent(String(form.get(member.id) ?? ""));
      return { bandMemberId: member.id, basisPoints: parsed.ok ? parsed.basisPoints ?? 0 : Number.NaN };
    });
    if (shares.some((share) => Number.isNaN(share.basisPoints))) { setError("Enter a percent from 0 to 100."); return; }
    if (shares.reduce((sum, share) => sum + share.basisPoints, 0) !== 10_000) { setError("Member shares must total 100%."); return; }
    void run("Member shares saved.", async () => {
      await api("/show-money/member-shares", { method: "PUT", json: { shares } });
      return api<ShowMoneyResponse>(eventPath, { cache: "no-store" });
    });
  }

  const depositBadge = DEPOSIT_BADGES[summary.deposit.status];
  const usesGuarantee = dealType !== "door_split";
  const usesDoor = dealType !== "" && dealType !== "guarantee";
  const today = new Date().toISOString().slice(0, 10);

  return (
    <section id="money" data-testid="show-money" aria-labelledby="show-money-title" className="scroll-mt-20">
      <SurfaceCard className="min-w-0 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="show-money-title" className="text-lg font-semibold">Settle up</h2>
          <Badge variant={summary.basis === "settled" ? "success" : "neutral"}>
            {summary.basis === "settled" ? summary.finalized ? "Finalized" : "Saved draft" : summary.basis === "projected" ? "Projected" : "Incomplete"}
          </Badge>
        </div>

        <p className="text-sm text-[var(--text-secondary)]">BandDuder records money and does not move money.</p>
        {message ? <p role="status" className="text-sm text-[var(--text-secondary)]">{message}</p> : null}
        {error ? <p role="alert" className="text-sm text-red-200">{error}</p> : null}

        <div className="space-y-2">
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Figure label="Gross" value={money(summary.grossMinor)} />
            <Figure label="Expenses" value={money(summary.expenseTotalMinor)} />
            <Figure label="Commission and house cut" value={money(summary.splitsTotalMinor)} />
            <Figure label="Profit" value={money(summary.profitMinor)} />
          </dl>
          <p className="text-xs text-[var(--text-muted)]">Profit is gross less expenses, agent commission and the house merch cut.</p>
          {view.currencyReviewMessage ? <p className="text-sm text-[var(--text-secondary)]">{view.currencyReviewMessage}</p> : null}
          {summary.missing.length ? <ul className="text-sm text-[var(--text-secondary)]">{summary.missing.map((key) => <li key={key}>{SHOW_MONEY_MISSING_COPY[key]}</li>)}</ul> : null}
          {summary.basis === "settled" ? <p className="text-sm text-[var(--text-secondary)]">The saved settlement sets the gross. Deal terms below do not change it.</p> : null}
        </div>

        <details open={!loadOut} className="min-w-0">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Deal and commission</summary>
        {canManage ? (
          <form key={view.event.updatedAt} onSubmit={saveDetails} className="space-y-3" aria-label="Deal and splits">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <label className="block min-w-0">
                <span className="sb-label">Deal type</span>
                <select className="sb-select mt-1.5 min-h-11 w-full" value={dealType} onChange={(change) => setDealType(change.target.value as SettlementDealType | "")}>
                  <option value="">Choose a deal type</option>
                  {SETTLEMENT_DEAL_TYPES.map((type) => <option key={type} value={type}>{SETTLEMENT_DEAL_TYPE_LABELS[type]}</option>)}
                </select>
              </label>
              {usesGuarantee ? <Field label={`Guarantee (${summary.currency})`} name="guarantee" inputMode="decimal" value={dollarsValue(plan.guaranteeMinor)} /> : null}
              {usesDoor ? <Field label="Band's door share (%)" name="doorShare" inputMode="decimal" value={percentValue(plan.doorSplitBasisPoints)} /> : null}
              {usesDoor ? <Field label={`Expected door take (${summary.currency})`} name="doorGross" inputMode="decimal" value={dollarsValue(plan.doorGrossMinor)} /> : null}
              <Field label={`Bonus (${summary.currency})`} name="bonus" inputMode="decimal" value={dollarsValue(plan.bonusMinor)} />
              <Field label={`Deposit (${summary.currency})`} name="deposit" inputMode="decimal" value={dollarsValue(plan.depositMinor)} />
              <Field label="Deposit due" name="depositDue" type="date" value={dayValue(plan.depositDueAt)} />
              <Field label="Balance due (blank means show day)" name="balanceDue" type="date" value={dayValue(plan.balanceDueAt)} />
              <Field label="Agent or booker commission (%)" name="agent" inputMode="decimal" value={percentValue(plan.agentCommissionBasisPoints)} />
              <Field label="House cut of merch (%)" name="house" inputMode="decimal" value={percentValue(plan.merchHouseCutBasisPoints)} />
            </div>
            <button type="submit" className="sb-btn-primary min-h-11" disabled={busy}>Save money details</button>
          </form>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">
            {plan.dealType ? SETTLEMENT_DEAL_TYPE_LABELS[plan.dealType] : "No deal type recorded"} · Guarantee {money(plan.guaranteeMinor, "not recorded")} · You have view access.
          </p>
        )}

        </details>

        <details open={!loadOut}>
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Payments · {money(summary.balance.dueMinor)} due</summary>
        <div className="grid gap-4 md:grid-cols-2">
          {(["deposit", "balance"] as const).map((part) => {
            const state = summary[part];
            const badge = part === "deposit" ? depositBadge : DEPOSIT_BADGES[summary.balance.status];
            const label = part === "deposit" ? "Deposit" : "Balance";
            const separateDates = part === "deposit" && summary.deposit.separateDates;
            const separateOverdue = separateDates && summary.deposit.status === "overdue";
            const unknownOverdue = separateOverdue && summary.deposit.overdueMinor == null;
            const receiptAmount = part === "balance" ? summary.balance.dueMinor || null
              : separateOverdue ? summary.deposit.overdueMinor
              : summary.deposit.outstandingMinor || summary.deposit.checkedOffMinor || null;
            return (
              <div key={part} data-testid={`show-money-${part}`} className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">{label}</h3>
                  <Badge variant={badge.variant}>{part === "balance" && summary.balance.status === "none" ? "Not known yet" : badge.label}</Badge>
                </div>
                <p className="text-sm text-[var(--text-secondary)]">
                  {part === "balance" ? "Still due" : unknownOverdue ? "Other deposits" : "Agreed"} {money(state.dueMinor, "not recorded")}
                  {state.dueOn && !separateDates ? ` · due ${state.dueOn}` : ""} · received {money(state.receivedMinor)}
                  {separateDates && state.dueOn ? (
                    <span className="block">
                      {summary.deposit.overdueMinor != null
                        ? `${money(summary.deposit.overdueMinor)} overdue. First due ${state.dueOn}.`
                        : unknownOverdue
                          ? `Deposit was due ${state.dueOn}. Amount not recorded.`
                          : `Next deposit due ${state.dueOn}.`}
                    </span>
                  ) : null}
                  {part === "deposit" && summary.deposit.status === "settled" ? " · deposit task checked off" : ""}
                </p>
                {canManage ? (
                  state.receivedOn ? (
                    <button type="button" className="sb-btn-secondary min-h-11" disabled={busy}
                      onClick={() => void patch(`${label} receipt removed.`, { [`${part}ReceivedMinor`]: null, [`${part}ReceivedAt`]: null })}>
                      Undo {part} receipt
                    </button>
                  ) : (
                    <form key={view.event.updatedAt} onSubmit={(submit) => recordReceipt(part, submit)} className="grid gap-3 sm:grid-cols-2" aria-label={`Record ${part}`}>
                      <Field label={`${label} received (${summary.currency})`} name="amount" inputMode="decimal"
                        value={dollarsValue(receiptAmount)} />
                      <Field label={`${label} date received`} name="day" type="date" value={today} />
                      <button type="submit" className="sb-btn-secondary min-h-11 sm:col-span-2" disabled={busy}>Record {part} received</button>
                    </form>
                  )
                ) : null}
              </div>
            );
          })}
        </div>

        </details>

        <details open={!loadOut} className="space-y-3">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Expenses · {money(summary.expenseTotalMinor)}</summary>
          {view.expenses.length ? (
            <ul className="space-y-2">
              {SHOW_EXPENSE_CATEGORIES.map((category) => {
                const rows = view.expenses.filter((expense) => showExpenseBucket(expense.category) === category);
                return rows.length ? (
                  <li key={category} className="text-sm">
                    <p className="font-medium">{SHOW_EXPENSE_CATEGORY_LABELS[category]} · {money(summary.expensesByCategory[category])}</p>
                    <ul className="text-[var(--text-secondary)]">
                      {rows.map((expense) => <li key={expense.id} className="[overflow-wrap:anywhere]">{expense.description} · {moneyText(expense.amountMinor, expense.currency)}</li>)}
                    </ul>
                  </li>
                ) : null;
              })}
            </ul>
          ) : <p className="text-sm text-[var(--text-secondary)]">No expenses recorded for this show.</p>}
          {summary.otherCurrencyExpenseCount ? <p className="text-sm text-[var(--text-secondary)]">{summary.otherCurrencyExpenseCount} in another currency, left out of the totals.</p> : null}
          {canManage && !summary.finalized ? (
            <form onSubmit={addExpense} className="grid gap-3 sm:grid-cols-3" aria-label="Add expense">
              <label className="block min-w-0">
                <span className="sb-label">Category</span>
                <select name="category" className="sb-select mt-1.5 min-h-11 w-full">
                  {SHOW_EXPENSE_CATEGORIES.map((category) => <option key={category} value={category}>{SHOW_EXPENSE_CATEGORY_LABELS[category]}</option>)}
                </select>
              </label>
              <label className="block min-w-0">
                <span className="sb-label">What it was</span>
                <input name="description" required className="sb-input mt-1.5 min-h-11 w-full min-w-0" />
              </label>
              <label className="block min-w-0">
                <span className="sb-label">Cost ({summary.currency})</span>
                <input name="amount" required inputMode="decimal" className="sb-input mt-1.5 min-h-11 w-full min-w-0" />
              </label>
              <button type="submit" className="sb-btn-secondary min-h-11 sm:col-span-3" disabled={busy}>Add expense</button>
            </form>
          ) : null}
        </details>

        <details open={!loadOut}>
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Merch · {merch ? moneyText(merch.summary.grossMinor, merch.summary.currency) : "Unavailable"}</summary>
          <MerchSales artistId={artistId} eventId={view.event.id} data={merch} canManage={canManage && !summary.finalized} />
        </details>

        <div className="space-y-3" data-testid="show-money-payouts">
          <h3 className="text-sm font-semibold">{payouts.source === "settlement" ? summary.finalized ? "Member take-home" : "Take-home from saved draft" : "Projected shares of profit"}</h3>
          {payouts.payouts.length ? (
            <ul className="space-y-1">
              {payouts.payouts.map((payout) => (
                <li key={payout.bandMemberId} className="flex min-w-0 justify-between gap-3 text-sm">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{payout.name} · {payout.basisPoints / 100}%</span>
                  <span className="tabular-nums">{money(payout.amountMinor)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="text-xs text-[var(--text-muted)]">{payouts.reason ?? (payouts.source ? PAYOUT_SOURCE_COPY[payouts.source] : "")}</p>
          {payouts.shortfallMinor ? <p className="text-sm text-[var(--text-secondary)]">This show is {money(payouts.shortfallMinor)} short, so nobody has a share.</p> : null}
          {isOwner && !summary.finalized && view.members.length && payouts.source !== "settlement" ? (
            <details>
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm underline">Change each member&apos;s share</summary>
              <form key={view.members.map((member) => member.defaultSplitBasisPoints).join(",")} onSubmit={saveShares} className="mt-2 grid gap-3 sm:grid-cols-2" aria-label="Member shares">
                {view.members.map((member) => (
                  <Field key={member.id} label={`${member.name} (%)`} name={member.id} inputMode="decimal" value={percentValue(member.defaultSplitBasisPoints)} />
                ))}
                <p className="text-xs text-[var(--text-muted)] sm:col-span-2">Shares apply to every show and must total 100%.</p>
                <button type="submit" className="sb-btn-secondary min-h-11 sm:col-span-2" disabled={busy}>Save member shares</button>
              </form>
            </details>
          ) : null}
        </div>

        {canManage && view.canInvoice ? (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Drafts</h3>
            <div className="flex flex-wrap gap-2">
              <Link className="sb-btn-secondary inline-flex min-h-11 items-center" href={`/operations/events/${view.event.id}/invoice`}>Open invoice draft</Link>
              <Link className="sb-btn-secondary inline-flex min-h-11 items-center" href={`/operations/events/${view.event.id}/invoice?kind=deposit_request`}>Deposit request draft</Link>
            </div>
            <p className="text-xs text-[var(--text-muted)]">Drafts only. BandDuder does not send invoices or take payments.</p>
          </div>
        ) : canManage ? <p className="text-sm text-[var(--text-secondary)]">Confirm the show to draft an invoice.</p> : null}
      </SurfaceCard>
      {canManage && view.canInvoice ? (
        <div className="mt-4 space-y-4">
          {showSheet ? (
            <SettlementSheetCard artistId={artistId} initialEventId={view.event.id} canManage={canManage} isOwner={isOwner}
              shows={[{ ...view.event, type: "gig" }]} settlements={[]}
              loadOutKey={JSON.stringify([view.event.updatedAt, view.expenses, view.members, merch?.summary])}
              onSaved={() => void run("", () => api<ShowMoneyResponse>(eventPath, { cache: "no-store" }))} />
          ) : (
            <button type="button" className="sb-btn-primary min-h-11 w-full" onClick={() => setShowSheet(true)}>Open settlement sheet</button>
          )}
          {summary.finalized && view.settlementId ? (
            <PayoutsCard artistId={artistId} canManage={canManage} isOwner={isOwner} settlementId={view.settlementId} />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
