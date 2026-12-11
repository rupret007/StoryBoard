import assert from "node:assert/strict";
import test from "node:test";
import { ADVANCE_REPLY_LABELS, formatRecordedShowTime } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const packet = (text) => ({ version: 1, title: "Advance: Example Night", sections: [], missing: [], text });
const view = (patch = {}) => ({
  event: { id: "e1", title: "Example Night", cancelled: false },
  packet: null,
  preview: packet("Advance: Example Night\n\nShow\n- Band: Example Band"),
  reminders: { specs: [], skipped: ["The balance has no due date."] },
  ...patch
});
const shows = [{ id: "e1", title: "Example Night", type: "gig" }, { id: "r1", title: "Rehearsal", type: "rehearsal" }];

function load(requests, respond) {
  let component;
  const { AdvancePacketCard } = loadWebModule("../src/app/(app)/operations/advance-packet-card.tsx", {
    imports: {
      "@storyboard/shared": { ADVANCE_REPLY_LABELS, formatRecordedShowTime },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial), useEffect: () => {} }
    }
  });
  component = mountComponent(AdvancePacketCard);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method ?? "GET", init?.json ?? null])));
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && [props.children].flat().join("") === label);
const flush = () => new Promise(setImmediate);

async function pick(component, props) {
  elements(component.render(props)).find(({ type }) => type === "select").props.onChange({ target: { value: "e1" } });
  await flush();
}

test("only gigs are listed; picking one previews the packet and says nothing is sent", async () => {
  const requests = [];
  const component = load(requests, async () => view());
  const props = { artistId: "test-band", canManage: true, isOwner: false, shows };
  const options = elements(component.render(props)).filter(({ type }) => type === "option").map(({ props: p }) => p.value);
  assert.deepEqual(options, ["", "e1"]);
  await pick(component, props);
  const tree = component.render(props);
  assert.deepEqual(sent(requests), [["test-band", "/advance-packets/e1", "GET", null]]);
  assert.match(text(tree), /No draft yet\. This is a preview\./);
  assert.match(text(tree), /Band: Example Band/);
  assert.match(text(tree), /nothing is sent/);
  assert.match(text(tree), /The balance has no due date\./);
  assert.ok(button(tree, "Save as draft"));
  assert.equal(button(tree, "Approve this draft"), undefined, "members cannot approve");
});

test("an owner approves the exact draft they see", async () => {
  const requests = [];
  const draft = view({ packet: { status: "draft", approvedAt: null, updatedAt: "2026-12-03T10:00:00.000Z", content: packet("Saved draft"), stale: false } });
  const component = load(requests, async (path) => path.endsWith("/approve") ? { ...draft, packet: { ...draft.packet, status: "approved" } } : draft);
  const props = { artistId: "test-band", canManage: true, isOwner: true, shows };
  await pick(component, props);
  button(component.render(props), "Approve this draft").props.onClick();
  await flush();
  const tree = component.render(props);
  assert.deepEqual(sent(requests).at(-1), ["test-band", "/advance-packets/e1/approve", "POST", { expectedUpdatedAt: "2026-12-03T10:00:00.000Z" }]);
  assert.match(text(tree), /Approved\. Nothing was sent; share it yourself\./);
  assert.equal(button(tree, "Approve this draft"), undefined);
});

test("a stale draft shows the fresh preview and cannot be approved until regenerated", async () => {
  const requests = [];
  const stale = view({ packet: { status: "approved", approvedAt: "x", updatedAt: "t", content: packet("Old packet"), stale: true }, preview: packet("New packet") });
  const component = load(requests, async () => stale);
  const props = { artistId: "test-band", canManage: true, isOwner: true, shows };
  await pick(component, props);
  const tree = component.render(props);
  assert.match(text(tree), /changed since this draft/);
  assert.match(text(tree), /New packet/);
  assert.equal(text(tree).includes("Old packet"), false);
  assert.equal(button(tree, "Approve this draft"), undefined);
  assert.ok(button(tree, "Regenerate draft"));
});

