import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const { resolvePrismaDatasourceUrl } = createRequire(import.meta.url)("../../../prisma/datasource-url.mjs");

const pooled = "postgresql://app:secret@pooled.example/storyboard?sslmode=require";
const direct = "postgresql://app:secret@direct.example/storyboard?sslmode=require";

test("Prisma migrations use DATABASE_URL when DIRECT_DATABASE_URL is omitted", () => {
  assert.equal(resolvePrismaDatasourceUrl({ DATABASE_URL: pooled }), pooled);
  assert.equal(resolvePrismaDatasourceUrl({ DATABASE_URL: `  ${pooled}  ` }), pooled);
  assert.equal(resolvePrismaDatasourceUrl({ DATABASE_URL: pooled, DIRECT_DATABASE_URL: "   " }), pooled);
  assert.equal(resolvePrismaDatasourceUrl({ DATABASE_URL: pooled, DIRECT_DATABASE_URL: "" }), pooled);
});

test("Prisma migrations use DIRECT_DATABASE_URL when it is set", () => {
  assert.equal(resolvePrismaDatasourceUrl({ DATABASE_URL: pooled, DIRECT_DATABASE_URL: direct }), direct);
  assert.equal(resolvePrismaDatasourceUrl({ DATABASE_URL: pooled, DIRECT_DATABASE_URL: ` ${direct} ` }), direct);
  assert.equal(resolvePrismaDatasourceUrl({ DIRECT_DATABASE_URL: direct }), direct);
});

test("Prisma migrations fail closed when neither connection string is set", () => {
  assert.throws(() => resolvePrismaDatasourceUrl({}), /DATABASE_URL is required/);
  assert.throws(() => resolvePrismaDatasourceUrl({ DATABASE_URL: "  ", DIRECT_DATABASE_URL: "\t" }), /DATABASE_URL is required/);
});
