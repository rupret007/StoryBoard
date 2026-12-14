import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/app/(app)/tasks/tasks-client.tsx", import.meta.url), "utf8");

test("the wide tasks table scrolls inside a positioned container", () => {
  // The table has a visually hidden (position: absolute) "Actions" header. Without a positioned scroller it
  // escapes the overflow clip and widens the whole page on desktop (about 370px of sideways scroll).
  const wrapper = source.match(/<div className="([^"]*overflow-x-auto[^"]*)"[^>]*aria-label=\{[^}]*tasks table/);
  assert.ok(wrapper, "tasks table scroll wrapper should exist");
  assert.match(wrapper[1], /\brelative\b/);
});
