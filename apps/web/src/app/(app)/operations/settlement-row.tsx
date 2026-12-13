"use client";

import { Badge } from "@storyboard/ui";
import { captureBandEvent } from "@/lib/observability/band-events";
import type { Settlement } from "@/lib/types";
import { merchMoney } from "./merch-cards";

type Mutate = (path: string, json: unknown, method?: string, signal?: AbortSignal) => Promise<unknown>;

/**
 * The sign of the net the server finalized, or null when the response does not
 * show a finalized settlement with a whole-number net. Finalize recomputes the
 * net from the expenses recorded at that moment, so the row on screen can be stale.
 */
export function finalizedNetOutcome(saved: unknown): "net_positive" | "net_zero" | "net_negative" | null {
  if (!saved || typeof saved !== "object") return null;
  const { status, netMinor } = saved as { status?: unknown; netMinor?: unknown };
  if (status !== "finalized" || typeof netMinor !== "number" || !Number.isSafeInteger(netMinor)) return null;
  return netMinor > 0 ? "net_positive" : netMinor < 0 ? "net_negative" : "net_zero";
}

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
    void save(`/settlements/${id}/finalize`, { expectedUpdatedAt: settlement.updatedAt })
      .then((saved) => {
        // Only the sign of the net leaves the browser, never the amount, title or date.
        const outcome = finalizedNetOutcome(saved);
        if (outcome) captureBandEvent("show_settled", { status: "finalized", outcome });
      })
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
    </div> : <Badge variant="success">finalized</Badge>}
  </div>;
}
