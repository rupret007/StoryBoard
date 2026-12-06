import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";
import { parseCsv } from "../src/app/(app)/venues/parse-csv.ts";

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

test("a refused task explains why and suggests another venue", async () => {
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
  assert.match(text(component.render(props)), /marked do not contact\. Nothing was created\. Choose another venue\./);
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

function assertRecovery(tree, nextStep) {
  const copy = text(elements(tree).find(({ props }) => props?.role === "alert"));
  assert.match(copy, nextStep);
  assert.doesNotMatch(copy, /\b(?:[45]\d\d|P\d{4}|ECONNREFUSED|venue_staff)\b/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
}

function mount(path, name, respond, props, imports = {}, globals = {}) {
  let mounted;
  const { [name]: Component } = loadWebModule(path, {
    globals,
    imports: {
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "@/lib/api": { scopedApiFetch: () => respond },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      react: { useState: (initial) => mounted.useState(initial), useMemo: (work) => work() },
      ...imports
    }
  });
  mounted = mountComponent(Component);
  return () => mounted.render(props);
}

const venue = { id: "example-hall", name: "Example Hall", city: "Example City" };

test("a failed schedule save asks the operator to check the venue before repeating the change", async () => {
  const render = mount("../src/app/(app)/venues/venue-schedule.tsx", "VenueSchedule",
    async () => { throw new Error("500 Internal Server Error: P2002"); },
    { venue, artistId: "example-band", onSaved() {} }, {}, { FormData: class { get() { return null; } } });
  render().props.onSubmit({ preventDefault() {}, currentTarget: {} });
  await new Promise(setImmediate);
  assertRecovery(render(), /Reopen the venue to check the saved dates before trying again/);
});

test("clearing a protected venue flag tells a member who can help", async () => {
  const render = mount("../src/app/(app)/venues/venue-do-not-contact.tsx", "VenueDoNotContact",
    async () => { throw { status: 403, message: "Owner only" }; },
    { venue: { ...venue, doNotContact: true }, artistId: "example-band", canManage: true, onSaved() {} });
  elements(render()).find(({ type }) => type === "button").props.onClick();
  await new Promise(setImmediate);
  assertRecovery(render(), /Ask a band owner to clear Do not contact/);
});

test("a failed new buyer save directs the operator to check existing contacts before adding another", async () => {
  const render = mount("../src/components/buyer-contact-linker.tsx", "BuyerContactLinker",
    async () => { throw new Error("500 Internal Server Error: P2002"); },
    { artistId: "example-band", prospectId: "example-hall", contacts: [], onLinked() {} },
    { "lucide-react": { Plus: "svg", UserRoundPlus: "svg" } });
  render().props.onClick();
  render().props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assertRecovery(render(), /Refresh the page and check the contact list before adding another/);
});

test("venue screens keep codes out of import, history and failed venue loads", () => {
  const source = (path) => readFileSync(new URL(`../src/app/(app)/venues/${path}`, import.meta.url), "utf8");
  assert.doesNotMatch(source("venue-relationship-card.tsx"), /TIMELINE_LABELS\[item.kind\] \?\? item.kind/);
  assert.doesNotMatch(source("venue-import-card.tsx"), /Contact kinds are general, promoter, and venue_staff/);
  assert.match(source("venues-client.tsx"), /Venue rankings could not be loaded\. Refresh the page/);
  assert.match(source("venue-targets-card.tsx"), /Could not load suggested venues\. Reload the page/);
});

test("an invalid import row identifies the booking field to fix without showing validation codes", async () => {
  const render = mount("../src/app/(app)/venues/venue-import-card.tsx", "VenueImportCard",
    async () => ({ createCount: 0, contactCount: 0, rows: [
      { status: "invalid", reason: 'contactKind: Invalid option: expected "general"|"promoter"|"venue_staff"' }
    ] }), { artistId: "example-band" }, { "./parse-csv": { parseCsv } }, { TextEncoder });
  elements(render()).find(({ type }) => type === "textarea").props.onChange({
    target: { value: "name,city,contactKind\nExample Hall,Example City,other" }
  });
  elements(render()).find(({ type, props }) => type === "button" && props.children === "Preview import").props.onClick();
  await new Promise(setImmediate);
  const preview = elements(render()).find(({ props }) => props?.["aria-label"] === "CSV import preview");
  const copy = text(preview);
  assert.match(copy, /Check the contact kind against the sample file and preview again/);
  assert.doesNotMatch(copy, /\bcontactKind\b|venue_staff|Invalid option/);
  assert.deepEqual(bookingCopyLintViolations(copy), []);
});
