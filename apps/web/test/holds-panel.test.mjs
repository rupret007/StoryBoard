import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { HOLD_CONFLICT_PREFIX, bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const hold = (patch) => ({
  id: "o1", title: "Example Hall show", venueName: "Example Hall", date: "2027-03-13", expiresOn: "2027-02-01",
  state: "active", nextStep: "Held. Review and confirm show when the venue says yes, or release it.", conflicts: [], ...patch
});
const list = (holds) => ({ today: "2026-12-03", timeZone: "America/Chicago", holds });
const opportunities = [
  { id: "o2", title: "Example Club show", stage: "conversation" },
  { id: "o3", title: "Example Room show", stage: "confirmed" },
  { id: "o4", title: "Example Bar show", stage: "closed" },
  { id: "o5", title: "Example Lounge show", stage: "offer" }
];

function load(requests, refreshes, respond = async () => ({}), globals = {}, events = null) {
  let component;
  const { HoldsPanel } = loadWebModule("../src/app/(app)/booking/holds-panel.tsx", {
    globals,
    imports: {
      "@storyboard/shared": { HOLD_CONFLICT_PREFIX },
      "@storyboard/ui": { SurfaceCard: "section", Badge: "span" },
      "lucide-react": { CalendarClock: "svg" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      ...(events ? { "@/lib/observability/band-events": { captureBandEvent(event, properties) { events.push({ event, properties: { ...properties } }); return { sent: true, properties }; } } } : {}),
      react: {
        useState: (initial) => component.useState(initial),
        useRef: (initial) => ({ current: initial }),
        useEffect() {}
      }
    }
  });
  component = mountComponent(HoldsPanel);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && text({ type, props }) === label);
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json])));
const field = (tree, label) => elements(elements(tree).find(({ type, props }) => type === "label" && text({ type, props }).startsWith(label)))
  .find(({ type }) => type === "input" || type === "select");

test("holds show their state, dates and what else is on that day; release says nothing was sent", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes);
  const props = { artistId: "test-band", canManage: true, opportunities, loadError: false, holds: list([
    hold({ id: "o9", title: "Gone show", state: "expired", nextStep: "This hold has run out.", conflicts: [{ kind: "show", label: "Another show" }] }),
    hold()
  ]) };
  const tree = component.render(props);
  const all = text(tree);
  assert.match(all, /Ran out/);
  assert.match(all, /Held/);
  assert.match(all, /Also that day:\s+Another show/);
  assert.match(all, /Last day:\s+2027-02-01/);
  assert.ok(elements(tree).some(({ type, props }) => type === "section" && props.id === "holds"));
  assert.deepEqual(elements(tree).filter(({ type }) => type === "li").map(({ props }) => props.id), ["hold-o9", "hold-o1"]);
  elements(tree).filter(({ type, props: p }) => type === "button" && text({ type, props: p }) === "Release")[0].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/booking/opportunities/o9/release-hold", "POST", {}]]);
  assert.equal(refreshes.length, 1);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "status")), /Released the hold on Gone show\.\s+Nothing was sent\./);
  const options = elements(tree).filter(({ type }) => type === "option").map(({ props: p }) => p.value);
  assert.deepEqual(options, ["", "o2", "o5"], "only bookings that are not confirmed or closed can be held");
});

test("a conflict stops the hold and offers hold anyway; a clean hold says no calendar changed", async () => {
  const requests = [];
  const events = [];
  let conflict = true;
  const component = load(requests, [], async () => {
    if (conflict) throw new Error(`${HOLD_CONFLICT_PREFIX} Another show. Check with the band, then hold anyway if it still works.`);
    return {};
  }, {}, events);
  const props = { artistId: "test-band", canManage: true, opportunities, loadError: false, holds: list([]) };
  assert.match(text(component.render(props)), /No dates on hold/);
  assert.equal(button(component.render(props), "Hold anyway"), undefined);
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /Pick a booking, the show date/);
  assert.deepEqual(requests, []);

  field(component.render(props), "Booking").props.onChange({ target: { value: "o2" } });
  field(component.render(props), "Show date").props.onChange({ target: { value: "2027-03-13" } });
  field(component.render(props), "Hold until").props.onChange({ target: { value: "2027-02-01" } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  let tree = component.render(props);
  assert.match(text(elements(tree).find(({ props: p }) => p?.role === "alert")), /Conflicts on that date: Another show/);
  assert.deepEqual(events, []);
  conflict = false;
  button(tree, "Hold anyway").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [
    ["test-band", "/booking/opportunities/o2/hold", "POST", { date: "2027-03-13", expiresOn: "2027-02-01" }],
    ["test-band", "/booking/opportunities/o2/hold", "POST", { date: "2027-03-13", expiresOn: "2027-02-01", acknowledgeConflicts: true }]
  ]);
  tree = component.render(props);
  assert.match(text(elements(tree).find(({ props: p }) => p?.role === "status")), /Nothing was sent and no calendar was changed/);
  assert.equal(button(tree, "Hold anyway"), undefined);
  assert.deepEqual(events, [{ event: "hold_created", properties: { status: "held" } }]);
  const payload = JSON.stringify(events);
  for (const secret of ["2027-03-13", "2027-02-01", "Example", "o2"]) {
    assert.equal(payload.includes(secret), false, secret);
  }
});

