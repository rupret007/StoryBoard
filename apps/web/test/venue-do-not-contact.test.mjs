import assert from "node:assert/strict";
import test from "node:test";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const venue = (patch = {}) => ({ id: "v1", name: "Example Hall", city: "Example City", doNotContact: false, doNotContactReason: null, doNotContactAt: null, ...patch });

function load(requests, saves, respond) {
  let component;
  const { VenueDoNotContact } = loadWebModule("../src/app/(app)/venues/venue-do-not-contact.tsx", {
    imports: {
      "@storyboard/ui": { Badge: "span" },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(VenueDoNotContact);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const button = (tree, label) => elements(tree).find(({ type, props }) => (type === "button") && text({ type, props }) === label);
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json])));

test("marking asks for a reason, sends it, and says nothing will be prepared", async () => {
  const requests = [];
  const saves = [];
  const component = load(requests, saves, async (_path, init) => venue({ doNotContact: true, doNotContactReason: init.json.reason, doNotContactAt: "2026-12-03T20:00:00.000Z" }));
  const props = { venue: venue(), artistId: "test-band", canManage: true, onSaved: () => saves.push(1) };
  let tree = component.render(props);
  assert.match(text(tree), /still waits in Approvals/);
  button(tree, "Mark do not contact").props.onClick();
  tree = component.render(props);
  const form = elements(tree).find(({ type }) => type === "form");
  const reason = elements(tree).find(({ type }) => type === "textarea");
  assert.equal(reason.props.required, true);
  assert.equal(reason.props.maxLength, 300);

  form.props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(requests.length, 0, "an empty reason is refused before any request");
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /Say why/);

  reason.props.onChange({ target: { value: "  Example reason " } });
  elements(component.render(props)).find(({ type }) => type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/venues/v1/do-not-contact", "PUT", { doNotContact: true, reason: "Example reason" }]]);
  assert.equal(saves.length, 1);
  tree = component.render(props);
  assert.match(text(tree), /Do not contact/);
  assert.match(text(tree), /Why:\s+Example reason/);
  assert.match(text(tree), /Since\s+2026-12-03/);
  assert.match(text(elements(tree).find(({ props: p }) => p?.role === "status")), /Example Hall is marked do not contact\.\s+Nothing will be prepared for it\./);
});

test("clearing sends no reason and shows the server's refusal for a non-owner", async () => {
  const requests = [];
  const component = load(requests, [], async () => { throw new Error("Only an owner can do that."); });
  const props = { venue: venue({ doNotContact: true, doNotContactReason: "Example reason" }), artistId: "test-band", canManage: true, onSaved: () => {} };
  const tree = component.render(props);
  assert.match(text(tree), /Only an owner can clear this\./);
  button(tree, "Allow contact again").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(sent(requests), [["test-band", "/venues/v1/do-not-contact", "PUT", { doNotContact: false, reason: null }]]);
  const after = component.render(props);
  assert.match(text(elements(after).find(({ props: p }) => p?.role === "alert")), /Only an owner can do that\./);
  assert.match(text(after), /Do not contact/, "still flagged after a refusal");
});

test("viewers see the flag but no controls", () => {
  const component = load([], [], async () => ({}));
  const flagged = component.render({ venue: venue({ doNotContact: true, doNotContactReason: "Example reason" }), artistId: "test-band", canManage: false, onSaved: () => {} });
  assert.match(text(flagged), /Do not contact/);
  assert.equal(elements(flagged).some(({ type }) => type === "button"), false);
  const open = load([], [], async () => ({})).render({ venue: venue(), artistId: "test-band", canManage: false, onSaved: () => {} });
  assert.equal(elements(open).some(({ type }) => type === "button"), false);
});
