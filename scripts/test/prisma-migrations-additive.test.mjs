import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const migrationsDir = fileURLToPath(new URL("../../prisma/migrations/", import.meta.url));
const destructive = /\bDROP\s+(TABLE|COLUMN)\b/i;

test("Prisma migrations never drop a table or column", () => {
  const folders = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.ok(folders.length > 0, "expected committed Prisma migrations");
  const offenders = [];
  for (const folder of folders) {
    const sql = readFileSync(join(migrationsDir, folder, "migration.sql"), "utf8");
    if (destructive.test(sql)) offenders.push(folder);
  }
  assert.deepEqual(offenders, [], "migrations must stay additive: no DROP TABLE or DROP COLUMN");
});

test("the system mail migration only adds an enum value and a new table", () => {
  const sql = readFileSync(join(migrationsDir, "20261220100000_notification_preferences_system_mail", "migration.sql"), "utf8");
  assert.match(sql, /ALTER TYPE "InviteDeliveryChannel" ADD VALUE IF NOT EXISTS 'system_mail'/);
  assert.match(sql, /CREATE TABLE "NotificationPreference"/);
  assert.doesNotMatch(sql, /\b(DROP|ALTER TABLE)\b/i);
});