test("releasing a hold records hold_released with a reason and state only, and nothing when it fails", async () => {
  const events = [];
  let fail = false;
  const component = load([], [], async () => { if (fail) throw new Error("nope"); return {}; }, {}, events);
  const props = { artistId: "test-band", canManage: true, opportunities, loadError: false, holds: list([
    hold({ id: "o9", title: "Example Hall late show", state: "expired" }),
    hold({ id: "o7", title: "Example Club show", state: "expiring" })
  ]) };
  const releaseButtons = () => elements(component.render(props)).filter(({ type, props: p }) => type === "button" && text({ type, props: p }) === "Release");
  releaseButtons()[0].props.onClick();
  await new Promise(setImmediate);
  releaseButtons()[1].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(events, [
    { event: "hold_released", properties: { reason: "expired", status: "expired" } },
    { event: "hold_released", properties: { reason: "manual", status: "expiring" } }
  ]);
  const payload = JSON.stringify(events);
  for (const secret of ["Example", "o9", "o7", "2027"]) assert.equal(payload.includes(secret), false, secret);
  fail = true;
  releaseButtons()[0].props.onClick();
  await new Promise(setImmediate);
  assert.equal(events.length, 2, "a failed release records nothing");
});

test("viewers only read; a failed load is not an empty list", () => {
  const component = load([], []);
  const viewer = component.render({ artistId: "test-band", canManage: false, opportunities, loadError: false, holds: list([hold()]) });
  const viewerButtons = elements(viewer).filter(({ type }) => type === "button").map((node) => text(node));
  assert.deepEqual(viewerButtons, ["Copy holds summary"]);
  assert.equal(elements(viewer).find(({ type }) => type === "form"), undefined);
  const failed = component.render({ artistId: "test-band", canManage: true, opportunities, loadError: true, holds: null });
  assert.match(text(elements(failed).find(({ props: p }) => p?.role === "alert")), /does not mean no dates are held/);
  assert.equal(elements(failed).find(({ type }) => type === "form"), undefined);
});

test("the booking page loads holds on their own and copy stays neutral", () => {
  const page = readFileSync(new URL("../src/app/(app)/booking/page.tsx", import.meta.url), "utf8");
  assert.match(page, /serverApiFetch<HoldList>\("\/booking\/holds", readOptions\)\.catch\(\(\) => \{\n\s*holdsLoadError = true;/);
  assert.match(page, /<HoldsPanel key=\{`holds-\$\{artistId\}`\} artistId=\{artistId\} canManage=\{accessState === "manage"\} holds=\{holds\} opportunities=\{opportunities\} loadError=\{holdsLoadError\} \/>/);
  const all = text(load([], []).render({ artistId: "test-band", canManage: true, opportunities, loadError: false, holds: list([hold(), hold({ id: "o8", state: "expiring" })]) }));
  assert.deepEqual(bookingCopyLintViolations(all), []);
});

test("copy holds summary is a 44px read and falls back without sending", async () => {
  const requests = [];
  let written = "";
  const timers = [];
  const now = new Date("2026-12-12T18:00:00.000Z");
  class FixedDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
  }
  const component = load(requests, [], async () => ({}), {
    navigator: { clipboard: { writeText: async (value) => { written = value; } } },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    Date: FixedDate
  });
  const held = hold({
    title: "Email pat\u200B@example.com",
    date: "2026-12-12",
    expiresOn: "2026-12-12",
    state: "expiring"
  });
  let tree = component.render({ artistId: "test-band", canManage: true, opportunities, loadError: false, holds: list([held]) });
  const copy = button(tree, "Copy holds summary");
  assert.match(copy.props.className, /min-h-11/);
  copy.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(written, /\[redacted\]/);
  assert.equal(written.includes("pat@"), false);
  assert.equal(written.includes("@"), false);
  assert.match(written, /Dec 12/);
  assert.equal(written.includes("Dec 11"), false);
  assert.equal(requests.length, 0);
  tree = component.render({ artistId: "test-band", canManage: true, opportunities, loadError: false, holds: list([held]) });
  assert.equal(text(elements(tree).find(({ props: p }) => p?.["data-testid"] === "copy-holds-summary-status")), "Copied");

  const rejected = load([], [], async () => ({}), {
    navigator: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
    setTimeout: () => 1,
    clearTimeout: () => {},
    Date: FixedDate
  });
  let fallback = rejected.render({ artistId: "test-band", canManage: false, opportunities, loadError: false, holds: list([held]) });
  button(fallback, "Copy holds summary").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  fallback = rejected.render({ artistId: "test-band", canManage: false, opportunities, loadError: false, holds: list([held]) });
  const manual = elements(fallback).find(({ props: p }) => p?.["data-testid"] === "copy-holds-fallback");
  assert.match(manual.props.value, /Holds/);
  assert.equal(manual.props.value.includes("@"), false);
  const switched = rejected.render({ artistId: "other-band", canManage: false, opportunities, loadError: false, holds: list([held]) });
  assert.equal(elements(switched).find(({ props: p }) => p?.["data-testid"] === "copy-holds-fallback"), undefined);
  const back = rejected.render({ artistId: "test-band", canManage: false, opportunities, loadError: false, holds: list([held]) });
  assert.equal(elements(back).find(({ props: p }) => p?.["data-testid"] === "copy-holds-fallback"), undefined);
});
