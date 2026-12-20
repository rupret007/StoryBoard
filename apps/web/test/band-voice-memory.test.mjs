import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultBandPreferences } from "@storyboard/shared";
import { elements, loadWebModule, mountComponent } from "./component-harness.mjs";

async function render(owner, request) {
  const data = { canEdit: owner, preferences: defaultBandPreferences, memoryRules: [{ id: "1", text: "No Mondays", enabled: true }] };
  let hooks;
  const { BandVoiceMemoryCard } = loadWebModule("../src/app/(app)/settings/band-voice-memory-card.tsx", {
    imports: {
      react: { useState: v => hooks.useState(v), useEffect: fn => hooks.useEffect(fn) }, "@storyboard/ui": { SurfaceCard: () => null },
      "@/lib/api": { scopedApiFetch: id => { assert.equal(id, "a"); return request ?? (async () => data); } }
    },
    globals: { FormData: class { constructor() { return new Map(Object.entries(defaultBandPreferences).map(([key, value]) => [key, String(value)])); } } }
  });
  hooks = mountComponent(BandVoiceMemoryCard);
  const props = { artistId: "a", isOwner: owner };
  hooks.render(props);
  await new Promise(resolve => setImmediate(resolve));
  const card = elements(hooks.render(props));
  const editor = card.find(node => node.props.data);
  if (!editor) return () => card;
  hooks = mountComponent(editor.type);
  return () => elements(hooks.render(editor.props));
}

test("members can read the settings and rules without write controls", async () => {
  const view = (await render(false))();
  assert.ok(view.some(e => e.props.children === "Only the band owner can change these."));
  assert.ok(view.some(e => e.props.children === "No Mondays"));
  assert.ok(view.find(e => e.type === "fieldset").props.disabled);
  // Members get no edit actions. Weekday chips stay visible but sit inside the disabled fieldset.
  assert.ok(!view.some(e => e.type === "button" && e.props.role !== "switch" && e.props["aria-pressed"] === undefined && e.props.children !== "Add date"));
  assert.equal(view.filter(e => e.type === "button" && e.props["aria-pressed"] !== undefined).length, 7);
  // The preferences form fieldset is disabled for members, so the weekday chips cannot be changed.
  assert.ok(view.find(e => e.type === "fieldset").props.disabled);
  assert.ok(!view.some(e => typeof e.props.children === "string" && /\b[0-6]\b.*Sunday/.test(e.props.children)));
});

test("failed loads offer retry", async () => {
  const view = (await render(true, async () => { throw new Error("offline"); }))();
  assert.ok(view.some(e => e.props.children === "Retry"));
});

test("owner can retry a failed save and see confirmation", async () => {
  let attempts = 0;
  const renderEditor = await render(true, async (path, init) => {
    assert.equal(path, "/band-preferences");
    if (!init) return { canEdit: true, preferences: defaultBandPreferences, memoryRules: [] };
    assert.equal(init.method, "PUT");
    if (++attempts === 1) throw new Error("offline");
  });
  const save = () => renderEditor().find(e => e.type === "form").props.onSubmit({ preventDefault() {} });
  await save();
  assert.ok(renderEditor().some(e => e.props.children === "Retry"));
  await save();
  assert.equal(attempts, 2);
  assert.ok(renderEditor().some(e => e.props.children === "Saved"));
});
