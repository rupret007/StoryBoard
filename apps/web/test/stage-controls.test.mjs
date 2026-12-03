import assert from "node:assert/strict";
import test from "node:test";
import { loadWebModule } from "./component-harness.mjs";

const { clampStagePosition, positionFromHash, textScaleFromStorage, stepStageTextScale, STAGE_TEXT_SIZES } =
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
