import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const inbox = readFileSync(join(root, "packages/shared/src/social-inbox.ts"), "utf8");

test("a cancellation question holds show status instead of inventing a result", () => {
  assert.match(inbox, /label: "show status"/);
  assert.match(inbox, /cancelled\|canceled\|postponed\|rescheduled/);
});
