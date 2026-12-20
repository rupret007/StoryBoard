import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

test("the waitlist cohort migration timestamp stays unique among Prisma folders", () => {
  const names = readdirSync(new URL("../../../prisma/migrations/", import.meta.url))
    .filter((name) => !name.startsWith("."));
  const cohort = names.filter((name) => name.endsWith("_waitlist_cohorts"));
  assert.equal(cohort.length, 1);
  const stamp = cohort[0].split("_")[0];
  assert.deepEqual(names.filter((name) => name.startsWith(`${stamp}_`)), cohort);
});
