"use client";

import { Badge } from "@storyboard/ui";
import type { Settlement } from "@/lib/types";
import { merchMoney } from "./merch-cards";

type Mutate = (path: string, json: unknown, method?: string, signal?: AbortSignal) => Promise<unknown>;

export function SettlementRow({ settlement, canManage, isOwner, busy, save }: { settlement: Settlement; canManage: boolean; isOwner: boolean; busy: boolean; save: Mutate }) {
  const { id, status, currency, grossMinor, netMinor, merch } = settlement;
  const draft = status === "draft" || status === "ready";
  const merchTotals = "mismatchedCurrency" in merch ? null : merch;
  function addMerch() {
    if (!merchTotals) return;
    // The server records how much merch is already in the gross and only adds the rest, so a repeat click cannot double count.
    const nextGross = grossMinor + merchTotals.pendingMinor;
    if (window.confirm(`Change settlement gross from ${merchMoney(grossMinor, currency)} to ${merchMoney(nextGross, currency)}?`)) {
      void save(`/settlements/${id}/merch`, {}).catch(() => { /* Workspace displays the error. */ });
    }
  }
  function finalize() {
    // The API records show_settled, so the browser does not count it a second time.
    void save(`/settlements/${id}/finalize`, { expectedUpdatedAt: settlement.updatedAt })
      .catch(() => { /* Workspace displays the error. */ });
  }
  return <div id={`settlement-${id}`} className="flex scroll-mt-20 flex-col gap-3 rounded-lg border border-[var(--border)] p-3 sm:flex-row sm:items-center">
    <div className="min-w-0 flex-1"><p className="font-medium [overflow-wrap:anywhere]">{settlement.event.title}</p>
      <p className="text-xs text-[var(--text-muted)]">Gross {merchMoney(grossMinor, currency)}</p>
      <p className="text-xs text-[var(--text-muted)]">Net {currency} {(netMinor / 100).toFixed(2)}</p>
      <p className="text-xs text-[var(--text-muted)]">{merchTotals
        ? `Merch sold at this show: ${merchMoney(merchTotals.grossMinor, currency)} (${merchTotals.units} ${merchTotals.units === 1 ? "item" : "items"})`
        : "Merch sales include a currency different from the settlement."}</p>
      {merchTotals && merchTotals.appliedMinor > 0 ? <p className="text-xs text-[var(--text-muted)]">{merchTotals.pendingMinor > 0 ? `${merchMoney(merchTotals.appliedMinor, currency)} of merch is already in the gross; ${merchMoney(merchTotals.pendingMinor, currency)} sold since is not.` : "All of this merch is already included in the gross."}</p> : null}
    </div>
    {draft ? <div className="flex flex-wrap gap-2">
      {canManage && merchTotals && merchTotals.pendingMinor > 0
        ? <button type="button" className="sb-btn-secondary" disabled={busy} onClick={addMerch}>Add merch to gross</button>
        : null}
      {isOwner && canManage ? <button type="button" className="sb-btn-secondary" disabled={busy || !settlement.updatedAt}
        onClick={finalize}>Finalize PDF</button>
        : <p className="text-xs text-[var(--text-muted)]">An owner finalizes the settlement.</p>}
    </div> : <Badge className="w-fit" variant={status === "voided" ? "danger" : "success"}>{status}</Badge>}
  </div>;
}
