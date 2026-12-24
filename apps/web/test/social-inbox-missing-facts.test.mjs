import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../packages/shared/src/social-inbox.ts"), "utf8");

test("age and photo questions hold 18+, kids, and camera asks", () => {
  assert.match(source, /label: "age"/);
  assert.match(source, /under 18\|minors\?\|kids\|children/);
  assert.match(source, /\(\?:18\|21\)\\\+/);
  assert.match(source, /bring a camera\|use \(\?:a \|my \|our \)\?camera/);
});

test("meet-and-greet, weather, and payment questions hold a named missing fact", () => {
  assert.match(source, /label: "meet and greet"/);
  assert.match(source, /label: "weather"/);
  assert.match(source, /label: "payment"/);
  assert.match(source, /rain or shine\|outdoors\?/);
  assert.match(source, /cash only\|credit cards\?/);
});
