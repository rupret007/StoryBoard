import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { EMPTY_BAND_RULES, WEEKDAY_NAMES, bandRulesPatchSchema, bookingCopyLintViolations, unconstrainedRegionCities } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const view = (patch = {}, rules = {}) => ({
  rules: { ...EMPTY_BAND_RULES, ...rules }, configured: false, approved: false, approvedAt: null, updatedAt: null, facts: [], ...patch
});

function load(requests, respond = async () => view()) {
  let component;
  const { BandRulesCard } = loadWebModule("../src/app/(app)/band/band-rules-card.tsx", {
    imports: {
      "@storyboard/shared": { WEEKDAY_NAMES, bandRulesPatchSchema, unconstrainedRegionCities },
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(BandRulesCard);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && text({ type, props }) === label);
const field = (tree, label) => elements(tree).find(({ type, props }) => type === "label" && text({ type, props }).startsWith(label));
const input = (tree, label) => elements(field(tree, label)).find(({ type }) => type === "input" || type === "textarea");
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json])));

test("empty rules say so and nothing is pre-filled", () => {
  const tree = load([]).render({ artistId: "test-band", canManage: true, isOwner: true, initial: view() });
  const all = text(tree);
  assert.match(all, /Not set yet/);
  assert.match(all, /No rules set yet/);
  assert.match(all, /never fills these in for you/);
  for (const label of ["Fee floor", "Longest drive", "Usual set length", "Merch cut", "Shows a month", "Regions", "Backline notes"]) {
    assert.equal(input(tree, label).props.value, "", `${label} starts empty`);
  }
  assert.equal(elements(tree).filter(({ type, props }) => type === "input" && props.type === "checkbox" && props.checked).length, 0, "no nights picked for the band");
  assert.equal(button(tree, "Approve these rules"), undefined, "nothing to approve yet");
});

test("saving sends whole numbers in cents and minutes, then waits for an owner", async () => {
  const requests = [];
  const savedAt = "2026-12-03T20:00:00.000Z";
  const component = load(requests, async (path) => path === "/band-rules"
    ? view({ configured: true, updatedAt: savedAt, facts: ["Fee floor: $400.00"] }, { feeFloorMinor: 40000, preferredNights: [5, 6] })
    : view({ configured: true, approved: true, updatedAt: savedAt, facts: ["Fee floor: $400.00"] }, { feeFloorMinor: 40000, preferredNights: [5, 6] }));
  const props = { artistId: "test-band", canManage: true, isOwner: true, initial: view() };
  let tree = component.render(props);
  input(tree, "Fee floor").props.onChange({ target: { value: "400" } });
  input(component.render(props), "Regions").props.onChange({ target: { value: " Example Region, , Other Region " } });
  for (const night of [6, 5]) {
    elements(component.render(props)).filter(({ type, props: p }) => type === "input" && p.type === "checkbox")[night].props.onChange();
  }
  button(component.render(props), "Add an answer").props.onClick();
  tree = component.render(props);
  elements(tree).find(({ props: p }) => p?.["aria-label"] === "Topic 1").props.onChange({ target: { value: " Backline " } });
  elements(component.render(props)).find(({ props: p }) => p?.["aria-label"] === "Answer 1").props.onChange({ target: { value: "We bring our own amps." } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/band-rules", "PATCH", {
    currency: "USD", feeFloorMinor: 40000, maxDriveMinutes: null, setLengthMinutes: null, merchCutPercent: null, showsPerMonthGoal: null,
    preferredNights: [5, 6], backlineNotes: null, regions: ["Example Region", "Other Region"], playbook: [{ topic: "Backline", answer: "We bring our own amps." }]
  }]]);
  tree = component.render(props);
  assert.match(text(tree), /Waiting for owner approval/);
  assert.match(text(tree), /Approve the rules when they look right/);
  button(tree, "Approve these rules").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests).at(-1), ["test-band", "/band-rules/approve", "POST", { updatedAt: savedAt }]);
  assert.match(text(component.render(props)), /Approved by an owner/);
  assert.match(text(component.render(props)), /Booking rules approved\. StoryBoard will use this saved version to check offers/);
});

test("a bare city in regions warns that it matches every state, and a state on that city clears the warning", () => {
  const component = load([]);
  const props = { artistId: "test-band", canManage: true, isOwner: true, initial: view() };
  input(component.render(props), "Regions").props.onChange({ target: { value: "Denton" } });
  assert.match(text(component.render(props)), /Denton has no state, so it matches that city in every state\. Add the state on that city, such as Denton, TX/);
  input(component.render(props), "Regions").props.onChange({ target: { value: "Dallas" } });
  assert.doesNotMatch(text(component.render(props)), /has no state/);
  input(component.render(props), "Regions").props.onChange({ target: { value: "TX, Denton" } });
  assert.doesNotMatch(text(component.render(props)), /has no state/);
  input(component.render(props), "Regions").props.onChange({ target: { value: "Denton, TX" } });
  assert.doesNotMatch(text(component.render(props)), /has no state/);
  input(component.render(props), "Regions").props.onChange({ target: { value: "Denton, Paris" } });
  const both = text(component.render(props));
  assert.match(both, /Denton and Paris have no state/);
  assert.deepEqual(bookingCopyLintViolations(both), []);
});

