import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const row = (patch) => ({
  opportunityId: "opp-1", title: "Example Hall show", venueName: "Example Hall", stage: "conversation", daysQuiet: 9, step: 1,
  lastVenueAt: "2026-11-22T00:00:00.000Z", lastOurAt: "2026-11-25T00:00:00.000Z", ...patch
});
const view = (patch) => ({ quiet: [row(), row({ opportunityId: "opp-2", venueName: "Example Room", stage: "offer", daysQuiet: 1, step: 2 })], waiting: 0, voice: "member", generatedAt: "2026-12-04T00:00:00.000Z", ...patch });

function load(requests, refreshes, respond = async () => ({})) {
  let component;
  const { QuietVenuesCard } = loadWebModule("../src/app/(app)/booking-inbox/quiet-venues-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(QuietVenuesCard);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const byType = (tree, type) => elements(tree).filter((node) => node.type === type);
const buttons = (tree) => byType(tree, "button");

test("a member prepares one follow-up; it lands in Approvals and nothing is sent", async () => {
  const requests = [];
  const refreshes = [];
  const body = "Hi Casey,\n\nJust bumping this up.\n\nThanks,\nJeff";
  const component = load(requests, refreshes, async () => ({ approval: { id: "a1", status: "pending" }, preview: { subject: "Re: Friday", body }, step: 1 }));
  const props = { artistId: "test-band", canManage: true, view: view(), loadError: false };
  let tree = component.render(props);
  assert.match(text(tree), /Gone quiet/);
  assert.match(text(tree), /talking\s*,\s*quiet\s*9\s*days/);
  assert.match(text(tree), /offer out\s*,\s*quiet\s*1\s*day\s*, no reply recorded after the last follow-up/);
  assert.equal(buttons(tree).length, 2);
  buttons(tree)[0].props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json]))), [["test-band", "/quiet-venues/opp-1/prepare", "POST", {}]]);
  assert.equal(refreshes.length, 1);
  tree = component.render(props);
  assert.match(text(tree), /waiting in Approvals\. Nothing was sent\./);
  assert.ok(elements(tree).some(({ props: p }) => p?.children === body), "shows the draft");
  assert.equal(buttons(tree).length, 1, "the prepared one has no button");
});

test("viewers only read; no voice disables preparing; errors and load failures are plain", async () => {
  const viewer = load([], []).render({ artistId: "test-band", canManage: false, view: view(), loadError: false });
  assert.equal(buttons(viewer).length, 0);
  assert.match(text(viewer), /Example Hall/);

  const unset = load([], []).render({ artistId: "test-band", canManage: true, view: view({ voice: "not_set" }), loadError: false });
  assert.match(text(unset), /Set who signs replies above first/);
  assert.ok(buttons(unset).every((button) => button.props.disabled === true));

  const component = load([], [], async () => { throw new Error("A follow-up to this venue is already waiting in Approvals."); });
  const props = { artistId: "test-band", canManage: true, view: view(), loadError: false };
  buttons(component.render(props))[1].props.onClick();
  await new Promise(setImmediate);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /already waiting/);

  assert.match(text(load([], []).render({ ...props, view: null, loadError: true })), /could not be loaded/);
  assert.equal(load([], []).render({ ...props, view: view({ quiet: [] }) }), null, "nothing quiet, nothing shown");
  assert.match(text(load([], []).render({ ...props, view: view({ quiet: [], waiting: 2 }) })), /2 follow-ups are\s*awaiting a draft check/);
});

test("the inbox page loads quiet venues separately and the copy stays neutral", () => {
  const page = readFileSync(new URL("../src/app/(app)/booking-inbox/tab.tsx", import.meta.url), "utf8");
  assert.match(page, /serverApiFetch<QuietVenuesView>\("\/quiet-venues", \{ cache: "no-store", artistId \}\)/);
  assert.match(page, /catch \{\n\s*quietLoadError = true;/);
  assert.match(page, /<QuietVenuesCard key=\{`quiet-\$\{artistId \?\? "unverified"\}`\} artistId=\{artistId\} canManage=\{canManage\} view=\{quiet\} loadError=\{quietLoadError\} \/>/);
  const source = readFileSync(new URL("../src/app/(app)/booking-inbox/quiet-venues-card.tsx", import.meta.url), "utf8");
  assert.deepEqual(bookingCopyLintViolations(source), []);
  assert.doesNotMatch(source, /—/);
  assert.deepEqual(bookingCopyLintViolations(text(load([], []).render({ artistId: "test-band", canManage: true, view: view({ waiting: 1 }), loadError: false }))), []);
});
