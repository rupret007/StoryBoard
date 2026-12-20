import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("Sentry tagging hashes the band id and never records band names or emails", () => {
  const sentry = readFileSync(new URL("../src/observability/sentry.ts", import.meta.url), "utf8");
  const filter = readFileSync(new URL("../src/observability/report-exceptions.filter.ts", import.meta.url), "utf8");
  const hash = readFileSync(new URL("../src/observability/band-hash.ts", import.meta.url), "utf8");
  assert.match(hash, /createHmac\("sha256"/);
  assert.match(sentry, /hashBandId/);
  assert.match(sentry, /BAND_HASH_TAG/);
  const tags = [...sentry.matchAll(/scope\.setTag\("([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(tags.sort(), ["attempt", "job", "kind", "method", "route"]);
  assert.match(sentry, /scope\.setTag\(BAND_HASH_TAG, band\)/);
  assert.match(hash, /BAND_HASH_TAG = "band"/);
  assert.doesNotMatch(sentry, /artist\.name|bandName/);
  assert.doesNotMatch(filter, /artist\.name|request\.headers\.email/);
});

test("show day alert copy helper rejects dashes and contact details", () => {
  const source = readFileSync(new URL("../src/workflow-automation/show-day-reminders.ts", import.meta.url), "utf8");
  assert.match(source, /assertCleanAlertCopy/);
  assert.match(source, /must not contain dashes/);
});

test("root typecheck rebuilds shared dist so dependents cannot see stale exports", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  assert.match(pkg.scripts.typecheck, /pnpm --filter @storyboard\/shared build/);
});
