import assert from "node:assert/strict";
import test from "node:test";
import * as shared from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const sheet = (patch = {}) => ({
  event: { id: "e1", title: "Example Hall show" }, settlement: null, currency: "USD",
  terms: { type: "guarantee", guaranteeMinor: 40000, depositReceivedMinor: null }, termsSource: "deal", agreedDepositMinor: 10000,
  merchAppliedMinor: 0, expenses: [{ id: "x1", description: "Example gas", amountMinor: 2500 }], otherCurrencyExpenses: 0, expenseMinor: 2500,
  grossMinor: 40000, netMinor: 37500, grossEditedByHand: false,
  splits: [{ bandMemberId: "m1", name: "Example One", basisPoints: 5000, amountMinor: 18750 }, { bandMemberId: "m2", name: "Example Two", basisPoints: 5000, amountMinor: 18750 }],
  splitsReason: null, members: [], ...patch
});
const shows = [{ id: "e1", title: "Example Hall show", type: "gig", startsAt: "2027-06-02T01:00:00Z", timezone: "America/Chicago" }, { id: "r1", title: "Example rehearsal", type: "rehearsal" }];

function load(requests, respond, globals = {}) {
  let component;
  let effect;
  let cleanup;
  const module = loadWebModule("../src/app/(app)/operations/settlement-sheet-card.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@storyboard/ui": { SurfaceCard: "section" },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial), useEffect: (callback) => { effect = callback; } }
    },
    globals: { Intl, ...globals }
  });
  component = mountComponent(module.SettlementSheetCard);
  return {
    component,
    module,
    async loadSheet(props, id = "e1") {
      input(component.render(props), "Show").props.onChange({ target: { value: id } });
      return this.runLoadEffect(props);
    },
    async runLoadEffect(props) {
      component.render(props);
      cleanup?.();
      cleanup = effect();
      await new Promise(setImmediate);
      return component.render(props);
    }
  };
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method ?? "GET", init?.json ?? null])));
const input = (tree, label) => elements(elements(tree).find(({ type, props }) => type === "label" && text({ type, props }).startsWith(label)))
  .find(({ type }) => type === "input" || type === "select");

test("choosing a show loads its sheet, previews the deal, and saves the terms as a draft", async () => {
  const requests = [];
  const card = load(requests, async (_path, init) => init?.method === "PUT"
    ? sheet({ termsSource: "saved", terms: init.json.deal, settlement: { id: "s1", status: "draft" } })
    : sheet());
  const { component } = card;
  let saves = 0;
  const props = { artistId: "test-band", canManage: true, shows, settlements: [], onSaved: () => { saves++; } };
  let tree = component.render(props);
  const options = elements(tree).filter(({ type }) => type === "option").map(({ props: p }) => p.value);
  assert.deepEqual(options, ["", "e1"], "only gigs are offered");
  const gig = elements(tree).find(node => node.type === "option" && node.props.value === "e1");
  assert.match(text(gig), /Example Hall show · .*Jun 1, 2027, 8:00 PM CDT/);
  assert.match(text(tree), /Nothing is paid or sent\./);
  tree = await card.loadSheet(props);
  assert.match(text(tree), /Filled in from the accepted deal/);
  assert.equal(input(tree, "Guarantee").props.value, "400.00");
  assert.match(text(tree), /asked for a\s+\$100\.00\s+deposit/);
  assert.match(text(elements(tree).find(({ props: p }) => p?.["data-testid"] === "settlement-sheet-preview")), /Deal pays\s+\$400\.00/);

  input(tree, "Deal").props.onChange({ target: { value: "guarantee_vs_door" } });
  tree = component.render(props);
  input(tree, "Door take").props.onChange({ target: { value: "1000" } });
  input(component.render(props), "House costs").props.onChange({ target: { value: "100" } });
  input(component.render(props), "Band share").props.onChange({ target: { value: "62.5" } });
  input(component.render(props), "Deposit already").props.onChange({ target: { value: "100" } });
  tree = component.render(props);
  const preview = text(elements(tree).find(({ props: p }) => p?.["data-testid"] === "settlement-sheet-preview"));
  assert.match(preview, /Door after costs\s+\$900\.00/);
  assert.match(preview, /Band share of door\s+\$562\.50/);
  assert.match(preview, /Deal pays\s+\$562\.50\s+\(the door was more\)/);
  assert.match(preview, /Still to collect tonight\s+\$462\.50/);

  elements(tree).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [
    ["test-band", "/settlement-sheets/e1", "GET", null],
    ["test-band", "/settlement-sheets/e1", "PUT", { currency: "USD", expectedUpdatedAt: null, deal: {
      type: "guarantee_vs_door", guaranteeMinor: 40000, doorGrossMinor: 100000, doorCostsMinor: 10000, doorSplitBasisPoints: 6250, depositReceivedMinor: 10000
    } }]
  ]);
  tree = component.render(props);
  assert.match(text(elements(tree).find(({ props: p }) => p?.role === "status")), /saved as a draft\.\s+Nothing was paid or sent\./);
  assert.match(text(tree), /Example One\s+·\s+50\s+%\s+\$187\.50/);
  assert.equal(saves, 1);
});

