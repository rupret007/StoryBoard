import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ESLint } from "eslint";
import { lintMigrationSql, lintMigrationsDir } from "../lint-migrations.mjs";
import { assertZeroProviderCalls } from "./helpers/nock-zero-call.mjs";

const eslint = new ESLint({ overrideConfig: { languageOptions: { parserOptions: { projectService: false } } } });
async function violation(filePath, code, rule, count = 1) {
  const [result] = await eslint.lintText(code, { filePath });
  assert.deepEqual(result.messages.map(m => [m.ruleId, m.severity]),
    Array(count).fill([rule, 2]), JSON.stringify(result.messages));
}
test("new UI must use semantic colors and accessible markup", async () => {
  const file = "apps/web/src/app/fixture.tsx";
  await violation(file, 'export default <div className="text-amber-100" style={{color:"#ff00aa"}}/>', "bandduder/no-raw-palette", 2);
  await violation(file, 'export default <img src="/logo"/>', "jsx-a11y/alt-text");
});

test("domain modules cannot import SDKs or dispatch drafts", async () => {
  const file = "apps/api/src/booking/fixture.ts";
  for (const sdk of ["stripe", "openai"])
    await violation(file, 'import "' + sdk + '";', "bandduder/no-provider-sdk-in-domain");
  for (const call of ["transport.sendMail()", "gmail.sendMessage()", "adapter.publish()", "sender.send()"])
    await violation(file, call, "bandduder/drafts-stay-drafts");
  await violation(file, "eval(input)", "security/detect-eval-with-expression");
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "r11-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("dependency-cruiser rejects every forbidden edge", t => {
  const cwd = fixture(t);
  for (const [file, source] of Object.entries({
    "apps/web/tsconfig.json": '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}',
    "apps/web/src/app/(public)/page.ts": 'import "@/lib/api-server";',
    "apps/web/src/lib/api-server.ts": "export {};",
    "apps/web/client.ts": 'import "../api/src/domain";',
    "apps/api/src/domain.ts": 'import "./social/social-adapters";',
    "apps/api/src/social/social-adapters.ts": "export {};"
  })) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), source);
  }
  const result = spawnSync(process.execPath, [resolve("node_modules/dependency-cruiser/bin/dependency-cruiser.mjs"),
    "--config", resolve(".dependency-cruiser.cjs"), "apps"], { cwd, encoding: "utf8" });
  assert.notEqual(result.status, 0, result.stderr);
  for (const rule of ["web-no-api", "public-no-session", "send-adapters-only-at-gates"])
    assert.ok((result.stdout + result.stderr).includes(rule), result.stdout + result.stderr);
});

test("SQL checks reject destructive DDL and ignore comments", t => {
  const dir = fixture(t);
  mkdirSync(join(dir, "001"));
  writeFileSync(join(dir, "001/migration.sql"), "DROP TABLE x; ALTER TABLE y DROP COLUMN z;");
  assert.ok(lintMigrationsDir(dir).length >= 2);
  for (const sql of ["DROP TABLE x", "ALTER TABLE x DROP COLUMN y", "TRUNCATE x",
    "ALTER TABLE x DROP CONSTRAINT c", 'ALTER TABLE x ALTER COLUMN "id" TYPE bigint'])
    assert.equal(lintMigrationSql(sql).length, 1);
  assert.deepEqual(lintMigrationSql("-- DROP TABLE x\nALTER TABLE x DROP CONSTRAINT IF EXISTS c;"), []);
});

test("denied paths cannot hide an attempted HTTP call by swallowing errors", async () => {
  await assertZeroProviderCalls(async () => "denied");
  await assert.rejects(assertZeroProviderCalls(() => fetch("https://provider.invalid/send").catch(() => {})),
    /zero outbound HTTP calls/);
});

test("an explicitly configured Squawk failure is reported for each migration", t => {
  const dir = fixture(t);
  const bin = join(dir, "squawk");
  writeFileSync(bin, "#!/bin/sh\necho fixture-violation >&2\nexit 1\n", { mode: 0o755 });
  for (const version of ["001", "002"]) {
    mkdirSync(join(dir, version));
    writeFileSync(join(dir, version, "migration.sql"), "SELECT 1;");
  }
  const previous = process.env.SQUAWK_BIN;
  try {
    process.env.SQUAWK_BIN = bin;
    const errors = lintMigrationsDir(dir);
    assert.equal(errors.length, 2);
    for (const error of errors) assert.match(error, /fixture-violation/);
  } finally {
    if (previous === undefined) delete process.env.SQUAWK_BIN;
    else process.env.SQUAWK_BIN = previous;
  }
});

test("Knip detects an orphan source file and unused package", t => {
  const cwd = fixture(t);
  mkdirSync(join(cwd, "apps/api/src"), { recursive: true });
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "fixture", workspaces: ["apps/*"] }));
  writeFileSync(join(cwd, "apps/api/package.json"), JSON.stringify({ name: "api", dependencies: { unused: "1.0.0" } }));
  writeFileSync(join(cwd, "apps/api/src/main.ts"), "export {};");
  writeFileSync(join(cwd, "apps/api/src/orphan.ts"), "export const forgotten = true;");
  const result = spawnSync(process.execPath, [resolve("node_modules/knip/bin/knip.js"),
    "--config", resolve("knip.json"), "--reporter", "compact"], { cwd, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /orphan\.ts/);
  assert.match(result.stdout + result.stderr, /\bunused\b/);
});
