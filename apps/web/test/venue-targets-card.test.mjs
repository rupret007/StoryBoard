import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const row = (id, patch = {}) => ({ venueId: id, name: `Example ${id}`, city: "Example City", score: 50, contactPath: "email", tier: null, lastContactedOn: null,
  reasons: ["Strong fit", "Never contacted"], ruleWarnings: [], ...patch });
const list = (patch = {}) => ({
  today: "2026-12-03", truncated: false,
  rules: { configured: true, approved: true, maxDriveMinutes: 120, regions: [] },
  pitch: [row("a"), row("b", { ruleWarnings: ["300 minutes away; your limit is 120."] })],
  callLane: [row("phone", { contactPath: "call" }), row("form", { contactPath: "web_form" })],
  excluded: [{ venueId: "x", name: "Example Closed", reason: "Marked do not contact" }],
  ...patch
});

function load(requests, respond) {
  let component;
  const effects = [];
  const { VenueTargetsCard } = loadWebModule("../src/app/(app)/venues/venue-targets-card.tsx", {
    imports: {
      "@storyboard/shared": {},
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial), useEffect: (effect) => effects.push(effect) }
    }
  });
  component = mountComponent(VenueTargetsCard);
  return { component, effects };
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method ?? "GET"])));
const buttons = (tree) => elements(tree).filter(({ type }) => type === "button");
const flush = () => new Promise(setImmediate);

test("shows the ranked list with reasons and rule checks, the call lane and what was left out", async () => {
  const requests = [];
  const { component, effects } = load(requests, async () => list());
  const props = { artistId: "test-band", canManage: true };
  assert.match(text(component.render(props)), /Loading who to pitch next/);
  effects.forEach((effect) => effect());
  await flush();
  const tree = component.render(props);
  assert.deepEqual(sent(requests), [["test-band", "/venue-targets", "GET"]]);
  const words = text(tree);
  assert.match(words, /Pitch these 10/);
  assert.match(words, /Nothing is sent from this list/);
  assert.match(words, /Example a Strong fit · Never contacted/);
  assert.ok(words.indexOf("Example a") < words.indexOf("Example b"), "rank order kept");
  assert.match(words, /Rule check:\s+300 minutes away; your limit is 120\./);
  assert.match(words, /Example Closed :\s+Marked do not contact/);
  assert.equal(buttons(tree).length, 2, "one task button per call-lane venue, none on the pitch list");
});

test("adding a task posts once for that venue and says nothing was sent; viewers get no buttons", async () => {
  const requests = [];
  const { component, effects } = load(requests, async (_path, init) => init ? { created: true, title: "Call: Example phone" } : list());
  const props = { artistId: "test-band", canManage: true };
  component.render(props);
  effects.forEach((effect) => effect());
  await flush();
  buttons(component.render(props))[0].props.onClick();
  await flush();
  const tree = component.render(props);
  assert.deepEqual(sent(requests).at(-1), ["test-band", "/venue-targets/phone/contact-task", "POST"]);
  assert.match(text(tree), /Task added\. Nothing was sent\./);
  assert.equal(buttons(tree).length, 1);

  const viewerRequests = [];
  const viewer = load(viewerRequests, async () => list());
  viewer.component.render({ artistId: "test-band", canManage: false });
  viewer.effects.forEach((effect) => effect());
  await flush();
  assert.equal(buttons(viewer.component.render({ artistId: "test-band", canManage: false })).length, 0);
});

test("a refused task shows the server's reason", async () => {
  const requests = [];
  const { component, effects } = load(requests, async (_path, init) => {
    if (init) throw { message: "Example phone is marked do not contact. Nothing was created." };
    return list();
  });
  const props = { artistId: "test-band", canManage: true };
  component.render(props);
  effects.forEach((effect) => effect());
  await flush();
  buttons(component.render(props))[0].props.onClick();
  await flush();
  assert.match(text(component.render(props)), /marked do not contact\. Nothing was created\./);
});

test("a computed fit score shows how each known factor scored and what is not known", async () => {
  const fit = {
    score: 90, basedOn: 2, summary: "Fit score 90/100 from 2 of 6 factors",
    factors: [
      { factor: "distance", known: true, points: 15, max: 15, reason: "60 min drive, well inside your limit of 180" },
      { factor: "tier", known: true, points: 12, max: 15, reason: "Warm relationship" },
      { factor: "genre", known: false, points: 0, max: 10, reason: "The venue's genres are not recorded" }
    ]
  };
  const requests = [];
  const { component, effects } = load(requests, async () => list({ pitch: [row("a", { fit })], callLane: [] }));
  const props = { artistId: "test-band", canManage: false };
  component.render(props);
  effects.forEach((effect) => effect());
  await flush();
  const words = text(component.render(props));
  assert.match(words, /Fit score 90\/100 from 2 of 6 factors/);
  assert.match(words, /60 min drive, well inside your limit of 180 \(15\/15\); Warm relationship \(12\/15\)/);
  assert.match(words, /Not known: the venue's genres are not recorded/);
});
