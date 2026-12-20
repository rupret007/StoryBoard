"use client";

import { MEMBER_PAYOUT_METHODS, MEMBER_PAYOUT_METHOD_LABELS, type MemberPayoutMethod } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useEffect, useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";
import type { Settlement } from "@/lib/types";

export type PayoutRow = {
  settlementId: string; bandMemberId: string; memberName: string; show: string; showDate: string | null; finalizedOn: string | null;
  currency: string; amountMinor: number; paidOn: string | null; method: MemberPayoutMethod | null; note: string | null;
};
export type PayoutList = { today: string; owed: PayoutRow[]; paid: PayoutRow[]; owedByMember: { bandMemberId: string; memberName: string; currency: string; owedMinor: number }[] };

const key = (row: PayoutRow) => `${row.settlementId}:${row.bandMemberId}`;
const path = (row: PayoutRow, action: "paid" | "undo") => `/member-payouts/${encodeURIComponent(row.settlementId)}/${encodeURIComponent(row.bandMemberId)}/${action}`;
const money = (currency: string, minor: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
const message = (cause: unknown, fallback: string) =>
  cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;

/** Who is still owed their share of finalized shows, and a record of payouts. Records only; nothing is paid from here. */
export function PayoutsCard({ artistId, canManage, isOwner, settlements, settlementId, onPayoutChanged }: { artistId: string; canManage: boolean; isOwner: boolean; settlements?: Settlement[]; settlementId?: string; onPayoutChanged?: () => void }) {
  const [list, setList] = useState<PayoutList | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [paidOn, setPaidOn] = useState("");
  const [method, setMethod] = useState<MemberPayoutMethod>("cash");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    const filter = settlementId ? `?settlementId=${encodeURIComponent(settlementId)}` : "";
    scopedApiFetch(artistId)<PayoutList>(`/member-payouts${filter}`, { cache: "no-store" })
      .then((loaded) => { if (!cancelled) setList(loaded); })
      .catch(() => { if (!cancelled) setLoadFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [artistId, busy, revision, settlements, settlementId]);

  async function record(event: FormEvent<HTMLFormElement>, row: PayoutRow) {
    event.preventDefault();
    if (!canManage || busy || loading) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const next = await scopedApiFetch(artistId)<PayoutList>(path(row, "paid"), {
        method: "POST", json: { paidOn, method, ...(note.trim() ? { note: note.trim() } : {}) }
      });
      if (!settlementId) setList(next);
      setOpen(null);
      setNote("");
      setStatus(`Recorded ${money(row.currency, row.amountMinor)} paid to ${row.memberName}. BandDuder did not move any money.`);
      onPayoutChanged?.();
    } catch (cause) {
      setError(message(cause, "Check the payout list before trying again."));
    } finally {
      setBusy(false);
    }
  }

  async function undo(row: PayoutRow) {
    if (!canManage || !isOwner || busy || loading) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const next = await scopedApiFetch(artistId)<PayoutList>(path(row, "undo"), { method: "POST", json: {} });
      if (!settlementId) setList(next);
      setStatus(`${row.memberName}'s payout for ${row.show} is back to owed.`);
      onPayoutChanged?.();
    } catch (cause) {
      setError(message(cause, "Check the payout list before trying again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard>
      <section className="[overflow-wrap:anywhere]" aria-labelledby="payouts-heading" data-testid="member-payouts">
        <h2 id="payouts-heading" className="font-semibold">Member payouts</h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">Each member&apos;s share of finalized shows. Record a payout after you pay someone. BandDuder keeps the record; it does not move money.</p>
        {loadFailed ? <p role="alert" className="mt-3 text-sm text-amber-100">Payouts could not be loaded. <button type="button" className="min-h-11 underline" onClick={() => setRevision((value) => value + 1)}>Reload payouts</button></p> : null}
        {list && !loadFailed ? (
          <>
            {list.owedByMember.length ? (
              <ul className="mt-3 space-y-1 text-sm" aria-label="Owed by member">
                {list.owedByMember.map((total) => (
                  <li key={`${total.bandMemberId}:${total.currency}`} className="flex justify-between gap-2">
                    <span>{total.memberName}</span><span>{money(total.currency, total.owedMinor)} owed</span>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-3 text-sm text-[var(--text-muted)]">{settlementId ? "No outstanding shares for this show." : "Nobody is owed from finalized shows."}</p>}
            {list.owed.length ? (
              <ul className="mt-4 space-y-2 text-sm" aria-label="Owed shares">
                {list.owed.map((row) => (
                  <li key={key(row)} className="rounded-lg border border-[var(--border-subtle)] p-2">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span>{row.memberName} · {row.show}{row.showDate ? ` (${row.showDate})` : ""}</span>
                      <span>{money(row.currency, row.amountMinor)}</span>
                    </div>
                    {canManage && open !== key(row) ? (
                      <button type="button" className="sb-btn-secondary mt-2 min-h-11" disabled={busy || loading} onClick={() => {
                        setOpen(key(row));
                        setPaidOn(list.today);
                        setMethod("cash");
                        setNote("");
                        setError("");
                        setStatus("");
                      }}>Record payout</button>
                    ) : null}
                    {canManage && open === key(row) ? (
                      <form className="mt-2 grid gap-2 sm:grid-cols-3" onSubmit={(event) => void record(event, row)}>
                        <label className="block"><span className="sb-label">Paid on</span>
                          <input className="sb-input mt-1" type="date" required min={row.finalizedOn ?? undefined} max={list.today} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} /></label>
                        <label className="block"><span className="sb-label">How</span>
                          <select className="sb-select mt-1" value={method} onChange={(event) => setMethod(event.target.value as MemberPayoutMethod)}>
                            {MEMBER_PAYOUT_METHODS.map((value) => <option key={value} value={value}>{MEMBER_PAYOUT_METHOD_LABELS[value]}</option>)}
                          </select></label>
                        <label className="block"><span className="sb-label">Note (optional)</span>
                          <input className="sb-input mt-1" maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} /></label>
                        <div className="flex gap-2 sm:col-span-3">
                          <button type="submit" className="sb-btn-primary min-h-11" disabled={busy || loading}>{busy ? "Saving…" : "Save payout record"}</button>
                          <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => setOpen(null)}>Cancel</button>
                        </div>
                      </form>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {list.paid.length ? (
              <>
                <h3 className="mt-4 text-sm font-semibold">Recorded payouts</h3>
                <ul className="mt-2 space-y-1 text-sm" aria-label="Recorded payouts">
                  {list.paid.map((row) => (
                    <li key={key(row)} className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <p>{row.memberName} · {row.show} · {money(row.currency, row.amountMinor)} · {row.paidOn}{row.method ? ` · ${MEMBER_PAYOUT_METHOD_LABELS[row.method]}` : ""}</p>
                        {row.note ? <p className="text-xs text-[var(--text-muted)]">{row.note}</p> : null}
                      </div>
                      {canManage && isOwner ? <button type="button" className="sb-btn-secondary min-h-11" disabled={busy || loading} onClick={() => void undo(row)}>Undo</button> : null}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        ) : !loadFailed ? <p role="status" className="mt-3 text-sm text-[var(--text-muted)]">Loading payouts…</p> : null}
        {status ? <p role="status" className="mt-3 text-sm">{status}</p> : null}
        {error ? <p role="alert" className="mt-3 text-sm text-amber-100">{error}</p> : null}
      </section>
    </SurfaceCard>
  );
}
