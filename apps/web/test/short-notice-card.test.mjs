import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

function load(requests, refreshes, respond) {
  let component;
  const { ShortNoticeCard } = loadWebModule("../src/app/(app)/booking-campaigns/short-notice-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(ShortNoticeCard);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && [props.children].flat().join("") === label);
const byType = (tree, type) => elements(tree).filter((node) => node.type === type);
const flush = () => new Promise(setImmediate);
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method ?? "GET", init?.json ?? null])));
const preview = (patch = {}) => ({ window: { start: "2026-12-04", end: "2026-12-06" }, dates: ["2026-12-05"], followUpDays: 1, venues: [], markets: [{ city: "Oklahoma City", venues: 2 }], ...patch });

test("pick how far out and a city, keep already-pitched venues unticked, and make a draft campaign", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes, async (path) => {
    if (path === "/short-notice?weeks=1") return preview();
    if (path === "/short-notice?weeks=1&city=Oklahoma%20City") return preview({ venues: [
      { prospectId: "p1", name: "Example Hall", city: "Oklahoma City", inOpenPitch: false },
      { prospectId: "p2", name: "Example Room", city: "Oklahoma City", inOpenPitch: true }
    ] });
    return { campaign: { name: "Oklahoma City short notice: Dec 5" } };
  });
  const props = { artistId: "test-band", canManage: true };
  button(component.render(props), "Find open nights").props.onClick();
  await flush();
  let tree = component.render(props);
  assert.match(text(tree), /Open nights: Sat, Dec 5\. Follow-ups after 1 day\./);
  const citySelect = byType(tree, "select")[1];
  citySelect.props.onChange({ target: { value: "Oklahoma City" } });
  await flush();
  tree = component.render(props);
  assert.match(text(tree), /Example Room\s+\(already has a pitch waiting or sent\)/);
  assert.deepEqual(byType(tree, "input").map((input) => input.props.checked), [true, false]);
  button(tree, "Make a draft campaign").props.onClick();
  await flush();
  assert.deepEqual(sent(requests), [
    ["test-band", "/short-notice?weeks=1", "GET", null],
    ["test-band", "/short-notice?weeks=1&city=Oklahoma%20City", "GET", null],
    ["test-band", "/short-notice", "POST", { city: "Oklahoma City", weeks: 1, prospectIds: ["p1"] }]
  ]);
  assert.equal(refreshes.length, 1);
  assert.match(text(component.render(props)), /is a draft campaign with 1 venue\. Prepare it for approval below\. Nothing was sent\./);
});

test("viewers see nothing; no open nights is said plainly; copy is clean", async () => {
  assert.equal(load([], [], async () => ({})).render({ artistId: "test-band", canManage: false }), null);
  const component = load([], [], async () => preview({ dates: [] }));
  const props = { artistId: "test-band", canManage: true };
  button(component.render(props), "Find open nights").props.onClick();
  await flush();
  const tree = component.render(props);
  assert.match(text(tree), /No open nights in that window/);
  assert.equal(button(tree, "Make a draft campaign"), undefined);
  const source = readFileSync(new URL("../src/app/(app)/booking-campaigns/short-notice-card.tsx", import.meta.url), "utf8");
  assert.deepEqual(bookingCopyLintViolations(source), []);
  assert.doesNotMatch(source, /—/);
});

test("a band with no qualified venue is told what to do before it can pick a city", async () => {
  const component = load([], [], async () => preview({ markets: [] }));
  const props = { artistId: "test-band", canManage: true };
  button(component.render(props), "Find open nights").props.onClick();
  await flush();
  const tree = component.render(props);
  assert.match(text(tree), /Mark a venue lead as qualified and link its booking email first/);
  assert.equal(button(tree, "Make a draft campaign"), undefined);
});
