"use client";

import { MONEY_MINOR_MAX } from "@storyboard/shared";
import { SurfaceCard } from "@storyboard/ui";
import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import { apiFetch, publicApiBaseUrl } from "@/lib/api";
import type { Settlement } from "@/lib/types";

type Member = {
  bandMemberId: string;
  name: string;
  active: boolean;
  earnedMinor: number;
  reimbursedMinor: number;
  paidMinor: number;
  advancedMinor: number;
  adjustmentMinor: number;
  balanceMinor: number;
};

type Line = {
  id: string;
  date: string;
  kind: string;
  show: string | null;
  amountMinor: number;
  runningBalanceMinor: number;
  note: string | null;
  manual: boolean;
};

export function ledgerMoneyFormatter(currency: string) {
  // Ledger amounts and CSV use a fixed scale of 100 minor units.
  const formatter = new Intl.NumberFormat("en-US", {
    style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2
  });
  return (minor: number) => formatter.format(minor / 100);
}
const kinds = ["payment", "reimbursement", "advance", "adjustment"];
const memberPath = (id: string) => `/ledger/members/${encodeURIComponent(id)}`;
const recorded = (row: Member) => row.earnedMinor || row.reimbursedMinor || row.paidMinor || row.advancedMinor || row.adjustmentMinor;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Ledger request failed.";

