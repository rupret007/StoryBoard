import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function mountDeals() {
  const requests = [];
  let component;
  const children = Object.fromEntries([
    "conflict-warning", "time-off", "ledger-card", "settlement-sheet-card", "payouts-card", "advance-packet-card", "merch-cards",
    "my-availability", "catalog-import-form", "operations-show-control", "setlist-builder", "settlement-row"
  ].map((name) => [`./${name}`, {}]));
  const { OperationsClient } = loadWebModule("../src/app/(app)/operations/operations-client.tsx", {
    imports: {
      ...children,
      "@storyboard/shared": shared,
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span", EmptyState: "div" },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      "@/lib/api": { apiFetch: async (path, init) => { requests.push({ path, ...init }); } },
      react: { useState: (initial) => component.useState(initial), useEffect() {}, useTransition: () => [false, () => {}] }
    }
  });
  component = mountComponent(OperationsClient);
  const workspace = component.render({
    artistId: "example-band", accessState: "manage", initialTab: "deals", focusField: "money", focusEventId: "usd-show",
    initialEvents: [
      { id: "usd-show", title: "Example US show", type: "gig", status: "confirmed", currency: "USD", grossRevenueMinor: 48000 },
      { id: "cad-show", title: "Example Canada show", type: "gig", status: "confirmed", currency: "CAD", grossRevenueMinor: 32550 },
      { id: "blank-show", title: "Example show awaiting wrap-up", type: "gig", status: "confirmed", currency: "USD", grossRevenueMinor: null }
    ],
    initialDeals: [], initialInvoices: [], initialExpenses: [], initialSettlements: [], initialTemplates: [],
    initialReadiness: [], initialProjects: [], members: [{ id: "example-member", active: true }]
  });
  const deals = elements(workspace).find(({ type }) => type?.name === "Deals");
  component = mountComponent(deals.type);
  return { requests, render: (overrides = {}) => elements(component.render({ ...deals.props, ...overrides })) };
}

test("settled gigs show their records without an unavailable draft form", () => {
  const { render } = mountDeals();
  const event = { id: "show", title: "Example Hall", type: "gig", status: "completed" };
  const settlements = [{ id: "record", event, status: "voided" }];
  const card = render({ events: [event], settlements }).find(({ props }) => props.id === "ops-settlement");
  const contents = elements(card);
  assert.equal(contents.some(({ type }) => type === "form"), false);
  assert.equal(contents.find(({ props }) => props.settlement)?.props.settlement, settlements[0]);
});

test("changing the settlement show changes both the gross and the currency sent", async () => {
  const { requests, render } = mountDeals();
  const field = (label) => render().find(({ props }) => props?.["aria-label"]?.startsWith(label));
  const choice = (id) => field("Settlement event").props.onChange({ target: { value: id } });
  assert.equal(field("Settlement gross").props.value, "480.00");

  choice("cad-show");
  const gross = field("Settlement gross");
  assert.deepEqual([gross.props.value, gross.props["aria-label"]], ["325.50", "Settlement gross (CAD)"]);
  const form = render().find(({ type, props }) => type === "form" && elements(props.children).some(({ props: child }) => child?.["aria-label"] === "Settlement event"));
  form.props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{
    path: "/settlements", artistId: "example-band", method: "POST",
    json: { eventId: "cad-show", currency: "CAD", grossMinor: 32550, splits: [{ bandMemberId: "example-member", basisPoints: 10000 }] }
  }]);

  choice("blank-show");
  assert.equal(field("Settlement gross").props.value, "", "a show without recorded gross needs its own amount");

  choice("usd-show");
  field("Settlement gross").props.onChange({ target: { value: "490.00" } });
  choice("cad-show");
  assert.equal(field("Settlement gross").props.value, "325.50");
  choice("usd-show");
  assert.equal(field("Settlement gross").props.value, "490.00", "an unsaved edit stays with its show");
});
