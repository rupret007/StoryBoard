import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { clampStagePosition, positionFromHash, preservedStageHash, textScaleFromStorage, stepStageTextScale, stageTransportStep, STAGE_TEXT_SIZES } =
  loadWebModule("../src/app/(app)/setlists/[id]/stage/stage-controls.ts");

test("stage positions are one-based and stay inside the saved set", () => {
  assert.equal(positionFromHash("#3", 14), 3);
  assert.equal(positionFromHash("#99", 14), 14);
  for (const hash of ["", "#", "#main", "#0", "#-2", "#2.1", "#2extra"]) {
    assert.equal(positionFromHash(hash, 14), 1);
  }
  assert.equal(positionFromHash("#3", 0), 1);
  assert.equal(clampStagePosition(0, 14), 1);
  assert.equal(clampStagePosition(15, 14), 14);
});

test("a refreshed setlist keeps the current entry, then the song, and clamps when both are gone", () => {
  const items = [
    { id: "e1", song: { id: "s1" } },
    { id: "e2", song: { id: "s2" } },
    { id: "e3", song: { id: "s3" } }
  ];
  const reordered = [items[2], items[0], items[1]];
  assert.equal(preservedStageHash("#2", items, reordered), "#3");
  assert.equal(preservedStageHash("#2", items, [{ id: "e9", song: { id: "s2" } }, items[0]]), "#1");
  assert.equal(preservedStageHash("#3", items, [items[0], items[1]]), "#2");
  assert.equal(preservedStageHash("#1", [], reordered), null);
  assert.equal(preservedStageHash("", items, reordered), "#2");
});

test("stage text has three bounded steps and defaults to the middle size", () => {
  assert.equal(STAGE_TEXT_SIZES.length, 3);
  assert.equal(STAGE_TEXT_SIZES[0], 20);
  for (const stored of [null, "", "3", "1.5"]) assert.equal(textScaleFromStorage(stored), 1);
  for (const step of [0, 1, 2]) assert.equal(textScaleFromStorage(String(step)), step);
  assert.equal(stepStageTextScale(0, -1), 0);
  assert.equal(stepStageTextScale(1, -1), 0);
  assert.equal(stepStageTextScale(1, 1), 2);
  assert.equal(stepStageTextScale(2, 1), 2);
});

test("stage transport leaves Space and arrows to inputs, textareas, selects, and editable text", () => {
  const field = (selector) => ({ closest: (query) => query.includes(selector) ? {} : null });
  const plain = { closest: () => null };
  for (const selector of ["input", "textarea", "select", "[contenteditable]"]) {
    for (const key of [" ", "ArrowLeft", "ArrowRight", "PageDown", "PageUp"]) {
      assert.equal(stageTransportStep({ key, target: field(selector) }), 0, `${key} in ${selector}`);
    }
  }
  assert.equal(stageTransportStep({ key: "ArrowRight", target: plain }), 1);
  assert.equal(stageTransportStep({ key: "PageDown", target: plain }), 1);
  assert.equal(stageTransportStep({ key: "PageUp", target: plain }), 0);
  assert.equal(stageTransportStep({ key: "PageDown", target: field("button") }), 1);
  assert.equal(stageTransportStep({ key: "ArrowLeft", target: plain }), -1);
  assert.equal(stageTransportStep({ key: " ", target: plain }), 1);
  assert.equal(stageTransportStep({ key: " ", target: field("button") }), 0);
  assert.equal(stageTransportStep({ key: "ArrowRight", target: field("button") }), 1);
  const prevented = [];
  assert.equal(stageTransportStep({ key: "ArrowRight", defaultPrevented: true, target: plain }), 0);
  assert.equal(prevented.length, 0);
});
