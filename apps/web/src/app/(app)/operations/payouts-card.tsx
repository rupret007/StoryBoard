"use client";

import { MEMBER_PAYOUT_METHODS, MEMBER_PAYOUT_METHOD_LABELS, type MemberPayoutMethod } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useEffect, useState, type FormEvent } from "react";
import { scopedApiFetch } from "@/lib/api";

export type PayoutRow = {
  settlementId: string; bandMemberId: string; memberName: string; show: string; showDate: string | null; finalizedOn: string | null;
  currency: string; amountMinor: number; paidOn: string | null; method: MemberPayoutMethod | null; note: string | null;
};
export type PayoutList = { owed: PayoutRow[]; paid: PayoutRow[]; owedByMember: { bandMemberId: string; memberName: string; currency: string; owedMinor: number }[] };

const key = (row: PayoutRow) => `${row.settlementId}:${row.bandMemberId}`;
const path = (row: PayoutRow, action: "paid" | "undo") => `/member-payouts/${encodeURIComponent(row.settlementId)}/${encodeURIComponent(row.bandMemberId)}/${action}`;
const money = (currency: string, minor: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(minor / 100);
const message = (cause: unknown, fallback: string) =>
  cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string" && cause.message ? cause.message : fallback;

/** Who is still owed their share of finalized shows, and a record of payouts. Records only; nothing is paid from here. */
export function PayoutsCard({ artistId, canManage, isOwner, today }: { artistId: string | null; canManage: boolean; isOwner: boolean; today: string }) {
  const [list, setList] = useState<PayoutList | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [paidOn, setPaidOn] = useState(today);
  const [method, setMethod] = useState<MemberPayoutMethod>("cash");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!artistId) return;
    let cancelled = false;
    scopedApiFetch(artistId)<PayoutList>("/member-payouts")
      .then((loaded) => { if (!cancelled) setList(loaded); })
      .catch(() => { if (!cancelled) setLoadFailed(true); });
    return () => { cancelled = true; };
  }, [artistId]);

  async function record(event: FormEvent<HTMLFormElement>, row: PayoutRow) {
    event.preventDefault();
    if (!artistId || busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const next = await scopedApiFetch(artistId)<PayoutList>(path(row, "paid"), {
        method: "POST", json: { paidOn, method, ...(note.trim() ? { note: note.trim() } : {}) }
      });
      setList(next);
      setOpen(null);
      setNote("");
      setStatus(`Recorded ${money(row.currency, row.amountMinor)} paid to ${row.memberName}. StoryBoard did not move any money.`);
    } catch (cause) {
      setError(message(cause, "The payout was not recorded. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function undo(row: PayoutRow) {
    if (!artistId || busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      setList(await scopedApiFetch(artistId)<PayoutList>(path(row, "undo"), { method: "POST", json: {} }));
      setStatus(`${row.memberName}'s payout for ${row.show} is back to owed.`);
    } catch (cause) {
      setError(message(cause, "That did not work. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard>
      <section aria-labelledby="payouts-heading" data-testid="member-payouts">
        <h2 id="payouts-heading" className="font-semibold">Member payouts</h2>
        <p className="mt-1 text-xs text-[var(--text-muted)]">Each member&apos;s share of finalized shows. Record a payout after you pay someone. StoryBoard keeps the record; it does not move money.</p>
        {loadFailed ? <p role="alert" className="mt-3 text-sm text-amber-100">Payouts could not be loaded. A missing list does not mean nobody is owed.</p> : null}
        {list ? (
          <>
            {list.owedByMember.length ? (
              <ul className="mt-3 space-y-1 text-sm" aria-label="Owed by member">
                {list.owedByMember.map((total) => (
                  <li key={`${total.bandMemberId}:${total.currency}`} className="flex justify-between gap-2">
                    <span>{total.memberName}</span><span>{money(total.currency, total.owedMinor)} owed</span>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-3 text-sm text-[var(--text-muted)]">Nobody is owed from finalized shows.</p>}
            {list.owed.length ? (
              <ul className="mt-4 space-y-2 text-sm" aria-label="Owed shares">
                {list.owed.map((row) => (
                  <li key={key(row)} className="rounded-lg border border-[var(--border-subtle)] p-2">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span>{row.memberName} · {row.show}{row.showDate ? ` (${row.showDate})` : ""}</span>
                      <span>{money(row.currency, row.amountMinor)}</span>
                    </div>
                    {canManage && open !== key(row) ? (
                      <button type="button" className="sb-btn-secondary mt-2 min-h-11" disabled={busy} onClick={() => { setOpen(key(row)); setPaidOn(today); setError(""); }}>Record payout</button>
                    ) : null}
                    {canManage && open === key(row) ? (
                      <form className="mt-2 grid gap-2 sm:grid-cols-3" onSubmit={(event) => void record(event, row)}>
                        <label className="block"><span className="sb-label">Paid on</span>
                          <input className="sb-input mt-1" type="date" required max={today} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} /></label>
                        <label className="block"><span className="sb-label">How</span>
                          <select className="sb-select mt-1" value={method} onChange={(event) => setMethod(event.target.value as MemberPayoutMethod)}>
                            {MEMBER_PAYOUT_METHODS.map((value) => <option key={value} value={value}>{MEMBER_PAYOUT_METHOD_LABELS[value]}</option>)}
                          </select></label>
                        <label className="block"><span className="sb-label">Note (optional)</span>
                          <input className="sb-input mt-1" maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} /></label>
                        <div className="flex gap-2 sm:col-span-3">
                          <button type="submit" className="sb-btn-primary min-h-11" disabled={busy}>{busy ? "Saving…" : "Save payout record"}</button>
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
                      <span>{row.memberName} · {row.show} · {money(row.currency, row.amountMinor)} · {row.paidOn}{row.method ? ` · ${MEMBER_PAYOUT_METHOD_LABELS[row.method]}` : ""}</span>
                      {isOwner ? <button type="button" className="sb-btn-secondary min-h-11" disabled={busy} onClick={() => void undo(row)}>Undo</button> : null}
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
