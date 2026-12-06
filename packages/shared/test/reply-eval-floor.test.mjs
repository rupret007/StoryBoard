import assert from "node:assert/strict";
import test from "node:test";
import {
  readCampaignReply,
  scoreReplyEval,
  REPLY_EVAL_FIELDS
} from "../dist/index.js";
import { REPLY_EVAL_FIXTURES } from "./fixtures/reply-eval/fixtures.mjs";
import { REPLY_EVAL_HARD_FIXTURES } from "./fixtures/reply-eval/hard-fixtures.mjs";
import { REPLY_EVAL_FLOORS, REPLY_EVAL_HARD_FLOORS } from "./fixtures/reply-eval/floors.mjs";

function assertFloor(summary, floors, label) {
  assert.ok(
    summary.overall + 1e-9 >= floors.overall,
    `${label} overall ${summary.overall.toFixed(4)} < floor ${floors.overall}`
  );
  for (const field of REPLY_EVAL_FIELDS) {
    const got = summary.fieldAccuracy[field].accuracy;
    const min = floors.fields[field];
    assert.ok(got + 1e-9 >= min, `${label} ${field} ${got.toFixed(4)} < floor ${min}`);
  }
}

test("reply eval runs over the frozen fixtures", () => {
  assert.ok(REPLY_EVAL_FIXTURES.length >= 40, `want at least 40 fixtures, have ${REPLY_EVAL_FIXTURES.length}`);
  const summary = scoreReplyEval(REPLY_EVAL_FIXTURES, (message) => readCampaignReply(message));
  assert.equal(summary.total, REPLY_EVAL_FIXTURES.length);
  for (const field of REPLY_EVAL_FIELDS) {
    const score = summary.fieldAccuracy[field];
    assert.equal(score.total, REPLY_EVAL_FIXTURES.length, `field ${field} scored on all fixtures`);
    assert.ok(Number.isFinite(score.accuracy));
  }
});

test("reply eval stays at or above its recorded floor", () => {
  const summary = scoreReplyEval(REPLY_EVAL_FIXTURES, (message) => readCampaignReply(message));
  assertFloor(summary, REPLY_EVAL_FLOORS, "frozen");
});

test("harder reply eval has 30+ fixtures and stays at or above its recorded floor", () => {
  assert.ok(REPLY_EVAL_HARD_FIXTURES.length >= 30, `want at least 30 harder fixtures, have ${REPLY_EVAL_HARD_FIXTURES.length}`);
  const summary = scoreReplyEval(REPLY_EVAL_HARD_FIXTURES, (message) => readCampaignReply(message));
  assert.equal(summary.total, REPLY_EVAL_HARD_FIXTURES.length);
  assertFloor(summary, REPLY_EVAL_HARD_FLOORS, "hard");
});
