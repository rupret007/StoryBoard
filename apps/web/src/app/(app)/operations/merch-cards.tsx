"use client";

import { MONEY_MINOR_MAX, parseCount, parseCurrencyToMinor } from "@storyboard/shared";
import { Badge, SurfaceCard } from "@storyboard/ui";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";

type ItemLabel = { name: string; variant: string | null };
export type MerchItem = ItemLabel & {
  id: string; priceMinor: number; currency: string; onHand: number; active: boolean;
  lowStockAt: number | null; lowStock: boolean;
};
export type MerchSale = { id: string; item: ItemLabel; quantity: number; unitPriceMinor: number };
export type MerchSummary = { units: number; grossMinor: number; currency: string };
export type ShowMerch = { items: MerchItem[]; sales: MerchSale[]; summary: MerchSummary };

const input = "sb-input min-h-11";
const button = "sb-btn-secondary min-h-11";
const countInput = { type: "number", step: 1, max: MONEY_MINOR_MAX, required: true };
const thresholdInput = { type: "number", step: 1, min: 0, max: 100000, name: "lowStockAt" };
const thresholdLabel = "Alert when stock is at or below";
const itemLabel = ({ name, variant }: ItemLabel) => variant ? `${name} · ${variant}` : name;
export const merchMoney = (minor: number, currency: string) =>
  /^[a-z]{3}$/i.test(currency)
    ? new Intl.NumberFormat("en-US", {
      style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2
    }).format(minor / 100)
    : `${currency} ${(minor / 100).toFixed(2)}`;

function useMerchMutation(artistId: string) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [error, setError] = useState("");
  async function save(path: string, method: string, json?: unknown, form?: HTMLFormElement) {
    setSaving(true);
    setError("");
    try {
      await apiFetch(path, { artistId, method, json });
      form?.reset();
      startRefresh(() => router.refresh());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Merch could not be updated.");
    } finally {
      setSaving(false);
    }
  }
  return { busy: saving || refreshing, error, setError, save };
}

export function MerchInventory({ artistId, canManage, items }: { artistId: string; canManage: boolean; items: MerchItem[] | null }) {
  const { busy, error, setError, save } = useMerchMutation(artistId);
  const lowItems = items?.filter((item) => item.lowStock).sort((a, b) => a.onHand - b.onHand || a.name.localeCompare(b.name)) ?? [];
  function addItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const price = parseCurrencyToMinor(String(fields.get("price")), { empty: "reject" });
    const count = parseCount(String(fields.get("onHand")));
    if (!price.ok) return setError(price.message);
    if (!count.ok) return setError(count.message);
    const threshold = fields.get("lowStockAt");
    void save("/merch/items", "POST", {
      name: fields.get("name"), variant: fields.get("variant"), priceMinor: price.amountMinor, onHand: count.value ?? 0,
      lowStockAt: threshold === "" ? undefined : Number(threshold)
    }, event.currentTarget);
  }
  return <SurfaceCard id="merch" className="min-w-0 space-y-3">
    <h2 className="font-semibold">Merch</h2>
    {lowItems.length > 0 ? <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-sm text-amber-100 [overflow-wrap:anywhere]">
      {lowItems.length} {lowItems.length === 1 ? "item" : "items"} running low: {lowItems.map(({ name, variant, onHand }) =>
        `${name}${variant ? ` (${variant})` : ""} – ${onHand} left`).join(", ")}
    </p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {items === null ? <p role="alert">Merch inventory could not be loaded. Refresh to try again.</p> : <>
      {canManage ? <form className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4" onSubmit={addItem}>
        <label className="min-w-0">Name<input className={input} name="name" maxLength={120} required /></label>
        <label className="min-w-0">Size or variant (optional)<input className={input} name="variant" maxLength={80} /></label>
        <label className="min-w-0">Price (USD)<input className={input} name="price" inputMode="decimal" required /></label>
        <label className="min-w-0">Starting count<input className={input} name="onHand" {...countInput} min={0} defaultValue={0} /></label>
        <div className="min-w-0">
          <label htmlFor="merch-create-low-stock">{thresholdLabel}</label>
          <input id="merch-create-low-stock" className={input} {...thresholdInput} />
        </div>
        <button className={button} disabled={busy}>Add item</button>
      </form> : null}
      {items.length === 0 ? <p>No merch yet — add your first item to start counting sales.</p> : <table className="w-full table-fixed text-left text-sm">
        <thead><tr><th scope="col" className="w-2/5">Item</th><th scope="col">Price</th><th scope="col" className="w-1/4">On hand</th></tr></thead>
        {items.map((item) => <tbody key={item.id} className="border-t border-[var(--border)]">
          <tr>
            <th scope="row" className="py-2 pr-2 font-medium [overflow-wrap:anywhere]">{itemLabel(item)}{!item.active ? <span className="block text-xs">Inactive</span> : null}</th>
            <td className="pr-2 [overflow-wrap:anywhere]">{merchMoney(item.priceMinor, item.currency)}</td>
            <td className="[overflow-wrap:anywhere]">{item.onHand}{item.lowStock ? <div><Badge variant="warning">Low stock</Badge></div> : null}</td>
          </tr>
          {canManage ? <tr><td colSpan={3} className="space-y-2 pb-2">
            <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
              event.preventDefault();
              const count = Number(new FormData(event.currentTarget).get("onHand"));
              void save(`/merch/items/${encodeURIComponent(item.id)}`, "PATCH", { onHand: count }, event.currentTarget);
            }}>
              <label className="w-28">New count<input className={input} aria-label={`New count for ${itemLabel(item)}`} name="onHand" {...countInput} min={0} /></label>
              <button className={button} disabled={busy}>Restock</button>
            </form>
            <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
              event.preventDefault();
              const threshold = new FormData(event.currentTarget).get("lowStockAt");
              void save(`/merch/items/${encodeURIComponent(item.id)}`, "PATCH", { lowStockAt: threshold === "" ? null : Number(threshold) });
            }}>
              <div className="min-w-0">
                <label htmlFor={`merch-low-stock-${item.id}`}>{thresholdLabel}</label>
                <input key={item.lowStockAt} id={`merch-low-stock-${item.id}`} className={input}
                  {...thresholdInput} defaultValue={item.lowStockAt ?? ""} />
              </div>
              <button className={button} disabled={busy}>Save alert threshold</button>
            </form>
          </td></tr> : null}
        </tbody>)}
      </table>}
    </>}
  </SurfaceCard>;
}