test("an owner must save edits before approving the version shown on screen", () => {
  const requests = [];
  const pending = view({ configured: true, updatedAt: "2026-12-03T20:00:00.000Z" }, { feeFloorMinor: 40000 });
  const component = load(requests);
  const props = { artistId: "test-band", canManage: true, isOwner: true, initial: pending };
  let tree = component.render(props);
  assert.equal(button(tree, "Approve these rules").props.disabled, false);
  input(tree, "Fee floor").props.onChange({ target: { value: "450" } });
  tree = component.render(props);
  assert.equal(button(tree, "Approve these rules").props.disabled, true);
  assert.match(text(tree), /Save your changes before approving the rules/);
  button(tree, "Approve these rules").props.onClick();
  assert.deepEqual(requests, []);
});

test("members save but cannot approve; viewers only read; bad numbers and failures are honest", async () => {
  const requests = [];
  const pending = view({ configured: true, updatedAt: "2026-12-03T20:00:00.000Z", facts: ["Fee floor: $400.00"] }, { feeFloorMinor: 40000 });
  const member = load(requests, async () => { throw new Error("RULE_SAVE_UNAVAILABLE"); });
  const props = { artistId: "test-band", canManage: true, isOwner: false, initial: pending };
  assert.equal(button(member.render(props), "Approve these rules"), undefined);
  input(member.render(props), "Longest drive").props.onChange({ target: { value: "ninety" } });
  elements(member.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  assert.deepEqual(requests, []);
  assert.match(text(elements(member.render(props)).find(({ props: p }) => p?.role === "alert")), /Use plain numbers/);
  input(member.render(props), "Longest drive").props.onChange({ target: { value: "90" } });
  elements(member.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  const copy = text(elements(member.render(props)).find(({ props: p }) => p?.role === "alert"));
  assert.match(copy, /Copy your edits, then refresh/);
  assert.doesNotMatch(copy, /RULE_SAVE_UNAVAILABLE/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
  assert.equal(input(member.render(props), "Longest drive").props.value, "90");

  const viewer = load([]).render({ artistId: "test-band", canManage: false, isOwner: false, initial: pending });
  assert.equal(elements(viewer).find(({ type }) => type === "button"), undefined);
  assert.equal(input(viewer, "Fee floor").props.disabled, true);
  assert.match(text(viewer), /read-only access/);
  assert.match(text(viewer), /Fee floor: \$400\.00/);
  assert.match(text(load([]).render({ artistId: "test-band", canManage: true, isOwner: true, initial: null })), /couldn’t load the booking rules. Refresh/);
});

test("the band page loads rules on their own and copy stays neutral", () => {
  const page = readFileSync(new URL("../src/app/(app)/band/page.tsx", import.meta.url), "utf8");
  assert.match(page, /serverApiFetch<BandRulesView>\("\/band-rules", \{\n\s*cache: "no-store", artistId: access\.artistId\n\s*\}\)\.catch\(\(\) => null\)/);
  assert.match(page, /<BandRulesCard key=\{`rules-\$\{access\.artistId\}`\} artistId=\{access\.artistId\} canManage=\{access\.canManage\} isOwner=\{access\.isOwner\} initial=\{bandRules\} \/>/);
  const all = text(load([]).render({ artistId: "test-band", canManage: true, isOwner: true, initial: view() }));
  assert.deepEqual(bookingCopyLintViolations(all), []);
});

test("rule validation names the field to fix and keeps the edit on screen", async () => {
  const requests = [];
  const component = load(requests);
  const props = { artistId: "example-band", canManage: true, isOwner: true, initial: view() };
  input(component.render(props), "Merch cut").props.onChange({ target: { value: "145" } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  const tree = component.render(props);
  const copy = text(elements(tree).find(({ props: p }) => p?.role === "alert"));
  assert.match(copy, /Enter a merch cut from 0 to 100 percent/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
  assert.equal(input(tree, "Merch cut").props.value, "145");
  assert.deepEqual(requests, []);
});

test("stale sign-off points the owner back to the saved rules without exposing API details", async () => {
  const requests = [];
  const component = load(requests, async () => {
    throw Object.assign(new Error("400 STALE_VERSION"), { status: 400 });
  });
  const props = { artistId: "example-band", canManage: true, isOwner: true,
    initial: view({ configured: true, updatedAt: "2026-12-06T09:00:00.000Z" }, { feeFloorMinor: 40000 }) };
  button(component.render(props), "Approve these rules").props.onClick();
  await new Promise(setImmediate);
  const tree = component.render(props);
  const copy = text(elements(tree).find(({ props: p }) => p?.role === "alert"));
  assert.match(copy, /Refresh.*review.*saved rules/i);
  assert.doesNotMatch(copy, /400|STALE_VERSION/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
  assert.match(text(tree), /Waiting for owner approval/);
});
