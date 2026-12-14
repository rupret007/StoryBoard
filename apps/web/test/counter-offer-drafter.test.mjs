import assert from "node:assert/strict";
import { test } from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function mount(respond = async () => ({ approvalId: "approval-1" })) {
  let component;
  const requests = [];
  const { CounterOfferDrafter } = loadWebModule("../src/app/(app)/booking-inbox/counter-offer-drafter.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@storyboard/ui": { Badge: "span" },
      "@/lib/api": { scopedApiFetch: (band) => async (path, init) => { requests.push([band, path, init]); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(CounterOfferDrafter);
  return { component, requests };
}

const input = {
  terms: { kind: "guarantee", guaranteeMinor: 30000, currency: "USD" },
  floor: { amountMinor: 50000, currency: "USD", approved: true },
  driveMinutes: 60, expensesMinor: 4000, date: "2027-03-13",
  members: [{ name: "Example Singer", basisPoints: 5000 }, { name: "Example Drummer", basisPoints: null }, { name: "Example Bassist", basisPoints: null }]
};
const counters = shared.counterOffers(input, shared.evaluateOffer(input));
const check = { id: "deal-1", source: "deal", version: "c".repeat(64) };

const raw = (node) => {
  if (Array.isArray(node)) return node.map(raw).join(" ");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node?.props ? raw(node.props.children) : "";
};
const text = (node) => raw(node).replace(/\s+/g, " ").trim();
const radios = (tree) => elements(tree).filter(({ type, props }) => type === "input" && props.type === "radio");
const button = (tree) => elements(tree).find(({ type }) => type === "button");
const option = (tree, tier) => elements(tree).find(({ props }) => props?.["data-testid"] === `counter-option-${tier}`);

test("three counters with take-home, the recommended one chosen, and only the chosen amount on the button", () => {
  const { component } = mount();
  const prepared = [];
  const props = { check, counters, artistId: "example-band", canPrepare: true, primary: true, onPrepared: () => prepared.push(true) };
  const tree = component.render(props);
  assert.deepEqual(radios(tree).map(({ props: radio }) => [radio.value, radio.checked]), [["safe", false], ["target", true], ["stretch", false]]);
  assert.match(text(option(tree, "safe")), /Safe\s+\$625\.00\s+Take-home \$501\.00/);
  assert.match(text(option(tree, "target")), /Target\s+Recommended\s+\$725\.00\s+Take-home \$601\.00/);
  assert.match(text(option(tree, "stretch")), /Stretch\s+\$850\.00\s+Take-home \$726\.00/);
  assert.match(text(tree), /take-home at or above its \$500\.00 floor\s+after \$124\.00 in estimated costs/);
  assert.match(text(tree), /Take-home per member at \$725\.00.*Example Singer\s+\$300\.50.*Example Drummer\s+\$150\.25.*Example Bassist\s+\$150\.25/);
  assert.match(text(tree), /The venue sees only the amount\. The counter waits in Approvals as a draft; nothing is sent\./);
  assert.equal(text(button(tree)), "Prepare target counter at $725.00");
  assert.match(button(tree).props.className, /\bsb-btn-primary\b.*\bmin-h-11\b/);
  assert.deepEqual(shared.showForecastTextLeaks(text(tree)), [], "no forecast copy on the drafter");
  assert.deepEqual(prepared, []);
});

test("choosing stretch updates the member math and the ask, then prepares only a tier", async () => {
  const { component, requests } = mount();
  const prepared = [];
  const props = { check, counters, artistId: "example-band", canPrepare: true, primary: false, onPrepared: () => prepared.push(true) };
  radios(component.render(props))[2].props.onChange();
  const tree = component.render(props);
  assert.equal(radios(tree)[2].props.checked, true);
  assert.match(text(tree), /Take-home per member at \$850\.00.*Example Singer\s+\$363\.00/);
  assert.match(text(tree), /About 15% above the \$725\.00 target/, "the 15% line names the option it steps from");
  const basis = elements(tree).filter(({ props }) => /^counter-basis-/.test(props?.["data-testid"] ?? ""));
  assert.deepEqual(basis.map(({ props }) => props["data-testid"]), ["counter-basis-safe", "counter-basis-target", "counter-basis-stretch"], "each option carries its own basis line");
  assert.ok(radios(tree).every((radio) => /^counter-basis-/.test(radio.props["aria-describedby"] ?? "")), "each choice is described by its basis");
  assert.equal(text(button(tree)), "Prepare stretch counter at $850.00");
  assert.match(button(tree).props.className, /\bsb-btn-secondary\b/);
  button(tree).props.onClick();
  assert.equal(button(component.render(props)).props.disabled, true, "disabled while preparing");
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [[
    "example-band", "/offer-check/deal/deal-1/prepare-counter", { method: "POST", json: { version: check.version, tier: "stretch" } }
  ]]);
  assert.deepEqual(prepared, [true]);
});

test("a refused counter shows the reason and does not claim a draft", async () => {
  const { component } = mount(async () => { throw new Error("The offer check changed. Refresh it before preparing a draft."); });
  const prepared = [];
  const props = { check, counters, artistId: "example-band", canPrepare: true, primary: true, onPrepared: () => prepared.push(true) };
  button(component.render(props)).props.onClick();
  await new Promise(setImmediate);
  const tree = component.render(props);
  const alert = elements(tree).find(({ props }) => props?.role === "alert");
  assert.ok(alert, "an alert is shown");
  assert.equal(button(tree).props.disabled, false);
  assert.deepEqual(prepared, []);
});

test("viewers, waiting drafts, and unknown travel: options stay readable, nothing to press, and the gap is said", () => {
  const { component, requests } = mount();
  const unknownTravel = shared.counterOffers({ ...input, driveMinutes: null }, shared.evaluateOffer({ ...input, driveMinutes: null }));
  const tree = component.render({ check, counters: unknownTravel, artistId: "example-band", canPrepare: false, primary: true, onPrepared() {} });
  assert.equal(button(tree), undefined);
  assert.equal(radios(tree).length, 3);
  assert.match(text(tree), /Travel isn’t known, so take-home leaves it out\./);
  assert.deepEqual(requests, []);
});

test("every option and the toggle are full 44px targets that wrap inside a phone", () => {
  const { component } = mount();
  const tree = component.render({ check, counters, artistId: "example-band", canPrepare: true, primary: true, onPrepared() {} });
  const summary = elements(tree).find(({ type }) => type === "summary");
  assert.match(summary.props.className, /\bmin-h-11\b/);
  for (const tier of shared.COUNTER_TIERS) assert.match(option(tree, tier).props.className, /\bmin-h-11\b.*\bmin-w-0\b/);
  assert.match(elements(tree).find(({ props }) => props?.className?.includes("sm:grid-cols-3")).props.className, /^grid gap-2 sm:grid-cols-3$/);
  assert.equal(elements(tree).find(({ type }) => type === "details").props.open, true);
});
