import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

const { MerchInventory, MerchSales } = loadWebModule("../src/app/(app)/operations/merch-cards.tsx", { imports: {
  "@storyboard/ui": { Badge: "span", SurfaceCard: "section" },
  "next/navigation": { useRouter: () => ({ refresh() {} }) },
  "@/lib/api": { apiFetch: () => assert.fail("Rendering must not write") }
} });
const artistId = "test-band";
const item = { id: "example-tee", name: "Example Tee", variant: "M", priceMinor: 1500, currency: "USD", onHand: 3, active: true };
const render = (Component, props) => renderToStaticMarkup(createElement(Component, { artistId, ...props }));

test("inventory shows empty and inclusive low-stock states with read-only viewer rows", () => {
  assert.match(render(MerchInventory, { items: [], canManage: true }), /No merch yet — add your first item to start counting sales\./);
  const items = [item, { ...item, id: "example-cap", name: "Example Cap", onHand: 4 }];
  const viewer = render(MerchInventory, { items, canManage: false });
  assert.match(viewer, /id="merch".*Example Tee · M.*\$15\.00.*Low stock/);
  assert.equal(viewer.match(/Low stock/g)?.length, 1);
  assert.doesNotMatch(viewer, /<form|<input|<button/);
  assert.match(render(MerchInventory, { items, canManage: true }), /Add item.*Restock/);
});

test("day-of merch shows empty sales and gives Undo and record controls to editors only", () => {
  const data = { items: [item], sales: [], summary: { units: 0, grossMinor: 0, currency: "USD" } };
  const show = (canManage) => render(MerchSales, { eventId: "example-show", data, canManage });
  assert.match(show(true), /No merch sales recorded for this show\./);
  data.sales = [{ id: "example-sale", item, quantity: 2, unitPriceMinor: 1500 }];
  Object.assign(data.summary, { units: 2, grossMinor: 3000 });
  assert.match(show(false), /2 units sold · \$30\.00 gross.*Example Tee · M × 2/);
  assert.doesNotMatch(show(false), /<form|<button/);
  assert.match(show(true), /3 on hand.*Record sale.*Undo/);
});
