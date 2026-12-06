#!/usr/bin/env node
// Booking-funnel reply eval: no network.
//
// Runs the reader against the frozen fixture set and the harder set, prints
// per-field accuracy, and exits non-zero if any recorded floor is missed.
// Frozen floors and hard floors are tracked separately so a harder fixture
// cannot lower the frozen floor.

import {
  formatReplyEvalSummary,
  listReplyEvalMisses,
  readCampaignReply,
  scoreReplyEval
} from "../dist/index.js";
import { REPLY_EVAL_FIXTURES } from "../test/fixtures/reply-eval/fixtures.mjs";
import { REPLY_EVAL_HARD_FIXTURES } from "../test/fixtures/reply-eval/hard-fixtures.mjs";
import { REPLY_EVAL_FLOORS, REPLY_EVAL_HARD_FLOORS } from "../test/fixtures/reply-eval/floors.mjs";

function runSet(label, fixtures, floors) {
  const summary = scoreReplyEval(fixtures, (message) => readCampaignReply(message));
  process.stdout.write(`${label}\n${formatReplyEvalSummary(summary)}\n`);
  const misses = listReplyEvalMisses(summary);
  if (misses !== "No misses.") process.stdout.write(misses + "\n");
  const breaches = [];
  if (summary.overall + 1e-9 < floors.overall) {
    breaches.push(`overall ${summary.overall.toFixed(4)} below floor ${floors.overall}`);
  }
  for (const [field, min] of Object.entries(floors.fields)) {
    const got = summary.fieldAccuracy[field]?.accuracy ?? 0;
    if (got + 1e-9 < min) breaches.push(`${field} ${got.toFixed(4)} below floor ${min}`);
  }
  return { summary, breaches };
}

const frozen = runSet("Frozen fixtures:", REPLY_EVAL_FIXTURES, REPLY_EVAL_FLOORS);
process.stdout.write("\n");
const hard = runSet("Harder fixtures:", REPLY_EVAL_HARD_FIXTURES, REPLY_EVAL_HARD_FLOORS);

const breaches = [
  ...frozen.breaches.map((line) => `frozen ${line}`),
  ...hard.breaches.map((line) => `hard ${line}`)
];
if (breaches.length) {
  process.stderr.write("\nEval floor breached:\n  " + breaches.join("\n  ") + "\n");
  process.exit(1);
}
process.stdout.write("\nAll floors held.\n");