test("a draft sheet shows the saved shares and flags a later expense", async () => {
  const card = load([], async () => sheet({
    settlement: { id: "s1", status: "draft" }, termsSource: "saved",
    grossMinor: 50000, expenseMinor: 0, netMinor: 50000, grossEditedByHand: true,
    splits: [
      { bandMemberId: "m1", name: "Example One", basisPoints: 6000, amountMinor: 30000 },
      { bandMemberId: "m2", name: "Example Two", basisPoints: 4000, amountMinor: 20000 }
    ]
  }));
  const tree = await card.loadSheet({ artistId: "test-band", canManage: true, shows, settlements: [], onSaved() {} });
  assert.match(text(tree), /Deal pays\s+\$400\.00/);
  assert.match(text(tree), /Saved gross\s+\$500\.00/);
  assert.match(text(tree), /Saved show expenses\s+\$0\.00/);
  assert.match(text(tree), /Saved net to split\s+\$500\.00/);
  assert.match(text(tree), /Example One\s+·\s+60\s+%\s+\$300\.00/);
  assert.match(text(tree), /Current show expenses are\s+\$25\.00/);
});

test("bad figures are refused before any save, and a finalized or read-only sheet has no save button", async () => {
  const requests = [];
  const card = load(requests, async () => sheet({ terms: null, termsSource: null, splits: [], splitsReason: "No active member has a default split yet. Choose the splits on this sheet." }));
  const { component, module } = card;
  const props = { artistId: "test-band", canManage: true, shows, settlements: [], onSaved() {} };
  let tree = await card.loadSheet(props);
  assert.match(text(tree), /No deal terms on file/);
  assert.match(text(tree), /No active member has a default split yet/);
  elements(tree).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(requests.length, 1, "no PUT without a guarantee");
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /Enter the guarantee from the deal\./);

  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(module.percentToBasisPoints("101")), { ok: false, message: "Enter the band's share as a percent from 0 to 100." });
  assert.deepEqual(plain(module.percentToBasisPoints("33.33")), { ok: true, basisPoints: 3333 });
  assert.equal(module.percentToBasisPoints("1.234").ok, false);
  assert.equal(module.dealFromFields({ type: "guarantee", guarantee: "12.345", doorGross: "", doorCosts: "", share: "", deposit: "" }).ok, false);

  const locked = load([], async () => sheet({ settlement: { id: "s1", status: "finalized" } }));
  tree = await locked.loadSheet(props);
  assert.match(text(tree), /This settlement is\s+finalized\s+\./);
  assert.match(text(tree), /Finalized gross\s+\$400\.00/);
  assert.match(text(tree), /Finalized net\s+\$375\.00/);
  assert.doesNotMatch(text(tree), /Still to collect tonight/);
  assert.equal(elements(tree).some(({ type, props: p }) => type === "button" && p.type === "submit"), false);

  const viewer = load([], async () => sheet());
  const viewerProps = { ...props, canManage: false };
  tree = await viewer.loadSheet(viewerProps);
  assert.equal(elements(tree).some(({ type, props: p }) => type === "button" && p.type === "submit"), false);
});

test("finalization hides the loaded draft and reloads the selected show's recorded figures", async () => {
  let status = "draft";
  const requests = [];
  const card = load(requests, async () => sheet({ settlement: { id: "s1", status } }));
  const props = { artistId: "test-band", canManage: true, shows, settlements: [], onSaved() {} };
  await card.loadSheet(props);
  status = "finalized";
  const updated = { ...props, settlements: [{ status, event: { id: "e1" } }] };
  assert.doesNotMatch(text(card.component.render(updated)), /Save settlement sheet/);
  assert.match(text(await card.runLoadEffect(updated)), /Finalized net/);
  assert.deepEqual(sent(requests), [
    ["test-band", "/settlement-sheets/e1", "GET", null],
    ["test-band", "/settlement-sheets/e1", "GET", null]
  ]);
});

