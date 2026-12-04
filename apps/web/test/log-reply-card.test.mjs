import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const shared = {
  LOGGED_REPLY_CHANNELS: ["phone", "text", "instagram", "facebook", "email", "in_person", "other"],
  LOGGED_REPLY_CHANNEL_LABELS: { phone: "Phone call", text: "Text", instagram: "Instagram", facebook: "Facebook", email: "Their own email", in_person: "In person", other: "Other" },
  LOGGED_REPLY_INTENTS: ["interested", "offer", "needs_info", "decline", "out_of_office", "unknown"]
};

function load(requests, refreshes, respond) {
  let component;
  const { LogReplyCard } = loadWebModule("../src/app/(app)/booking-inbox/log-reply-card.tsx", {
    imports: {
      "@storyboard/shared": shared,
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path, init); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(LogReplyCard);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const button = (tree, label) => elements(tree).find(({ type, props }) => type === "button" && [props.children].flat().join("") === label);
const byType = (tree, type) => elements(tree).filter((node) => node.type === type);
const flush = () => new Promise(setImmediate);
const sent = (requests) => JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init?.method ?? "GET", init?.json ?? null])));

test("a member logs a phone reply: pick the venue, read it, correct it, save; nothing is sent", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes, async (path) => {
    if (path === "/logged-replies/recipients") return [{ id: "r1", venueName: "Example Hall", city: "Example City", campaignName: "Example run", status: "sent" }];
    if (path === "/logged-replies/preview") return { intent: "offer", proposedDate: "2026-12-12", proposedFeeMinor: 30000, questions: ["Load in at 7?"] };
    return { venueName: "Example Hall", pendingPitch: true };
  });
  const props = { artistId: "test-band", canManage: true };
  button(component.render(props), "Log a reply").props.onClick();
  await flush();
  let tree = component.render(props);
  assert.match(text(tree), /Example Hall/);
  assert.equal(button(tree, "Read it").props.disabled, true);
  byType(tree, "textarea")[0].props.onChange({ target: { value: "They can do Dec 12, $300. Load in at 7?" } });
  tree = component.render(props);
  button(tree, "Read it").props.onClick();
  await flush();
  tree = component.render(props);
  assert.match(text(tree), /Their questions:\s+Load in at 7\?/);
  const [, , intent] = byType(tree, "select");
  assert.equal(intent.props.value, "offer");
  const fee = byType(tree, "input").find(({ props: p }) => p.inputMode === "numeric");
  assert.equal(fee.props.value, "300");
  fee.props.onChange({ target: { value: "350" } });
  tree = component.render(props);
  button(tree, "Save to the inbox").props.onClick();
  await flush();
  assert.deepEqual(sent(requests), [
    ["test-band", "/logged-replies/recipients", "GET", null],
    ["test-band", "/logged-replies/preview", "POST", { text: "They can do Dec 12, $300. Load in at 7?" }],
    ["test-band", "/logged-replies", "POST", { recipientId: "r1", channel: "phone", text: "They can do Dec 12, $300. Load in at 7?", intent: "offer", proposedDate: "2026-12-12", proposedFee: 350 }]
  ]);
  assert.equal(refreshes.length, 1);
  assert.match(text(component.render(props)), /in Needs you\. Nothing was sent\. A pitch to them is still waiting in Approvals/);
});

test("viewers see nothing, bad fees and errors are shown plainly, and copy is clean", async () => {
  assert.equal(load([], [], async () => ({})).render({ artistId: "test-band", canManage: false }), null);
  const component = load([], [], async (path) => {
    if (path === "/logged-replies/recipients") return [{ id: "r1", venueName: "Example Hall", city: null, campaignName: "Example run", status: "sent" }];
    if (path === "/logged-replies/preview") return { intent: "unknown", proposedDate: null, proposedFeeMinor: null, questions: [] };
    throw new Error("Pick a venue this band has pitched");
  });
  const props = { artistId: "test-band", canManage: true };
  button(component.render(props), "Log a reply").props.onClick();
  await flush();
  byType(component.render(props), "textarea")[0].props.onChange({ target: { value: "ok" } });
  button(component.render(props), "Read it").props.onClick();
  await flush();
  byType(component.render(props), "input").find(({ props: p }) => p.inputMode === "numeric").props.onChange({ target: { value: "3.5" } });
  button(component.render(props), "Save to the inbox").props.onClick();
  await flush();
  assert.match(text(component.render(props)), /whole dollars/);
  byType(component.render(props), "input").find(({ props: p }) => p.inputMode === "numeric").props.onChange({ target: { value: "" } });
  button(component.render(props), "Save to the inbox").props.onClick();
  await flush();
  assert.match(text(elements(component.render(props)).find(({ props: p }) => p?.role === "alert")), /Pick a venue this band has pitched/);
  const empty = load([], [], async () => []);
  button(empty.render(props), "Log a reply").props.onClick();
  await flush();
  assert.match(text(empty.render(props)), /No pitched venues yet/);
  const source = readFileSync(new URL("../src/app/(app)/booking-inbox/log-reply-card.tsx", import.meta.url), "utf8");
  assert.deepEqual(bookingCopyLintViolations(source), []);
  assert.doesNotMatch(source, /—/);
});
