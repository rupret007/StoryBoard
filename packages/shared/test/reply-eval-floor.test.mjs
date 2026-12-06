import assert from "node:assert/strict";
import test from "node:test";
import {
  readCampaignReply,
  scoreReplyEval,
  REPLY_EVAL_FIELDS
} from "../dist/index.js";
import { REPLY_EVAL_FIXTURES } from "./fixtures/reply-eval/fixtures.mjs";
import { REPLY_EVAL_FLOORS } from "./fixtures/reply-eval/floors.mjs";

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
  assert.ok(
    summary.overall + 1e-9 >= REPLY_EVAL_FLOORS.overall,
    `overall ${summary.overall.toFixed(4)} < floor ${REPLY_EVAL_FLOORS.overall}`
  );
  for (const field of REPLY_EVAL_FIELDS) {
    const got = summary.fieldAccuracy[field].accuracy;
    const min = REPLY_EVAL_FLOORS.fields[field];
    assert.ok(got + 1e-9 >= min, `${field} ${got.toFixed(4)} < floor ${min}`);
  }
});
