import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireTestDatabaseUrl } from "../test-database.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const TEST_URL = "postgresql://storyboard:storyboard@localhost:5432/storyboard_test?schema=public";
const CANARY = "postgresql://u:p@neon-prod-canary.invalid/neondb";

test("an inherited DIRECT_DATABASE_URL that differs from the test URL is refused without echoing it", () => {
  assert.throws(
    () => requireTestDatabaseUrl({ STORYBOARD_TEST_DATABASE_URL: TEST_URL, DATABASE_URL: "", DIRECT_DATABASE_URL: CANARY }),
    (error) => /DIRECT_DATABASE_URL/.test(error.message) && !error.message.includes("canary") && !error.message.includes("postgresql://")
  );
  assert.equal(requireTestDatabaseUrl({ STORYBOARD_TEST_DATABASE_URL: TEST_URL, DIRECT_DATABASE_URL: TEST_URL }), TEST_URL);
  assert.equal(requireTestDatabaseUrl({ STORYBOARD_TEST_DATABASE_URL: TEST_URL, DIRECT_DATABASE_URL: "  " }), TEST_URL);
});

test("prepare-test-database runs Prisma with DIRECT_DATABASE_URL forced to the test URL, even when .env sets it", () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-direct-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const log = join(dir, "calls.log");
    writeFileSync(join(bin, "pnpm"), '#!/bin/sh\nprintf "%s|%s|%s\\n" "$*" "$DATABASE_URL" "$DIRECT_DATABASE_URL" >> "' + log + '"\n');
    chmodSync(join(bin, "pnpm"), 0o755);
    // A canary .env in a temp dir, loaded through DOTENV_CONFIG_PATH. repo/.env is never read, written or deleted.
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "DIRECT_DATABASE_URL=" + CANARY + "\n");
    const repoEnv = join(root, ".env");
    const before = existsSync(repoEnv) ? readFileSync(repoEnv) : null;
    let result;
    try {
      result = spawnSync(process.execPath, ["scripts/prepare-test-database.mjs"], {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, PATH: bin + ":" + process.env.PATH, DOTENV_CONFIG_PATH: envFile, STORYBOARD_TEST_DATABASE_URL: TEST_URL, DATABASE_URL: "", DIRECT_DATABASE_URL: "" }
      });
    } finally {
      const after = existsSync(repoEnv) ? readFileSync(repoEnv) : null;
      assert.equal(before === null ? after === null : after !== null && before.equals(after), true, "repo/.env must not be modified");
    }
    assert.equal(result.status, 0, result.stderr);
    const lines = readFileSync(log, "utf8").trim().split("\n");
    assert.equal(lines.length, 2);
    for (const line of lines) {
      const [, database, directUrl] = line.split("|");
      assert.equal(database, TEST_URL);
      assert.equal(directUrl, TEST_URL);
      assert.equal(line.includes("canary"), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prepare-test-database refuses an inherited canary DIRECT_DATABASE_URL before running Prisma", () => {
  const result = spawnSync(process.execPath, ["scripts/prepare-test-database.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, STORYBOARD_TEST_DATABASE_URL: TEST_URL, DATABASE_URL: "", DIRECT_DATABASE_URL: CANARY }
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DIRECT_DATABASE_URL/);
  assert.equal((result.stderr + result.stdout).includes("canary"), false);
});

test("check-pilot-worker migrates with DIRECT_DATABASE_URL forced to its own database", () => {
  const source = readFileSync(join(root, "scripts/check-pilot-worker.mjs"), "utf8");
  const call = source.split("\n").find((line) => line.includes('"migrate", "deploy"'));
  assert.ok(call, "migrate deploy call present");
  assert.match(call, /DIRECT_DATABASE_URL: dbUrl/);
});

test("Prisma ignores a canary DIRECT_DATABASE_URL in .env when the child env forces the direct URL", () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-pilot-direct-"));
  const repoEnv = join(root, ".env");
  const before = existsSync(repoEnv) ? readFileSync(repoEnv) : null;
  try {
    const envFile = join(dir, ".env");
    writeFileSync(envFile, "DIRECT_DATABASE_URL=" + CANARY + "\n");
    const probe = "import { resolvePrismaDatasourceUrl } from " + JSON.stringify(join(root, "prisma/datasource-url.mjs")) + "; console.log(resolvePrismaDatasourceUrl(process.env));";
    const dbUrl = "postgresql://storyboard:x@127.0.0.1:1/storyboard_worker_test";
    const run = (extra) => spawnSync(process.execPath, ["--import", "dotenv/config", "--input-type=module", "-e", probe], {
      cwd: root, encoding: "utf8", env: { PATH: process.env.PATH, DOTENV_CONFIG_PATH: envFile, DATABASE_URL: dbUrl, ...extra }
    });
    const unguarded = run({});
    assert.equal(unguarded.stdout.trim(), CANARY, "without the fix, .env's direct URL wins");
    const guarded = run({ DIRECT_DATABASE_URL: dbUrl });
    assert.equal(guarded.stdout.trim(), dbUrl);
  } finally {
    const after = existsSync(repoEnv) ? readFileSync(repoEnv) : null;
    assert.equal(before === null ? after === null : after !== null && before.equals(after), true, "repo/.env must not be modified");
    rmSync(dir, { recursive: true, force: true });
  }
});
