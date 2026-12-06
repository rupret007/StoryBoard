#!/usr/bin/env node
// Booking-funnel reply eval: no network.
//
// Runs the reader against the frozen fixture set and prints per-field accuracy
// and one overall score. Exits non-zero if any field is below its recorded floor.

import {
  formatReplyEvalSummary,
  listReplyEvalMisses,
  readCampaignReply,
  scoreReplyEval
} from "../dist/index.js";
import { REPLY_EVAL_FIXTURES } from "../test/fixtures/reply-eval/fixtures.mjs";
import { REPLY_EVAL_FLOORS } from "../test/fixtures/reply-eval/floors.mjs";

const summary = scoreReplyEval(REPLY_EVAL_FIXTURES, (message) => readCampaignReply(message));

process.stdout.write(formatReplyEvalSummary(summary) + "\n");

const misses = listReplyEvalMisses(summary);
if (misses !== "No misses.") process.stdout.write(misses + "\n");

const floors = REPLY_EVAL_FLOORS;
const breaches = [];
if (summary.overall + 1e-9 < floors.overall) {
  breaches.push(`overall ${summary.overall.toFixed(4)} below floor ${floors.overall}`);
}
for (const [field, min] of Object.entries(floors.fields)) {
  const got = summary.fieldAccuracy[field]?.accuracy ?? 0;
  if (got + 1e-9 < min) breaches.push(`${field} ${got.toFixed(4)} below floor ${min}`);
}
if (breaches.length) {
  process.stderr.write("\nEval floor breached:\n  " + breaches.join("\n  ") + "\n");
  process.exit(1);
}
process.stdout.write("\nAll floors held.\n");
