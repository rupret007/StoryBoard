import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../packages/shared/src/deal-flow.ts"), "utf8");

test("a deal acceptance starter asks for advance details and promises no follow-up", () => {
  assert.match(source, /Please send load-in, set times and the rest of the advance when you can/);
  assert.doesNotMatch(source, /We'll follow up about load-in/);
});