export function LedgerCard({ artistId, canManage, settlements }: { artistId: string; canManage: boolean; settlements: Settlement[] }) {
  const [currencies, setCurrencies] = useState<string[] | null>(["USD"]);
  const [currency, setCurrency] = useState("USD");
  const [summaryResult, setSummary] = useState<{ currency: string; rows: Member[]; empty: boolean } | null>(null);
  const [selected, setSelected] = useState("");
  const [detailResult, setDetail] = useState<{ currency: string; id: string; lines: Line[] } | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const options = { artistId, cache: "no-store" as const };
  const currencyQuery = `?currency=${encodeURIComponent(currency)}`;
  const csvUrl = `${publicApiBaseUrl()}/ledger/export.csv${currencyQuery}&artistId=${encodeURIComponent(artistId)}`;
  const summary = summaryResult?.currency === currency ? summaryResult : null;
  const detail = detailResult?.currency === currency && detailResult.id === selected ? detailResult : null;
  const formatLedgerMoney = ledgerMoneyFormatter(currency);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const codes = await apiFetch<string[]>("/ledger/currencies", { artistId, signal: controller.signal, cache: "no-store" });
        if (controller.signal.aborted) return;
        setCurrencies(codes);
        setCurrency((current) => codes.includes(current) ? current : "USD");
      } catch {
        if (controller.signal.aborted) return;
        setCurrencies(null);
        setCurrency("USD");
      }
    }
    void load();
    return () => controller.abort();
  }, [artistId, revision, settlements]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { artistId, signal: controller.signal, cache: "no-store" as const };
    async function load() {
      const rows = await apiFetch<Member[]>(`/ledger/members${currencyQuery}`, options);
      let empty = !settlements.some((row) => row.status === "finalized" && row.currency.toUpperCase() === currency) && !rows.some(recorded);
      if (empty) {
        // Signed adjustments can cancel out. Check for activity before showing the empty state.
        const histories = await Promise.all(rows.map((row) => apiFetch<Line[]>(`${memberPath(row.bandMemberId)}${currencyQuery}`, options)));
        empty = histories.every((lines) => lines.length === 0);
      }
      if (!controller.signal.aborted) setSummary({ currency, rows, empty });
    }
    void load().catch((error) => { if (!controller.signal.aborted) setError(errorMessage(error)); });
    return () => controller.abort();
  }, [artistId, currency, currencyQuery, revision, settlements]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void apiFetch<Line[]>(`${memberPath(selected)}${currencyQuery}`, { artistId, signal: controller.signal, cache: "no-store" })
      .then((lines) => { if (!controller.signal.aborted) setDetail({ currency, id: selected, lines }); })
      .catch((error) => { if (!controller.signal.aborted) setError(errorMessage(error)); });
    return () => controller.abort();
  }, [artistId, currency, currencyQuery, revision, selected, settlements]);

  async function change(path: string, method: string, json?: unknown) {
    setBusy(true);
    setError("");
    try {
      await apiFetch(path, { ...options, method, json });
      setRevision((value) => value + 1);
      return true;
    } catch (error) {
      setError(errorMessage(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const kind = fields.get("kind");
    const amount = String(fields.get("amount")).trim();
    const amountMinor = Math.round(Number(amount) * 100);
    if (!/^-?\d+(?:\.\d{1,2})?$/.test(amount) || amountMinor === 0 ||
        amountMinor > MONEY_MINOR_MAX || amountMinor < -MONEY_MINOR_MAX - 1 ||
        (kind !== "adjustment" && amountMinor < 0)) {
      setError(`Enter a positive ${currency} amount with up to two decimal places. Adjustments can also be negative.`);
      return;
    }
    if (await change("/ledger/entries", "POST", {
      bandMemberId: fields.get("member"), kind, amountMinor, currency, occurredOn: fields.get("date"),
      note: fields.get("note") || undefined
    })) form.reset();
  }

  async function download(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    setError("");
    try {
      const response = await fetch(csvUrl, { credentials: "include", cache: "no-store", headers: { "x-artist-id": artistId } });
      if (!response.ok) throw new Error("The ledger could not be downloaded. Try again.");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = response.headers.get("content-disposition")?.match(/"(ledger-\d{4}-\d{2}-\d{2}\.csv)"/)?.[1] ?? "ledger.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError(errorMessage(error));
    }
  }

  return <SurfaceCard>
    <section aria-labelledby="ledger-heading" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="ledger-heading" className="font-semibold">Ledger</h2>
        <a className="sb-btn-secondary" href={csvUrl} onClick={download}>Download CSV</a>
      </div>
      <div className="w-full max-w-40">
        <label className="sb-label" htmlFor="ledger-currency">Currency</label>
        <select className="sb-select" id="ledger-currency" value={currency} disabled={busy} onChange={(event) => {
          setSummary(null);
          setDetail(null);
          setError("");
          setCurrency(event.currentTarget.value);
        }}>
          {(currencies ?? ["USD"]).map((code) => <option key={code} value={code}>{code}</option>)}
        </select>
      </div>
      {currencies === null && <p className="text-sm text-[var(--text-muted)]">Currency list unavailable. Showing USD.</p>}
      <p className="text-sm text-[var(--text-muted)]">Balances are kept separately per currency. StoryBoard never converts between currencies.</p>
      {error && <p role="alert" className="text-sm text-red-300">{error} <button type="button" className="underline" onClick={() => { setError(""); setRevision((value) => value + 1); }}>Reload ledger</button></p>}
      {!summary && !error && <p role="status">Loading ledger…</p>}
      {summary?.empty && <p className="text-sm text-[var(--text-muted)]">No money recorded yet. Finalize a show settlement or add a payment.</p>}
      {!!summary?.rows.length && <table aria-label={`Member balances (${currency})`} className="w-full table-fixed text-left text-xs sm:text-sm [&_td]:py-2 [&_td]:pr-1 [&_td]:[overflow-wrap:anywhere]">
        <thead><tr><th scope="col">Member</th><th scope="col">Earned</th><th scope="col">Paid</th><th scope="col">Balance</th></tr></thead>
        <tbody>{summary.rows.map((row) => <tr key={row.bandMemberId} className="border-t border-[var(--border)]">
          <td><button type="button" className="text-left underline min-h-11" aria-expanded={selected === row.bandMemberId} onClick={() => {
            setDetail(null);
            setSelected(selected === row.bandMemberId ? "" : row.bandMemberId);
          }}>{row.name}</button>{!row.active && <span className="block text-[var(--text-muted)]">Inactive</span>}</td>
          <td>{formatLedgerMoney(row.earnedMinor)}</td><td>{formatLedgerMoney(row.paidMinor)}</td>
          <td className={row.balanceMinor > 0 ? "text-emerald-400" : row.balanceMinor < 0 ? "text-amber-300" : ""}>
            {formatLedgerMoney(row.balanceMinor)}
            {row.balanceMinor !== 0 && <span className="block">{row.balanceMinor > 0 ? "Band owes member" : "Member owes band"}</span>}
          </td>
        </tr>)}</tbody>
      </table>}
      {selected && <div className="space-y-2">
        <h3 className="font-medium [overflow-wrap:anywhere]">{summary?.rows.find((row) => row.bandMemberId === selected)?.name} activity</h3>
        {!detail ? <p className="text-sm">{error ? "Activity unavailable." : "Loading activity…"}</p> :
          !detail.lines.length ? <p className="text-sm">No entries for this member.</p> :
          <ul className="space-y-2">{detail.lines.map((line) => <li key={line.id} className="rounded-lg border border-[var(--border)] p-2 text-sm [overflow-wrap:anywhere]">
            <p><time>{line.date}</time> · <span className="capitalize">{line.kind}</span>{line.show && ` · ${line.show}`}</p>
            <p>{formatLedgerMoney(line.amountMinor)} · Running balance {formatLedgerMoney(line.runningBalanceMinor)}</p>
            {line.note && <p className="whitespace-pre-wrap">{line.note}</p>}
            {canManage && line.manual && <button type="button" className="sb-btn-secondary mt-2" disabled={busy} onClick={() => {
              if (window.confirm("Delete this ledger entry?")) void change(`/ledger/entries/${encodeURIComponent(line.id)}`, "DELETE");
            }}>Delete entry</button>}
          </li>)}</ul>}
      </div>}
      {canManage && !!summary?.rows.length && <form key={currency} aria-label="Record payment" className="grid min-w-0 gap-3 border-t border-[var(--border)] pt-4 sm:grid-cols-2" onSubmit={record}>
        <div className="min-w-0">
          <label className="sb-label" htmlFor="ledger-member">Member</label>
          <select className="sb-select" id="ledger-member" name="member" required defaultValue="">
            <option value="">Select member</option>
            {summary.rows.map((row) => <option key={row.bandMemberId} value={row.bandMemberId}>{row.name}</option>)}
          </select>
        </div>
        <div>
          <label className="sb-label" htmlFor="ledger-kind">Kind</label>
          <select className="sb-select capitalize" id="ledger-kind" name="kind" defaultValue="payment">
            {kinds.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
          </select>
        </div>
        <label><span className="sb-label">Amount ({currency})</span><input className="sb-input" name="amount" inputMode="decimal" required /></label>
        <label className="min-w-0"><span className="sb-label">Date</span><input className="sb-input min-w-0" type="date" name="date" required /></label>
        <label className="sm:col-span-2"><span className="sb-label">Note (optional)</span><input className="sb-input" name="note" maxLength={200} /></label>
        <button className="sb-btn-primary justify-self-start" disabled={busy}>Record payment</button>
      </form>}
    </section>
  </SurfaceCard>;
}