test("a sheet with no default shares lets the operator assign and save a split", async () => {
  const requests = [];
  const card = load(requests, async (_path, init) => sheet({
    settlement: { id: "s1", status: "draft" },
    splits: (init?.json?.splits ?? []).map((split) => ({ ...split, name: split.bandMemberId === "m1" ? "Example One" : "Example Two", amountMinor: 37500 * split.basisPoints / 10000 })),
    splitsReason: "No active member has a default split yet. Choose the splits on this sheet.",
    members: [{ id: "m1", name: "Example One" }, { id: "m2", name: "Example Two" }]
  }));
  const props = { artistId: "test-band", canManage: true, shows, settlements: [], onSaved() {} };
  const { component } = card;
  const submit = () => elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  const tree = await card.loadSheet(props);
  input(tree, "Example One").props.onChange({ target: { value: "60" } });
  input(component.render(props), "Example Two").props.onChange({ target: { value: "30" } });
  submit();
  assert.match(text(component.render(props)), /Member splits must total 100%/);
  assert.equal(requests.length, 1);

  input(component.render(props), "Example Two").props.onChange({ target: { value: "40" } });
  submit();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests)[1][3].splits, [{ bandMemberId: "m1", basisPoints: 6000 }, { bandMemberId: "m2", basisPoints: 4000 }]);

  elements(component.render(props)).find(({ type, props: p }) => type === "button" && p.children === "Edit member shares").props.onClick();
  assert.equal(input(component.render(props), "Example One").props.value, "60");
  input(component.render(props), "Example One").props.onChange({ target: { value: "50" } });
  input(component.render(props), "Example Two").props.onChange({ target: { value: "50" } });
  submit();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests)[2][3].splits, [{ bandMemberId: "m1", basisPoints: 5000 }, { bandMemberId: "m2", basisPoints: 5000 }]);
});


test("post-show terms and merch prefill the draft while the actual door take is left open", async () => {
  const requests = [];
  const card = load(requests, async () => sheet({
    terms: { type: "guarantee_plus_door", guaranteeMinor: 40000, doorSplitBasisPoints: 6000, bonusMinor: 7500 },
    acceptedDeal: { id: "d1", updatedAt: "2031-04-02T00:00:00Z", memoVersion: 3 },
    showHasEnded: true, merch: { grossMinor: 5000, currencyMismatch: false }, merchSuggestedMinor: 5000
  }));
  const props = { artistId: "test-band", canManage: true, isOwner: true, shows, settlements: [], onSaved() {} };
  let tree = await card.loadSheet(props);
  assert.equal(input(tree, "Deal").props.value, "guarantee_plus_door");
  assert.equal(input(tree, "Band share").props.value, "60");
  assert.equal(input(tree, "Bonus").props.value, "75.00");
  assert.equal(input(tree, "Door take").props.value, "");
  assert.equal(input(tree, "Include recorded merch sales").props.checked, true);
  input(tree, "Door take").props.onChange({ target: { value: "500" } });
  tree = card.component.render(props);
  assert.match(text(tree), /Estimated net to split\s+\$800\.00/);
  assert.match(text(tree), /Example One\s+·\s+50\s+%\s+\$400\.00/);
  elements(tree).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(sent(requests).at(-1)[3].includeRecordedMerch, true);
  assert.equal(sent(requests).at(-1)[3].deal.bonusMinor, 7500);
});

test("copy settlement summary is a 44px clipboard action with a manual fallback", async () => {
  let copied = "";
  const requests = [];
  const recorded = sheet({
    event: { id: "e1", title: "Example Hall show", startsAt: "2026-12-13T01:30:00.000Z", timezone: "America/Chicago" }
  });
  const card = load(requests, async () => recorded, {
    navigator: { clipboard: { writeText: async (value) => { copied = value; } } }
  });
  const props = { artistId: "test-band", canManage: false, shows, settlements: [], onSaved() {} };
  let tree = await card.loadSheet(props);
  const button = elements(tree).find((node) => node.props?.["data-testid"] === "copy-settlement-summary");
  assert.equal(text(button), "Copy settlement summary");
  assert.match(button.props.className, /min-h-11/);
  assert.equal(button.props.type, "button");
  await button.props.onClick();
  tree = card.component.render(props);
  assert.match(copied, /Example Hall show/);
  assert.match(copied, /Dec 12, 2026/);
  assert.match(copied, /Net: \$375\.00/);
  assert.equal(copied.includes("@"), false);
  assert.match(text(tree), /Settlement summary copied\. Nothing was sent\./);
  assert.equal(requests.length, 1);

  const manual = load([], async () => recorded, {
    navigator: { clipboard: { writeText: async () => { throw new Error("clipboard unavailable"); } } }
  });
  const blocked = await manual.loadSheet(props);
  await elements(blocked).find((node) => node.props?.["data-testid"] === "copy-settlement-summary").props.onClick();
  const fallback = manual.component.render(props);
  const box = elements(fallback).find((node) => node.type === "textarea");
  assert.match(text(fallback), /Select and copy the settlement summary\. Nothing was sent\./);
  assert.match(box.props.value, /Net: \$375\.00/);
  assert.match(box.props.className, /min-h-11/);
  assert.match(box.props.className, /min-w-0/);
  assert.equal(box.props.readOnly, true);
});
