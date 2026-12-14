#!/usr/bin/env node
/**
 * Post-deploy browser smoke. Read-only against the target; see
 * docs/pilot-deployment.md for environment variables and exit codes.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSentryCheck } from "./smoke/sentry-check.mjs";
import { formatTable, redactSecrets, resolveSmokeConfig, smokeExitCode, summarizeResults } from "./smoke/smoke-lib.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const started = Date.now();

let config;
try {
  config = resolveSmokeConfig(process.env, { root });
  mkdirSync(config.outDir, { recursive: true });
} catch (error) {
  console.error(`smoke: config error: ${error.message}`);
  process.exit(4);
}
const { baseUrl, apiUrl, outDir } = config;
const resultsFile = join(outDir, "playwright-results.json");
// A reused out dir must never let an earlier run's results pass this one.
rmSync(resultsFile, { force: true });
rmSync(join(outDir, "report.json"), { force: true });

const release = config.release || (await fetch(`${apiUrl}/health`, { signal: AbortSignal.timeout(10_000) })
  .then((response) => response.json())
  .then((health) => (typeof health.release === "string" ? health.release : null))
  .catch(() => null));

const childEnv = {
  ...process.env,
  SMOKE_BASE_URL: baseUrl,
  SMOKE_API_URL: apiUrl,
  SMOKE_OUT_DIR: outDir,
  SMOKE_REQUIRE_LOGIN: config.requireLogin ? "1" : "0"
};
// The browser run has no use for the Sentry token.
delete childEnv.SENTRY_AUTH_TOKEN;

console.log(`smoke: checking ${baseUrl}`);
const run = spawnSync(
  "pnpm",
  ["--filter", "@storyboard/web", "exec", "playwright", "test", "-c", "playwright.smoke.config.ts"],
  { cwd: root, env: childEnv, stdio: "inherit", shell: process.platform === "win32" }
);

let summary;
try {
  summary = summarizeResults(JSON.parse(readFileSync(resultsFile, "utf8")));
} catch {
  summary = {
    rows: [{ project: "-", id: "RUN", title: "playwright", status: "fail", ms: 0, detail: "no results file was written" }],
    counts: { pass: 0, fail: 1, skip: 0 }
  };
}
const { rows, counts } = summary;
const browserFailed = run.status !== 0 || counts.fail > 0 || counts.pass === 0;

const token = process.env.SENTRY_AUTH_TOKEN;
const redact = (text) => redactSecrets(text, [token]);
console.log(`\n${redact(formatTable(rows))}\n`);
const sentry = await runSentryCheck({ env: process.env, release });
console.log(redact(sentry.line));
for (const issue of sentry.issues) console.log(redact(`  ${issue.shortId} ${issue.title}`));

const exitCode = smokeExitCode({ browserFailed, sentryStatus: sentry.status });
const report = {
  baseUrl,
  apiUrl,
  release,
  at: new Date().toISOString(),
  seconds: Math.round((Date.now() - started) / 1000),
  exitCode,
  counts,
  rows,
  sentry
};
const reportFile = join(outDir, "report.json");
writeFileSync(reportFile, `${redact(JSON.stringify(report, null, 2))}\n`);
const loggedOutOnly = rows.length > 0 && rows.every((row) => row.status === "skip" || /^A\d/.test(row.id));
const verdict = exitCode !== 0 ? "FAIL" : loggedOutOnly ? "PASS (logged-out only)" : "PASS";
console.log(`smoke: ${verdict} (${counts.pass} pass, ${counts.fail} fail, ${counts.skip} skip) -> ${reportFile}`);
process.exitCode = exitCode;
