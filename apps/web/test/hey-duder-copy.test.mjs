import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const panel = readFileSync(join(root, "src/app/(app)/manager/ask-storyboard-panel.tsx"), "utf8");

test("Home Hey Duder says booking works without a model key", () => {
  assert.match(panel, /No AI key needed\./);
  assert.match(panel, /home \? "No AI key needed\."/);
});
