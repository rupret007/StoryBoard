import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const row = (patch = {}) => ({
  settlementId: "s1", bandMemberId: "m1", memberName: "Example One", show: "Example Hall show", showDate: "2026-11-20", finalizedOn: "2026-11-21",
  currency: "USD", amountMinor: 15001, paidOn: null, method: null, note: null, ...patch
});
const owedList = { today: "2026-12-03", owed: [row()], paid: [], owedByMember: [{ bandMemberId: "m1", memberName: "Example One", currency: "USD", owedMinor: 15001 }] };
const paidList = { today: "2026-12-03", owed: [], paid: [row({ paidOn: "2026-12-02", method: "bank_transfer", note: "Example note" })], owedByMember: [] };
const defaults = { artistId: "test-band", canManage: true, isOwner: false, settlements: [], onPayoutChanged() {} };

function load(requests, respond) {
  let component;
  const effects = [];
  const { PayoutsCard } = loadWebModule("../src/app/(app)/operations/payouts-card.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@storyboard/ui": { SurfaceCard: "section" },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial), useEffect: (effect) => effects.push(effect) }
    },
    globals: { Intl }
  });
  component = mountComponent(PayoutsCard);
  return { component, effects };
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && text({ type, props }) === label);
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method ?? "GET", init?.json ?? null])));
const field = (tree, label) => elements(elements(tree).find(({ type, props }) => type === "label" && text({ type, props }).startsWith(label)))
  .find(({ type }) => type === "input" || type === "select");

test("owed shares load, a payout is recorded with date and method, and the copy says no money moved", async () => {
  const requests = [];
  const { component, effects } = load(requests, async (path) => (path.endsWith("/paid") ? paidList : owedList));
  let changes = 0;
  const props = { ...defaults, onPayoutChanged: () => { changes++; } };
  component.render(props);
  effects[0]();
  await new Promise(setImmediate);
  let tree = component.render(props);
  assert.match(text(tree), /Example One\s+\$150\.01\s+owed/);
  assert.match(text(tree), /it does not move money/);
  button(tree, "Record payout").props.onClick();
  tree = component.render(props);
  assert.equal(field(tree, "Paid on").props.value, "2026-12-03");
  assert.equal(field(tree, "Paid on").props.max, "2026-12-03");
  assert.equal(field(tree, "Paid on").props.min, "2026-11-21");
  field(tree, "Paid on").props.onChange({ target: { value: "2026-12-02" } });
  field(component.render(props), "How").props.onChange({ target: { value: "bank_transfer" } });
  field(component.render(props), "Note").props.onChange({ target: { value: " Example note " } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [
    ["test-band", "/member-payouts", "GET", null],
    ["test-band", "/member-payouts/s1/m1/paid", "POST", { paidOn: "2026-12-02", method: "bank_transfer", note: "Example note" }]
  ]);
  tree = component.render(props);
  assert.match(text(elements(tree).find(({ props: p }) => p?.role === "status")), /Recorded \$150\.01 paid to Example One\.\s+StoryBoard did not move any money\./);
  assert.match(text(tree), /Bank transfer/);
  assert.match(text(tree), /Example note/);
  assert.equal(changes, 1);
  assert.equal(button(tree, "Undo"), undefined, "only owners see Undo");
});

test("owners can undo; viewers get no controls; a failed load is not shown as nobody owed", async () => {
  const requests = [];
  const owner = load(requests, async (path) => (path.endsWith("/undo") ? owedList : paidList));
  let changes = 0;
  const props = { ...defaults, isOwner: true, onPayoutChanged: () => { changes++; } };
  owner.component.render(props);
  owner.effects[0]();
  await new Promise(setImmediate);
  button(owner.component.render(props), "Undo").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests).at(-1), ["test-band", "/member-payouts/s1/m1/undo", "POST", {}]);
  assert.match(text(owner.component.render(props)), /back to owed/);
  assert.equal(changes, 1);

  const viewer = load([], async () => owedList);
  const viewerProps = { ...props, canManage: false, isOwner: false };
  viewer.component.render(viewerProps);
  viewer.effects[0]();
  await new Promise(setImmediate);
  assert.equal(elements(viewer.component.render(viewerProps)).some(({ type }) => type === "button"), false);

  let loads = 0;
  const failing = load([], async () => {
    if (++loads === 1) throw new Error("Example failure");
    return owedList;
  });
  failing.component.render(props);
  failing.effects[0]();
  await new Promise(setImmediate);
  const tree = failing.component.render(props);
  assert.match(text(tree), /Payouts could not be loaded/);
  assert.doesNotMatch(text(tree), /Nobody is owed/);
  button(tree, "Reload payouts").props.onClick();
  failing.component.render(props);
  failing.effects.at(-1)();
  await new Promise(setImmediate);
  assert.ok(button(failing.component.render(props), "Record payout"));
});

test("opening another member's payout starts with a fresh record", async () => {
  const { component, effects } = load([], async () => ({
    ...owedList, owed: [row(), row({ bandMemberId: "m2", memberName: "Example Two" })]
  }));
  const props = { ...defaults, isOwner: true };
  component.render(props);
  effects[0]();
  await new Promise(setImmediate);
  button(component.render(props), "Record payout").props.onClick();
  field(component.render(props), "How").props.onChange({ target: { value: "bank_transfer" } });
  field(component.render(props), "Note").props.onChange({ target: { value: "Example first payout" } });
  button(component.render(props), "Record payout").props.onClick();
  const tree = component.render(props);
  assert.equal(field(tree, "How").props.value, "cash");
  assert.equal(field(tree, "Note").props.value, "");
});
