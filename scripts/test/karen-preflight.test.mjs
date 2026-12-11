import assert from "node:assert/strict";
import test from "node:test";
import { findNewDependencies, formatShipGate, scanDiff } from "../karen-preflight.mjs";

const fixme = ["test", "fixme"].join(".");
const skip = ["", "skip"].join(".");
const only = ["", "only"].join(".");

function sampleDiff() {
  return [
    "diff --git a/prisma/migrations/20261211_gate/migration.sql b/prisma/migrations/20261211_gate/migration.sql",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/prisma/migrations/20261211_gate/migration.sql",
    "@@ -0,0 +1 @@",
    "+-- create table",
    "diff --git a/.env.local b/.env.local",
    "--- a/.env.local",
    "+++ b/.env.local",
    "@@ -1 +1 @@",
    "-SECRET=old",
    "+SECRET=new",
    "diff --git \"a/.github/workflows/quality.yml\" \"b/.github/workflows/quality.yml\"",
    "--- \"a/.github/workflows/quality.yml\"",
    "+++ \"b/.github/workflows/quality.yml\"",
    "@@ -8,0 +9 @@",
    "+  cancel-in-progress: true",
    "diff --git a/apps/api/test/sample.test.mjs b/apps/api/test/sample.test.mjs",
    "--- a/apps/api/test/sample.test.mjs",
    "+++ b/apps/api/test/sample.test.mjs",
    "@@ -4,2 +4,4 @@",
    " kept",
    "-" + fixme + "(\"old\")",
    "+" + fixme + "(\"new\")",
    "+it" + skip + "(\"hidden\")",
    "+describe" + only + "(\"exclusive\")",
    "diff --git a/apps/web/src/app/page.tsx b/apps/web/src/app/page.tsx",
    "--- a/apps/web/src/app/page.tsx",
    "+++ b/apps/web/src/app/page.tsx",
    "@@ -2,0 +3 @@",
    "+export const note = \"it" + skip + "\";",
    "diff --git a/package.json b/package.json",
    "--- a/package.json",
    "+++ b/package.json",
    "@@ -10,3 +10,4 @@",
    "   \"scripts\": {",
    "-    \"test\": \"old\",",
    "+    \"test\": \"new\",",
    "+    \"extra\": \"node -e 1\",",
    "   },",
    "@@ -40,3 +41,4 @@",
    "   \"dependencies\": {",
    "-    \"dotenv\": \"16.4.7\",",
    "+    \"dotenv\": \"16.4.8\",",
    "+    \"left-pad\": \"1.0.0\",",
    "   }",
    "diff --git a/.env b/notes.txt",
    "similarity index 90%",
    "rename from .env",
    "rename to notes.txt",
    "diff --git a/apps/web/package.json b/apps/web/package.json",
    "--- a/apps/web/package.json",
    "+++ b/apps/web/package.json",
    "@@ -61,0 +62 @@",
    "+    \"typescript\": \"5.9.0\",",
  ].join("\n");
}

test("scanDiff classifies sensitive paths and ignores renames that leave the category", () => {
  const scan = scanDiff(sampleDiff());
  assert.deepEqual(scan.migrations, ["prisma/migrations/20261211_gate/migration.sql"]);
  assert.deepEqual(scan.envFiles, [".env.local", ".env"]);
  assert.deepEqual(scan.workflows, [".github/workflows/quality.yml"]);
  assert.deepEqual(scan.packageJsonFiles, ["package.json", "apps/web/package.json"]);
  assert.equal(scan.files.includes(".env"), true);
  assert.equal(scan.files.includes("notes.txt"), true);
  assert.equal(scan.envFiles.includes("notes.txt"), false);
});

test("scanDiff reports only newly added focused-test markers, with new-file line numbers", () => {
  const scan = scanDiff(sampleDiff());
  assert.deepEqual(scan.skippedTests, [
    { file: "apps/api/test/sample.test.mjs", line: 5, text: `${fixme}("new")` },
    { file: "apps/api/test/sample.test.mjs", line: 6, text: `it${skip}("hidden")` },
    { file: "apps/api/test/sample.test.mjs", line: 7, text: `describe${only}("exclusive")` },
  ]);
});

test("scanDiff treats a version bump and a script line as not a new dependency", () => {
  const scan = scanDiff(sampleDiff());
  assert.deepEqual(scan.newDependencies, [
    { file: "package.json", section: "dependencies", name: "left-pad", version: "1.0.0" },
  ]);
});

test("package source comparison finds a dependency added outside the hunk header", () => {
  const before = JSON.stringify({
    scripts: { test: "old" },
    dependencies: { dotenv: "16.4.7" },
    devDependencies: { eslint: "9.0.0" },
  });
  const after = JSON.stringify({
    scripts: { test: "new", extra: "node -e 1" },
    dependencies: { dotenv: "16.4.8", "left-pad": "1.0.0" },
    devDependencies: { eslint: "9.0.0", typescript: "5.9.0" },
  });
  const diff = [
    "diff --git a/package.json b/package.json",
    "--- a/package.json",
    "+++ b/package.json",
    "@@ -61,0 +62 @@",
    "+    \"left-pad\": \"1.0.0\",",
    "diff --git a/apps/web/package.json b/apps/web/package.json",
    "--- a/apps/web/package.json",
    "+++ b/apps/web/package.json",
    "@@ -20,0 +21 @@",
    "+    \"typescript\": \"5.9.0\",",
  ].join("\n");

  assert.deepEqual(scanDiff(diff).newDependencies, []);
  assert.deepEqual(findNewDependencies(before, after), [
    { section: "dependencies", name: "left-pad", version: "1.0.0" },
    { section: "devDependencies", name: "typescript", version: "5.9.0" },
  ]);
  assert.equal(findNewDependencies("{", after), null);
  const scan = scanDiff(diff, {
    packageSources: {
      "package.json": { before, after },
      "apps/web/package.json": { before: "{", after: "" },
    },
  });
  assert.deepEqual(scan.newDependencies, [
    { file: "package.json", section: "dependencies", name: "left-pad", version: "1.0.0" },
    { file: "package.json", section: "devDependencies", name: "typescript", version: "5.9.0" },
  ]);
});

test("ship-gate summary stays within 15 lines and keeps an empty diff explicit", () => {
  const scan = scanDiff("");
  const summary = formatShipGate({
    head: "abc123",
    base: "origin/main",
    shortstat: "",
    scan,
  });
  const lines = summary.split("\n");
  assert.equal(lines.at(-1), "");
  assert.equal(lines.length - 1, 10);
  assert.ok(lines.length - 1 <= 15);
  assert.deepEqual(lines.slice(0, 4), [
    "StoryBoard ship gate",
    "HEAD abc123",
    "base origin/main",
    "diff 0 files changed",
  ]);
  assert.match(summary, /^migrations none$/m);
  assert.match(summary, /^new dependencies none$/m);

  const crowded = scanDiff(Array.from({ length: 12 }, (_, index) => [
    `diff --git a/prisma/migrations/m${index}/migration.sql b/prisma/migrations/m${index}/migration.sql`,
    "--- /dev/null",
    `+++ b/prisma/migrations/m${index}/migration.sql`,
  ].join("\n")).join("\n"));
  const longSummary = formatShipGate({ head: "abc", base: "origin/main", shortstat: "12 files changed", scan: crowded });
  assert.ok(longSummary.split("\n").length - 1 <= 15);
  assert.match(longSummary, /\(\+4 more\)/);
});
