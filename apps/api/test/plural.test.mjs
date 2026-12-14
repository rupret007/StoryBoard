import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const { plural } = await import(pathToFileURL(join(dir, "..", "dist", "operational-intelligence", "plural.js")).href);
const source = (file) => readFileSync(join(dir, "..", "src", file), "utf8");

test("plural picks the singular only for a count of one", () => {
  assert.equal(plural(1, "task"), "1 task");
  assert.equal(plural(2, "task"), "2 tasks");
  assert.equal(plural(0, "task"), "0 tasks");
  assert.equal(plural(1, "confirmed event"), "1 confirmed event");
  assert.equal(plural(3, "confirmed event"), "3 confirmed events");
  assert.equal(plural(1, "active opportunity", "active opportunities"), "1 active opportunity");
  assert.equal(plural(4, "active opportunity", "active opportunities"), "4 active opportunities");
});

test("Today and the weekly summary no longer use robotic plural copy", () => {
  for (const file of ["operational-intelligence/operational-intelligence.service.ts", "summary/weekly-summary.service.ts"]) {
    const text = source(file);
    assert.doesNotMatch(text, /task\(s\)|event\(s\)|opportunity\/opportunities/, file);
  }
});