test("payment check-ins report what changed and what was skipped", async () => {
  const requests = [];
  const component = load(requests, async (path) => path.endsWith("/payment-reminders")
    ? { tasks: [{ kind: "deposit", title: "x", created: true, updated: false, status: "todo" }], skipped: ["The balance has no due date."] } : view());
  const props = { artistId: "test-band", canManage: true, isOwner: false, shows };
  await pick(component, props);
  button(component.render(props), "Add deposit and balance check-ins").props.onClick();
  await flush();
  assert.match(text(component.render(props)), /1 payment check-in task added or updated\. Nothing was sent\. The balance has no due date\./);

  const viewerRequests = [];
  const viewer = load(viewerRequests, async () => view());
  const viewerProps = { artistId: "test-band", canManage: false, isOwner: false, shows };
  await pick(viewer, viewerProps);
  assert.deepEqual(elements(viewer.render(viewerProps)).filter(({ type }) => type === "button").map(({ props }) => props.children), ["Download printable sheet"], "viewers can read and print");
});

test("venue advance opens a pending email approval and reviews pasted fields before saving", async () => {
  const requests = [];
  const confirmed = view({ event: { id: "e1", title: "Example Night", confirmed: true, timezone: "America/Chicago" } });
  const component = load(requests, async (path) => {
    if (path.endsWith("/prepare-email")) return { id: "approval1", status: "pending" };
    if (path.endsWith("/reply-preview")) return { updates: { loadInAt: "2031-02-14T23:00:00Z" }, manual: ["Merch split: 80/20"], review: "show-review" };
    if (path.endsWith("/reply-apply")) return { applied: 1 };
    return confirmed;
  });
  const props = { artistId: "test-band", canManage: true, isOwner: false, shows };
  await pick(component, props);
  button(component.render(props), "Draft advance email").props.onClick();
  await flush();
  assert.equal(sent(requests).at(-1)[1], "/advance-packets/e1/prepare-email");
  assert.equal(elements(component.render(props)).find(({ props: p }) => p?.href === "/approvals#approval-approval1").type, "a");

  const raw = "Load-in: 5 PM\nMerch split: 80/20";
  elements(component.render(props)).find(({ type, props }) => type === "textarea" && !props.name).props.onChange({ target: { value: raw } });
  button(component.render(props), "Review reply details").props.onClick();
  await flush();
  const preview = component.render(props);
  assert.match(text(preview), /5:00 PM CST/);
  assert.match(text(preview), /Merch split: 80\/20/);
  assert.ok(!sent(requests).some((request) => request[1].endsWith("/reply-apply")));
  button(preview, "Save reviewed details").props.onClick();
  await flush();
  assert.deepEqual(sent(requests).find((request) => request[1].endsWith("/reply-apply")), [
    "test-band", "/advance-packets/e1/reply-apply", "POST", { body: raw, review: "show-review" }
  ]);
});

test("an event in the address opens that show's advance sheet", async () => {
  const requests = [];
  let component;
  let started = false;
  const { AdvancePacketCard } = loadWebModule("../src/app/(app)/operations/advance-packet-card.tsx", {
    imports: {
      "@storyboard/shared": { ADVANCE_REPLY_LABELS, formatRecordedShowTime },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return view(); } },
      react: {
        useState: (initial) => component.useState(initial),
        useEffect: (effect) => { if (!started) { started = true; effect(); } }
      }
    }
  });
  component = mountComponent(AdvancePacketCard);
  const tree = component.render({ artistId: "test-band", canManage: true, isOwner: false, shows, initialEventId: "e1" });
  await flush();
  assert.equal(elements(tree).find(({ type }) => type === "select").props.value, "e1");
  assert.deepEqual(sent(requests), [["test-band", "/advance-packets/e1", "GET", null]]);
});
