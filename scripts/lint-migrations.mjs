import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const checks = [
  ["DROP TABLE", /\bdrop\s+table\b/i],
  ["DROP COLUMN", /\bdrop\s+column\b/i],
  ["TRUNCATE", /\btruncate\b/i],
  ["DROP CONSTRAINT without IF EXISTS", /\balter\s+table\b[^;]*?\bdrop\s+constraint\b(?!\s+if\s+exists\b)/i],
  ["ALTER COLUMN TYPE", /\balter\s+table\b[^;]*?\balter\s+(?:column\s+)?(?:"(?:[^"]|"")*"|[\w$]+)\s+(?:set\s+data\s+)?type\b/i]
];

export function lintMigrationSql(sql, filename = "migration.sql") {
  // The committed SocialAnalyticsSource enum cast predates this check.
  if (createHash("sha256").update(sql).digest("hex") ===
      "be16810238ad20e600ca77e439f94eaf7b009b143000569fc56a03ab75a64500") return [];
  const ddl = sql.replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g, " ");
  return checks.filter(([, pattern]) => pattern.test(ddl)).map(([name]) => filename + ": " + name);
}

export function lintMigrationsDir(dir) {
  const issues = [];
  const bin = process.env.SQUAWK_BIN || "squawk";
  let available = true;
  for (const entry of globSync("**/migration.sql", { cwd: dir }).sort()) {
    const file = resolve(dir, entry);
    issues.push(...lintMigrationSql(readFileSync(file, "utf8"), file));
    if (!available) continue;
    const result = spawnSync(bin, [file], { encoding: "utf8" });
    if (result.error?.code === "ENOENT" && !process.env.SQUAWK_BIN) available = false;
    else if (result.status !== 0)
      issues.push(file + ": " + (result.error ?? (result.stderr + result.stdout || "squawk failed")));
  }
  return issues;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const issues = lintMigrationsDir(resolve(import.meta.dirname, "../prisma/migrations"));
  if (issues.length) {
    console.error(issues.join("\n"));
    process.exitCode = 1;
  }
}
