import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

test("the waitlist cohort migration timestamp stays unique among Prisma folders", () => {
  const names = readdirSync(new URL("../../../prisma/migrations/", import.meta.url))
    .filter((name) => !name.startsWith("."));
  const cohort = names.filter((name) => name.endsWith("_waitlist_cohorts"));
  assert.equal(cohort.length, 1);
  const stamp = cohort[0].split("_")[0];
  assert.deepEqual(names.filter((name) => name.startsWith(`${stamp}_`)), cohort);
});

test("band routines migration timestamp stays unique and after provider keys", () => {
  const names = readdirSync(new URL("../../../prisma/migrations/", import.meta.url)).sort();
  const migration = "20261221030000_band_routines";
  assert.deepEqual(names.filter((name) => name.startsWith("20261221030000_")), [migration]);
  const sql = readFileSync(new URL("../../../prisma/migrations/" + migration + "/migration.sql", import.meta.url), "utf8");
  assert.ok(sql.startsWith("BEGIN;\nSET LOCAL lock_timeout = '5s';\nSET LOCAL statement_timeout = '30s';"));
  assert.ok(sql.trimEnd().endsWith("COMMIT;"));
  assert.ok(names.indexOf(migration) > names.indexOf("20261221020000_byok_provider_keys"));
});

test("approval revision foundation follows waitlist cohorts with a unique timestamp", () => {
  const names = readdirSync(new URL("../../../prisma/migrations/", import.meta.url)).sort();
  const migration = "20261221000000_approval_revision_foundation";
  assert.deepEqual(names.filter(name => name.startsWith("20261221000000_")), [migration]);
  const sql = readFileSync(new URL("../../../prisma/migrations/" + migration + "/migration.sql", import.meta.url), "utf8");
  assert.ok(sql.startsWith("BEGIN;\nSET LOCAL lock_timeout = '5s';\nSET LOCAL statement_timeout = '30s';"));
  assert.ok(sql.trimEnd().endsWith("COMMIT;"));
  assert.ok(names.indexOf(migration) > names.indexOf("20261220150000_waitlist_cohorts"));
});
