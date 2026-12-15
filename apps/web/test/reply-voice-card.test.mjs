import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { bookingCopyLintViolations, lintReplyVoice } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

const view = (patch) => ({
  settings: null, active: false,
  members: [{ operatorId: "op-owner", name: "Jeff Example" }, { operatorId: "op-member", name: "Sam Example" }, { operatorId: "op-none", name: null }], ...patch
});

function load(requests, refreshes, respond = async () => ({})) {
  let component;
  const { ReplyVoiceCard } = loadWebModule("../src/app/(app)/booking-inbox/reply-voice-card.tsx", {
    imports: {
      "@storyboard/ui": { SurfaceCard: "section" },
      "next/navigation": { useRouter: () => ({ refresh() { refreshes.push(1); } }) },
      "@/lib/api": { scopedApiFetch: (scope) => async (path, init) => { requests.push({ scope, path, init }); return respond(path); } },
      react: { useState: (initial) => component.useState(initial) }
    }
  });
  component = mountComponent(ReplyVoiceCard);
  return component;
}

const text = (tree) => elements(tree).flatMap(({ props }) => [props?.children].flat().filter((child) => typeof child === "string" || typeof child === "number")).join(" ");
const byType = (tree, type) => elements(tree).filter((node) => node.type === type);
const buttonNamed = (tree, name) => byType(tree, "button").find((button) => text(button) === name);

test("an owner picks a named member, who signs with their own first name by default", async () => {
  const requests = [];
  const refreshes = [];
  const component = load(requests, refreshes);
  const props = { artistId: "test-band", canManage: true, isOwner: true, voice: view(), loadError: false };
  let tree = component.render(props);
  assert.match(text(tree), /Venue replies and networking notes use the band name until an owner picks a signer/);
  const [signer] = byType(tree, "select");
  assert.deepEqual(byType(signer, "option").map((option) => option.props.value), ["op-owner", "op-member"], "members without a name cannot sign");
  assert.equal(byType(tree, "input")[0].props.value, "Jeff");
  signer.props.onChange({ target: { value: "op-member" } });
  tree = component.render(props);
  assert.equal(byType(tree, "input")[0].props.value, "Sam");
  byType(tree, "select")[2].props.onChange({ target: { value: "plain" } });
  tree = component.render(props);
  buttonNamed(tree, "Save reply voice").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests.map(({ scope, path, init }) => [scope, path, init.method, init.json]))),
    [["test-band", "/reply-voice", "PUT", { signerOperatorId: "op-member", signerName: "Sam", signOff: "vary", tone: "plain" }]]);
  assert.equal(refreshes.length, 1);
  assert.match(text(component.render(props)), /signed Sam\. Each one still waits in Approvals\./);
});

test("members can check wording but only the owner changes who signs", async () => {
  const requests = [];
  const component = load(requests, [], async () => ({ flags: [{ code: "dash", message: "Use a comma or period instead of a long dash.", excerpt: "Friday — sure" }] }));
  const props = { artistId: "test-band", canManage: true, isOwner: false, voice: view({ settings: { signerOperatorId: "op-member", signerName: "Sam", signOff: "Cheers", tone: "casual", updatedAt: "2026-12-04T00:00:00.000Z" }, active: true }), loadError: false };
  let tree = component.render(props);
  assert.match(text(tree), /Venue replies and networking notes are signed Sam\. First pitches keep their own template\./);
  assert.equal(byType(tree, "select").length, 0);
  assert.equal(buttonNamed(tree, "Save reply voice"), undefined);
  assert.equal(buttonNamed(tree, "Check the wording").props.disabled, true);
  byType(tree, "textarea")[0].props.onChange({ target: { value: "Friday — sure" } });
  tree = component.render(props);
  buttonNamed(tree, "Check the wording").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(JSON.stringify(requests.map(({ path, init }) => [path, init.method, init.json]))), [["/reply-voice/check", "POST", { body: "Friday — sure" }]]);
  assert.match(text(component.render(props)), /long dash\./);
  const viewer = load([], []).render({ ...props, canManage: false });
  assert.equal(byType(viewer, "textarea").length, 0, "viewers only read who signs");
  assert.equal(byType(viewer, "button").length, 0);
});

test("a signer who left, a load failure, and save errors are shown plainly", async () => {
  const component = load([], [], async () => { throw new Error("Pick a member of this band to sign replies."); });
  const left = { artistId: "test-band", canManage: true, isOwner: true, voice: view({ settings: { signerOperatorId: "gone", signerName: "Pat", signOff: "vary", tone: "casual", updatedAt: "2026-12-04T00:00:00.000Z" }, active: false }), loadError: false };
  const tree = component.render(left);
  assert.match(text(tree), /no longer available\. Venue replies and networking notes use the band name/);
  buttonNamed(tree, "Save reply voice").props.onClick();
  await new Promise(setImmediate);
  assert.match(text(elements(component.render(left)).find(({ props: p }) => p?.role === "alert")), /Pick a member of this band/);
  const failed = load([], []).render({ artistId: "test-band", canManage: true, isOwner: true, voice: null, loadError: true });
  assert.match(text(failed), /could not be loaded/);
});

test("the card's own copy passes the voice and covers lints", () => {
  const source = readFileSync(new URL("../src/app/(app)/booking-inbox/reply-voice-card.tsx", import.meta.url), "utf8");
  assert.deepEqual(bookingCopyLintViolations(source), []);
  assert.doesNotMatch(source, /—/);
  assert.deepEqual(lintReplyVoice("Answers to venues are written short and plain and signed Sam."), []);
});
