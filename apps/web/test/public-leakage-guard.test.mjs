import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function collectFiles(dir, ext = [".ts", ".tsx"]) {
  const files = [];
  try {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) files.push(...collectFiles(full, ext));
      else if (ext.some((e) => full.endsWith(e))) files.push(full);
    }
  } catch {
    /* dir might not exist yet */
  }
  return files;
}

const publicDir = join(root, "src", "app", "(public)");
const landingDir = join(root, "src", "components", "landing");

const publicFiles = [...collectFiles(publicDir), ...collectFiles(landingDir)];

test("public route group has at least one file to test", () => {
  assert.ok(publicFiles.length > 0, "expected files in (public)/ or components/landing/");
});

test("public pages do not import api-server or serverApiFetch", () => {
  for (const file of publicFiles) {
    const content = readFileSync(file, "utf8");
    const rel = file.replace(root + "/", "");
    assert.doesNotMatch(
      content,
      /api-server|serverApiFetch/,
      `${rel} must not import api-server or serverApiFetch`
    );
  }
});

test("public pages do not contain Stalemate, Rad Dad, or Grok Bot", () => {
  const forbidden = /Stalemate|Rad Dad|Grok Bot/i;
  for (const file of publicFiles) {
    const content = readFileSync(file, "utf8");
    const rel = file.replace(root + "/", "");
    assert.doesNotMatch(content, forbidden, `${rel} must not mention Stalemate, Rad Dad, or Grok Bot`);
  }
});

test("public pages do not mention 'all in one' or 'all-in-one'", () => {
  const pattern = /all[- ]in[- ]one/i;
  for (const file of publicFiles) {
    const content = readFileSync(file, "utf8");
    const rel = file.replace(root + "/", "");
    assert.doesNotMatch(content, pattern, `${rel} must not use "all in one" or "all-in-one"`);
  }
});
