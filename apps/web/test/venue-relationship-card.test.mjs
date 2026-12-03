import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const detail = (patch = {}) => ({
  venue: { id: "v1", name: "Example Hall", relationshipTier: null, primaryContactId: null },
  contacts: [{ id: "c1", fullName: "Example Booker", role: "Booker" }],
  lastContactedOn: "2026-11-20",
  summary: { showsPlayed: 1, paidAsAgreed: 0, notPaidAsAgreed: 0, latestRebook: null },
  showsNeedingOutcome: [{ id: "e1", title: "Example Night", on: "2026-11-25" }],
  timeline: [{ on: "2026-11-25", kind: "show", text: "Example Night", eventId: "e1" }, { on: "2026-11-20", kind: "pitch_sent", text: "Email sent from Example Run" }],
  ...patch
});

function load(requests, respond) {
  let component;
  const effects = [];
  const shared = { VENUE_RELATIONSHIP_TIERS: ["new", "warm", "regular", "cold"], VENUE_RELATIONSHIP_TIER_LABELS: { new: "New to us", warm: "Warm", regular: "Regular room", cold: "Gone cold" },
    VENUE_TOUCH_KIND_LABELS: { note: "Note", call: "Call", in_person: "In person", show_outcome: "How the show went" } };
  const { VenueRelationshipCard } = loadWebModule("../src/app/(app)/venues/venue-relationship-card.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span" },
      "@storyboard/shared": shared,
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial), useEffect: (effect) => effects.push(effect) }
    }
  });
  component = mountComponent(VenueRelationshipCard);
  return { component, effects };
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method ?? "GET", init?.json ?? null])));
const byName = (tree, name) => elements(tree).find(({ props }) => props?.name === name);
const flush = () => new Promise(setImmediate);
const props = { venueId: "v1", artistId: "test-band", canManage: true, today: "2026-12-03" };

test("loads this band's history and shows last contact, shows and timeline", async () => {
  const requests = [];
  const { component, effects } = load(requests, async () => detail());
  assert.match(text(component.render(props)), /Loading history/);
  effects.forEach((effect) => effect());
  await flush();
  const tree = component.render(props);
  assert.deepEqual(sent(requests), [["test-band", "/venue-relationships/v1", "GET", null]]);
  assert.match(text(tree), /Last contacted:\s+2026-11-20/);
  assert.match(text(tree), /Shows played:\s+1/);
  assert.match(text(tree), /Email sent from Example Run/);
  assert.ok(elements(tree).some(({ type, props: p }) => type === "button" && p.children === "Record how Example Night went"));
});

test("a note checks text and date before sending, then says nothing was sent", async () => {
  const requests = [];
  const { component, effects } = load(requests, async (_path, init) => init ? detail({ timeline: [{ on: "2026-12-01", kind: "call", text: init.json.summary }] }) : detail());
  component.render(props);
  effects.forEach((effect) => effect());
  await flush();
  let tree = component.render(props);
  const noteForm = () => elements(component.render(props)).filter(({ type }) => type === "form").at(-1);
  noteForm().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(requests.length, 1, "empty note is refused before any request");
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /Write what happened/);

  tree = component.render(props);
  byName(tree, "touchKind").props.onChange({ target: { value: "call" } });
  byName(tree, "occurredOn").props.onChange({ target: { value: "2026-12-09" } });
  byName(tree, "touchSummary").props.onChange({ target: { value: "  Talked about spring  " } });
  noteForm().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(requests.length, 1, "a future date is refused before any request");
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /has not happened yet/);

  byName(component.render(props), "occurredOn").props.onChange({ target: { value: "2026-12-01" } });
  noteForm().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(sent(requests).slice(1), [["test-band", "/venue-relationships/v1/touches", "POST", { kind: "call", occurredOn: "2026-12-01", summary: "Talked about spring" }]]);
  tree = component.render(props);
  assert.match(text(elements(tree).find(({ props: p }) => p?.role === "status")), /Nothing was sent\./);
  assert.match(text(tree), /Talked about spring/);
  assert.equal(byName(tree, "touchSummary").props.value, "");
});

test("an outcome needs a rebook answer and sends the show, paid flag and answer", async () => {
  const requests = [];
  const { component, effects } = load(requests, async (_path, init) => init ? detail({ showsNeedingOutcome: [] }) : detail());
  component.render(props);
  effects.forEach((effect) => effect());
  await flush();
  elements(component.render(props)).find(({ type, props: p }) => type === "button" && p.children === "Record how Example Night went").props.onClick();
  let tree = component.render(props);
  byName(tree, "outcomeSummary").props.onChange({ target: { value: "Full room" } });
  const outcomeForm = () => elements(component.render(props)).find(({ type }) => type === "form");
  outcomeForm().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(requests.length, 1);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /play there again/);
  tree = component.render(props);
  byName(tree, "paidAsAgreed").props.onChange({ target: { value: "no" } });
  byName(tree, "wouldRebook").props.onChange({ target: { value: "maybe" } });
  outcomeForm().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.deepEqual(sent(requests).slice(1), [["test-band", "/venue-relationships/v1/touches", "POST",
    { kind: "show_outcome", occurredOn: "2026-11-25", summary: "Full room", eventId: "e1", paidAsAgreed: false, wouldRebook: "maybe" }]]);
  assert.match(text(component.render(props)), /Recorded how Example Night went\./);
});

test("tier and our person save on change; viewers get no controls", async () => {
  const requests = [];
  const { component, effects } = load(requests, async (_path, init) => init ? detail({ venue: { id: "v1", name: "Example Hall", relationshipTier: "warm", primaryContactId: null } }) : detail());
  component.render(props);
  effects.forEach((effect) => effect());
  await flush();
  byName(component.render(props), "relationshipTier").props.onChange({ target: { value: "warm" } });
  await flush();
  byName(component.render(props), "primaryContactId").props.onChange({ target: { value: "" } });
  await flush();
  assert.deepEqual(sent(requests).slice(1), [
    ["test-band", "/venue-relationships/v1", "PATCH", { tier: "warm" }],
    ["test-band", "/venue-relationships/v1", "PATCH", { primaryContactId: null }]
  ]);
  assert.match(text(component.render(props)), /Warm/);

  const viewer = load([], async () => detail({ venue: { id: "v1", name: "Example Hall", relationshipTier: "regular", primaryContactId: "c1" } }));
  viewer.component.render({ ...props, canManage: false });
  viewer.effects.forEach((effect) => effect());
  await flush();
  const tree = viewer.component.render({ ...props, canManage: false });
  assert.equal(elements(tree).some(({ type }) => type === "button" || type === "form" || type === "select"), false);
  assert.match(text(tree), /Our person:\s+Example Booker/);
});
