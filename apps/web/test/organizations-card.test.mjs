import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const org = (patch) => ({
  id: "o1", name: "Example Presents", kind: "promoter", notes: null,
  venues: [{ id: "v1", name: "Example Hall", city: "Example City" }],
  summary: { venueCount: 1, showsPlayed: 2, showsAhead: 1, openBookings: 1, doNotContact: 0 }, ...patch
});
const venues = [{ id: "v1", name: "Example Hall", city: "Example City" }, { id: "v2", name: "Example Room", city: "Example City" }];

function load(requests, refreshes, respond = async () => ({ id: "o1" })) {
  let component;
  const { OrganizationsCard } = loadWebModule("../src/app/(app)/venues/organizations-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(OrganizationsCard);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const byType = (tree, type) => elements(tree).filter((node) => node.type === type);
const button = (tree, name) => byType(tree, "button").find((node) => text(node).trim() === name);
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json])));

test("a member adds a promoter and picks its rooms", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes);
  const props = { artistId: "test-band", canManage: true, organizations: [org()], venues, loadError: false };
  let tree = component.render(props);
  assert.match(text(tree), /1 room,\s*2 shows played,\s*1 ahead,\s*1 open booking/);
  assert.match(text(tree), /nobody is contacted/);
  assert.equal(button(tree, "Add").props.disabled, true);
  byType(tree, "input").find((node) => node.props["aria-label"] === "Promoter or group name").props.onChange({ target: { value: " Example Fest " } });
  byType(component.render(props), "select")[0].props.onChange({ target: { value: "festival" } });
  button(component.render(props), "Add").props.onClick();
  await new Promise(setImmediate);
  button(component.render(props), "Choose rooms").props.onClick();
  tree = component.render(props);
  const boxes = byType(tree, "input").filter((node) => node.props.type === "checkbox");
  assert.deepEqual(boxes.map((box) => box.props.checked), [true, false]);
  boxes[1].props.onChange({ target: { checked: true } });
  button(component.render(props), "Save rooms").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [
    ["test-band", "/booking-organizations", "POST", { name: "Example Fest", kind: "festival" }],
    ["test-band", "/booking-organizations/o1/venues", "PUT", { venueIds: ["v1", "v2"] }]
  ]);
  assert.equal(refreshes.length, 2);
  assert.match(text(component.render(props)), /Rooms saved\./);
});

test("viewers only read; errors and load failures are plain", async () => {
  const viewer = load([], []).render({ artistId: "test-band", canManage: false, organizations: [org()], venues, loadError: false });
  assert.equal(byType(viewer, "button").length, 0);
  assert.equal(byType(viewer, "input").length, 0);
  const component = load([], [], async () => { throw new Error("This band already has an organization with that name."); });
  const props = { artistId: "test-band", canManage: true, organizations: [], venues, loadError: false };
  byType(component.render(props), "input")[0].props.onChange({ target: { value: "Example Presents" } });
  button(component.render(props), "Add").props.onClick();
  await new Promise(setImmediate);
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /already has an organization/);
  assert.match(text(load([], []).render({ ...props, organizations: null, loadError: true })), /could not be loaded/);
});

test("the venues page loads organizations separately and copy stays neutral", () => {
  const page = readFileSync(new URL("../src/app/(app)/venues/page.tsx", import.meta.url), "utf8");
  assert.match(page, /serverApiFetch<OrganizationView\[\]>\("\/booking-organizations", options\)/);
  assert.match(page, /catch \{\n\s*organizationsLoadError = true;/);
  const source = readFileSync(new URL("../src/app/(app)/venues/organizations-card.tsx", import.meta.url), "utf8");
  assert.deepEqual(bookingCopyLintViolations(source), []);
  assert.doesNotMatch(source, /—/);
});
