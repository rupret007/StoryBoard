import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const dir = dirname(fileURLToPath(import.meta.url));

test("weekly summary service keeps its constructor visible to ESM import()", async () => {
  const source = readFileSync(join(dir, "../src/summary/weekly-summary.service.ts"), "utf8");
  assert.match(source, /export class WeeklySummaryService/);
  assert.doesNotMatch(source, /^export (async )?function /m);
  const module = await import(pathToFileURL(join(dir, "../dist/summary/weekly-summary.service.js")).href);
  assert.equal(typeof module.WeeklySummaryService, "function");
});

test("dashboard home helpers stay importable without hiding the home service constructor", async () => {
  const module = await import(pathToFileURL(join(dir, "../dist/dashboard/dashboard-home.service.js")).href);
  const loaded = module.default ?? module;
  assert.equal(typeof loaded.DashboardHomeService, "function");
  assert.equal(typeof loaded.dashboardMetrics, "function");
});