export function MerchSales({ artistId, eventId, canManage, data }: { artistId: string; eventId: string; canManage: boolean; data: ShowMerch | null }) {
  const { busy, error, save } = useMerchMutation(artistId);
  const available = data?.items.filter((item) => item.active && item.onHand > 0) ?? [];
  return <SurfaceCard className="min-w-0 space-y-3">
    <h2 className="font-semibold">Merch sales</h2>
    {error ? <p role="alert">{error}</p> : null}
    {data === null ? <p role="alert">Merch sales could not be loaded. Refresh to try again.</p> : <>
      <p role="status">{data.summary.units} units sold · {merchMoney(data.summary.grossMinor, data.summary.currency)} gross</p>
      {canManage && available.length > 0 ? <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_5.5rem]" onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        void save("/merch/sales", "POST", { eventId, itemId: fields.get("itemId"), quantity: Number(fields.get("quantity")) });
      }}>
        <label className="min-w-0">Item<select className="sb-select min-h-11 w-full" name="itemId" required defaultValue="">
          <option value="" disabled>Choose an item</option>
          {available.map((item) => <option key={item.id} value={item.id}>{itemLabel(item)} ({item.onHand} on hand)</option>)}
        </select></label>
        <label>Quantity<input className={input} name="quantity" {...countInput} min={1} defaultValue={1} /></label>
        <button className={button} disabled={busy}>Record sale</button>
      </form> : canManage ? <a href="/operations#merch" className={button}>Manage inventory</a> : null}
      {data.sales.length === 0 ? <p>No merch sales recorded for this show.</p> : <ul className="divide-y divide-[var(--border)]">
        {data.sales.map((sale) => <li key={sale.id} className="flex items-center justify-between gap-2 py-2 text-sm">
          <span className="min-w-0 [overflow-wrap:anywhere]">{itemLabel(sale.item)} × {sale.quantity} · {merchMoney(sale.quantity * sale.unitPriceMinor, data.summary.currency)}</span>
          {canManage ? <button type="button" className={button} disabled={busy} onClick={() => void save(`/merch/sales/${encodeURIComponent(sale.id)}`, "DELETE")}>Undo</button> : null}
        </li>)}
      </ul>}
    </>}
  </SurfaceCard>;
}
