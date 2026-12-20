#!/usr/bin/env node
/**
 * Re-encrypt stored integration secrets under a new key (or roll back).
 * Dry run by default; --apply writes. See docs/developer-runbook.md
 * ("Rotate the integration secrets key"). Logic lives in
 * scripts/lib/rotate-integration-secrets.mjs; SecretBox comes from the API build.
 */
import "dotenv/config";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import {
  formatRotateIntegrationSecretsReport,
  parseRotateIntegrationSecretsArgs,
  rotateIntegrationSecrets,
  ROTATE_INTEGRATION_SECRETS_USAGE
} from "./lib/rotate-integration-secrets.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const secretBoxPath = resolve(root, "apps/api/dist/integrations/crypto/secret-box.js");

let args;
try {
  args = parseRotateIntegrationSecretsArgs(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(ROTATE_INTEGRATION_SECRETS_USAGE);
  process.exit(2);
}
if (args.help) {
  console.log(ROTATE_INTEGRATION_SECRETS_USAGE);
  process.exit(0);
}
if (!existsSync(secretBoxPath)) {
  console.error("The rotation needs the API build. Run: pnpm --filter @storyboard/api build");
  process.exit(1);
}
const connectionString = process.env.DIRECT_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
if (!connectionString) {
  console.error("DATABASE_URL is required for the secrets rotation.");
  process.exit(1);
}

const { SecretBox } = createRequire(import.meta.url)(secretBoxPath);
let box;
try {
  box = new SecretBox(process.env.INTEGRATION_SECRETS_ENCRYPTION_KEY, process.env.INTEGRATION_SECRETS_KEYS);
} catch (error) {
  // SecretBox errors name the problem, never key text.
  console.error(error instanceof Error ? error.message : "The integration secrets keys are invalid.");
  process.exit(1);
}
if (!box.configured()) {
  console.error("Set INTEGRATION_SECRETS_KEYS (and INTEGRATION_SECRETS_ENCRYPTION_KEY while v: 1 rows remain).");
  process.exit(1);
}

const client = new pg.Client({ connectionString });
let exitCode = 0;
try {
  await client.connect();
  const report = await rotateIntegrationSecrets(client, {
    box,
    SecretBox,
    targetKid: args.targetKid,
    apply: args.apply,
    batchSize: args.batchSize,
    artistIds: args.artistIds
  });
  console.log(formatRotateIntegrationSecretsReport(report));
  if (report.failed.length) exitCode = 1;
} catch (error) {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : null;
  const message = error instanceof Error && /^Key id |^No integration secrets key/.test(error.message) ? error.message : null;
  console.error(message ?? `Rotation stopped (database error code ${code ?? "unknown"}). The open batch was rolled back.`);
  exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
process.exit(exitCode);
