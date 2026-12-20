"use client";

import { formatMinorAmount, type ShowInvoiceDraft } from "@storyboard/shared";
import { useState } from "react";
import "./invoice-print.css";

/** A draft to copy or print. No send, no payment link. */
export function InvoiceView({ draft }: { draft: ShowInvoiceDraft }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const text = `${draft.email.subject}\n\n${draft.email.body}`;
  const money = (minor: number | null) =>
    minor == null ? "Not known yet" : `${minor < 0 ? "-" : ""}${formatMinorAmount(Math.abs(minor), draft.currency)}`;

  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("manual");
    }
  }

  return (
    <div className="space-y-4">
      <div className="no-print space-y-2">
        <p className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 text-sm">{draft.notice}</p>
        {draft.missing.length ? (
          <ul className="text-sm text-[var(--text-secondary)]">{draft.missing.map((item) => <li key={item}>{item}</li>)}</ul>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="sb-btn-primary min-h-11" onClick={copyText}>Copy email text</button>
          <button type="button" className="sb-btn-secondary min-h-11" onClick={() => window.print()}>Print / save as PDF</button>
        </div>
        <p role="status" className="text-sm text-[var(--text-secondary)]">
          {copyState === "copied" ? "Copied. Paste it into your own email." : copyState === "manual" ? "Select and copy the email text below." : null}
        </p>
      </div>

      <article data-testid="invoice-draft" className="invoice-sheet min-w-0 space-y-5 rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface-1)] p-5">
        <header className="space-y-1">
          <h2 className="text-xl font-semibold [overflow-wrap:anywhere]">{draft.payee.name}</h2>
          <p className="text-sm text-[var(--text-secondary)] [overflow-wrap:anywhere]">
            {draft.kind === "invoice" ? "Invoice" : "Deposit request"} {draft.number} · {draft.issuedOn} · Draft
          </p>
        </header>
        <div className="grid gap-4 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <h3 className="font-semibold">Bill to</h3>
            {[draft.billTo.name, draft.billTo.organization, draft.billTo.address, draft.billTo.email]
              .map((line, index) => line ? <p key={index} className="[overflow-wrap:anywhere]">{line}</p> : null)}
            {draft.billTo.name || draft.billTo.organization || draft.billTo.email ? null : <p>Not recorded</p>}
          </div>
          <div className="min-w-0">
            <h3 className="font-semibold">Show</h3>
            <p className="[overflow-wrap:anywhere]">{draft.show.title}</p>
            <p>{draft.show.date ?? "Date not set"}</p>
            {draft.show.venue ? <p className="[overflow-wrap:anywhere]">{draft.show.venue}</p> : null}
          </div>
        </div>
        <ul className="divide-y divide-[var(--border)] border-y border-[var(--border)] text-sm">
          {draft.lineItems.map((item) => (
            <li key={item.label} className="flex min-w-0 justify-between gap-3 py-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">{item.label}</span>
              <span className="tabular-nums">{money(item.amountMinor)}</span>
            </li>
          ))}
        </ul>
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between gap-3">
            <dt>{draft.kind === "invoice" ? "Total" : "Deposit requested"}</dt>
            <dd className="font-semibold tabular-nums">{money(draft.totalMinor)}</dd>
          </div>
          {draft.depositMinor != null && draft.depositMinor > draft.depositReceivedMinor && draft.kind === "invoice" ? (
            <div className="flex justify-between gap-3">
              <dt>Deposit{draft.depositDueOn ? `, due ${draft.depositDueOn}` : ""}</dt>
              <dd className="tabular-nums">{money(draft.depositMinor)}</dd>
            </div>
          ) : null}
          {draft.kind === "invoice" ? (
            <div className="flex justify-between gap-3">
              <dt>Balance due{draft.balanceDueOn ? ` ${draft.balanceDueOn}` : ""}</dt>
              <dd className="font-semibold tabular-nums">{money(draft.balanceMinor)}</dd>
            </div>
          ) : draft.depositDueOn ? (
            <div className="flex justify-between gap-3"><dt>Due</dt><dd>{draft.depositDueOn}</dd></div>
          ) : null}
        </dl>
        <p className="text-sm [overflow-wrap:anywhere]">Please make payment to {draft.payee.name}.</p>
      </article>

      <div className="no-print">
        <label className="block">
          <span className="sb-label">Email text</span>
          <textarea readOnly rows={12} className="sb-input mt-1.5 w-full min-w-0" value={text} />
        </label>
      </div>
    </div>
  );
}
