import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../src", import.meta.url));

function sourceFiles(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, files);
    else if (/\.(tsx|ts)$/.test(name)) files.push(path);
  }
  return files;
}

test("production screens do not hardcode a pilot band name", () => {
  const hits = sourceFiles(root).filter((file) => /rad dad|stalemate/i.test(readFileSync(file, "utf8")));
  assert.deepEqual(hits.map((file) => file.slice(root.length + 1)), []);
});
