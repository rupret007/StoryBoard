import assert from "node:assert/strict";
import { test } from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

let component;
const { OfferCheckCard, ShowForecastBlock } = loadWebModule("../src/app/(app)/booking-inbox/offer-check-card.tsx", {
  imports: {
    "@storyboard/ui": { Badge: "span" },
    "./counter-offer-drafter": { CounterOfferDrafter: function CounterOfferDrafter() { return null; } },
    "@/lib/api": { scopedApiFetch: () => async () => ({}) },
    "@/lib/observability/band-events": { captureBandEvent() { return { sent: false }; } },
    "next/link": { default: "a" },
    "next/navigation": { useRouter: () => ({ refresh() {} }) },
    react: { useState: (initial) => component.useState(initial), useEffect() {} }
  }
});
component = mountComponent(OfferCheckCard);

const base = {
  id: "example-reply", source: "campaign", version: "a".repeat(64), draftBlocked: null, draftWaiting: false,
  evaluation: {
    verdict: "fair", currency: "USD", dealKind: "guarantee", takeHome: null, payout: null, minimumTakeHomeMinor: null,
    reasons: [], assumptions: [], risks: [], history: null, members: [], nextStep: { kind: "accept" }
  }
};
const text = (node) => {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node?.props ? text(node.props.children) : "";
};
const render = (forecast) => component.render({ check: { ...base, ...(forecast === undefined ? {} : { forecast }) }, artistId: "test-band", canManage: true });
// The harness does not expand nested components, so render the forecast block from the card's tree.
const block = (tree) => {
  const node = elements(tree).find(({ type }) => type === ShowForecastBlock);
  return node ? node.type(node.props) : undefined;
};
// The text helper joins children with spaces; collapse them the way a browser lays out inline text.
const copyOf = (tree) => text(block(tree)).replace(/\s+/g, " ").replace(/ ([.,:;)])/g, "$1").replace(/\( /g, "(");

test("no forecast field renders no forecast block", () => {
  assert.equal(block(render(undefined)), undefined);
  assert.equal(block(render(null)), undefined);
});

test("thin data says there are not enough past shows, with the count and no numbers for the show", () => {
  const tree = render({ policy: "show_forecast_internal_v1", status: "not_enough", comparables: 2, minimum: 3, message: "Not enough past shows to forecast yet" });
  const copy = copyOf(tree);
  assert.match(copy, /Show forecast/);
  assert.match(copy, /Not enough past shows to forecast yet\. 2 comparable shows so far; 3 needed\./);
  assert.doesNotMatch(copy, /tickets|\$/);
});

test("a populated forecast shows low / likely / high, the count, and the comparables used", () => {
  const tree = render({
    policy: "show_forecast_internal_v1", status: "ready", method: "m", currency: "USD",
    draw: { low: 84, likely: 100, high: 132, n: 3 },
    bandNet: { low: 40000, likely: 40000, high: 40000, n: 3 },
    comparables: [{ when: "Spring 2026", night: "weekend", room: "same venue", capacity: "100-249" }]
  });
  const copy = copyOf(tree);
  assert.match(copy, /low \/ likely \/ high/);
  assert.match(copy, /Forecast paid draw: 84 \/ 100 \/ 132 tickets, from 3 past shows/);
  // Equal points still render as a range, never one number.
  assert.match(copy, /Forecast band take-home: \$400\.00 \/ \$400\.00 \/ \$400\.00, from 3 past shows/);
  assert.match(copy, /Spring 2026 · weekend · same venue · 100-249/);
  const summary = elements(block(tree)).find(({ type }) => type === "summary");
  assert.match(summary.props.className, /min-h-11/);
});
