import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const sql = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../../prisma/migrations/20261220120000_integration_token_health/migration.sql"),
  "utf8"
);

test("the token-health migration only adds nullable columns and an index", () => {
  assert.match(sql, /ALTER TABLE "IntegrationConnection" ADD COLUMN "healthStatus" TEXT;/);
  assert.match(sql, /ALTER TABLE "IntegrationConnection" ADD COLUMN "healthCheckedAt" TIMESTAMP\(3\);/);
  assert.match(sql, /ALTER TABLE "IntegrationConnection" ADD COLUMN "healthDetail" TEXT;/);
  assert.match(sql, /CREATE INDEX "IntegrationConnection_status_provider_idx"/);
  assert.doesNotMatch(sql, /\b(DROP|TRUNCATE|DELETE FROM|ALTER COLUMN|SET NOT NULL)\b/i);
});
