import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  SMOKE_PAGES,
  STAGE_LINK_PAGES,
  findSmallTapTargets,
  formatTable,
  isAllowedHttpFailure,
  redactSecrets,
  resolveSmokeConfig,
  smokeExitCode,
  summarizeResults
} from "../smoke/smoke-lib.mjs";

const fact = (patch = {}) => ({
  label: "Open tasks",
  width: 92,
  height: 20,
  left: 16,
  right: 108,
  hidden: false,
  inHiddenTree: false,
  inlineTextLink: false,
  checkboxLabelHeight: null,
  ...patch
});
const small = (patch) => findSmallTapTargets([fact(patch)], 390);

test("a short control is reported with its rounded size", () => {
  assert.deepEqual(small({ width: 92.2, height: 19.6 }), ["Open tasks 92x20"]);
  assert.deepEqual(small({ height: 44 }), []);
});

test("controls that are not on screen are ignored", () => {
  assert.deepEqual(small({ width: 0 }), []);
  assert.deepEqual(small({ height: 0 }), []);
  assert.deepEqual(small({ hidden: true }), []);
  assert.deepEqual(small({ left: -300, right: 0 }), []);
  assert.deepEqual(small({ left: 390, right: 480 }), []);
  assert.deepEqual(small({ inHiddenTree: true }), []);
});

test("inline text links and large checkbox labels are exceptions", () => {
  assert.deepEqual(small({ inlineTextLink: true }), []);
  assert.deepEqual(small({ checkboxLabelHeight: 44 }), []);
  assert.equal(small({ checkboxLabelHeight: 20 }).length, 1);
});

test("only a signed-out API refusal is an expected HTTP failure", () => {
  const apiBase = "http://localhost:3000/api";
  const signedOut = { signedOut: true, apiBase };
  assert.equal(isAllowedHttpFailure(401, `${apiBase}/auth/me`, signedOut), true);
  assert.equal(isAllowedHttpFailure(403, `${apiBase}/approvals`, signedOut), true);
  assert.equal(isAllowedHttpFailure(401, `${apiBase}/auth/me`, { signedOut: false, apiBase }), false);
  assert.equal(isAllowedHttpFailure(404, `${apiBase}/auth/me`, signedOut), false);
  assert.equal(isAllowedHttpFailure(401, "http://localhost:3000/favicon.ico", signedOut), false);
});

const report = {
  suites: [{
    title: "live.smoke.spec.ts",
    specs: [{ title: "A1 signed-out gate", tests: [{ projectName: "mobile-390", status: "expected", results: [{ status: "passed", duration: 12 }] }] }],
    suites: [{
      title: "nested",
      specs: [
        { title: "B1 /dashboard", tests: [{ projectName: "mobile-390", status: "unexpected", results: [{ status: "failed", duration: 30, error: { message: `Error: tap<44px ${"x".repeat(400)}\n  at spec` } }] }] },
        { title: "C1 /venues", tests: [{ projectName: "desktop-1280", status: "skipped", annotations: [{ type: "skip", description: "not signed in" }], results: [{ status: "skipped", duration: 0 }] }] }
      ]
    }]
  }],
  errors: []
};

test("results are flattened across nested suites with trimmed detail", () => {
  const { rows, counts } = summarizeResults(report);
  assert.deepEqual(counts, { pass: 1, fail: 1, skip: 1 });
  assert.deepEqual(rows.map((row) => [row.id, row.title, row.status]), [["A1", "signed-out gate", "pass"], ["B1", "/dashboard", "fail"], ["C1", "/venues", "skip"]]);
  assert.match(rows[1].detail, /^tap<44px x+$/);
  assert.equal(rows[1].detail.length, 240);
  assert.equal(rows[2].detail, "not signed in");
});

test("a run-level error is a failure", () => {
  const { rows, counts } = summarizeResults({ suites: [], errors: [{ message: "Error: config broke" }] });
  assert.equal(counts.fail, 1);
  assert.equal(rows[0].detail, "config broke");
});

test("the table names each status", () => {
  const table = formatTable(summarizeResults(report).rows);
  assert.match(table, /^STATUS/);
  assert.match(table, /\nPASS +mobile-390 +A1 +signed-out gate/);
  assert.match(table, /\nFAIL +mobile-390 +B1 +\/dashboard/);
  assert.match(table, /\nSKIP +desktop-1280 +C1/);
});

test("secrets are redacted everywhere", () => {
  assert.equal(redactSecrets("a tok-123 b tok-123", ["tok-123", undefined, ""]), "a [redacted] b [redacted]");
});

test("the default target is localhost and the API sits under /api", () => {
  const config = resolveSmokeConfig({}, { root: "/repo", now: new Date("2030-01-02T03:04:05.000Z") });
  assert.equal(config.baseUrl, "http://localhost:3000");
  assert.equal(config.apiUrl, "http://localhost:3000/api");
  assert.equal(config.outDir, join("/repo", "smoke-artifacts", "2030-01-02T03-04-05-000Z"));
  assert.equal(config.requireLogin, false);
  assert.equal(config.release, null);
});

test("configuration comes from the environment", () => {
  const config = resolveSmokeConfig({ SMOKE_BASE_URL: "https://storyboard.example.com/", SMOKE_OUT_DIR: "out", SMOKE_REQUIRE_LOGIN: "1", SMOKE_RELEASE: "abc" });
  assert.equal(config.apiUrl, "https://storyboard.example.com/api");
  assert.equal(config.outDir, resolve("out"));
  assert.equal(config.requireLogin, true);
  assert.equal(config.release, "abc");
});

test("unusable URLs are refused without echoing them", () => {
  for (const value of ["ftp://x", "not a url", "https://user:hunter22@example.com", "https://example.com/?token=abc"]) {
    assert.throws(() => resolveSmokeConfig({ SMOKE_BASE_URL: value }), (error) => /SMOKE_BASE_URL/.test(error.message) && !error.message.includes(value));
  }
});

test("exit codes rank browser failures above Sentry results", () => {
  assert.equal(smokeExitCode({ browserFailed: false, sentryStatus: "skipped" }), 0);
  assert.equal(smokeExitCode({ browserFailed: false, sentryStatus: "pass" }), 0);
  assert.equal(smokeExitCode({ browserFailed: true, sentryStatus: "fail" }), 1);
  assert.equal(smokeExitCode({ browserFailed: false, sentryStatus: "fail" }), 2);
  assert.equal(smokeExitCode({ browserFailed: false, sentryStatus: "error" }), 3);
  assert.equal(smokeExitCode({ browserFailed: false, sentryStatus: "config" }), 4);
  assert.equal(smokeExitCode({ browserFailed: true, sentryStatus: "config" }), 4);
});

test("the key pages are all covered once", () => {
  assert.deepEqual(SMOKE_PAGES.map((page) => page.path).sort(), [
    "/booking", "/booking?tab=campaigns", "/booking?tab=replies", "/dashboard", "/duder", "/grok-bot", "/show-day", "/team", "/venues"
  ]);
  // Stage mode has no fixed URL; the smoke follows the app's own link to it.
  assert.equal(STAGE_LINK_PAGES[0], "/show-day");
});
