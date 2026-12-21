/**
 * Re-encrypts stored integration secrets under one key id.
 *
 * Covers IntegrationConnection.encryptedSecrets.blob,
 * PersonalGoogleConnection.encryptedSecrets.blob,
 * BandLlmCredential.encryptedPayload and SocialPageSelection.encryptedPayload. Each batch runs in one transaction
 * with its rows locked. A row that does not decrypt rolls its whole batch back
 * and stops an applied run. A dry run decrypts and re-seals every row inside a
 * transaction that is always rolled back.
 *
 * Reports name row ids, counts and key ids only. Never key or payload text.
 * `updatedAt` is not touched, so a rotation never looks like a reconnect.
 */
import { isDeepStrictEqual } from "node:util";

export const ROTATE_INTEGRATION_SECRETS_USAGE = `Usage: node scripts/rotate-integration-secrets.mjs [options]

Re-encrypts BandLlmCredential, IntegrationConnection, PersonalGoogleConnection and
SocialPageSelection secrets with the first INTEGRATION_SECRETS_KEYS entry.
Dry run by default.

Options:
  --apply             Write the re-encrypted rows (otherwise dry run).
  --target-kid <kid>  Encrypt under this keyring key id instead of the first one.
  --rollback          Re-encrypt as v: 1 payloads under
                      INTEGRATION_SECRETS_ENCRYPTION_KEY, which the previous
                      release reads. Same as --target-kid legacy.
  --batch-size <n>    Rows per transaction (1-1000, default 100).
  --artist-id <id>    Only this band's rows (repeatable). Default: every row.
  --help              Show this help.

Keys come from INTEGRATION_SECRETS_KEYS (kid:base64key,...) and
INTEGRATION_SECRETS_ENCRYPTION_KEY. Keep every key that still encrypts a row
configured until the run reports 0 rows left to rewrite.`;

export function parseRotateIntegrationSecretsArgs(argv) {
  const args = { apply: false, targetKid: null, batchSize: 100, artistIds: [], help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--apply") args.apply = true;
    else if (flag === "--dry-run") args.apply = false;
    else if (flag === "--help" || flag === "-h") args.help = true;
    else if (flag === "--rollback") {
      if (args.targetKid && args.targetKid !== "legacy") throw new Error("--rollback cannot be combined with --target-kid");
      args.targetKid = "legacy";
    } else if (flag === "--target-kid") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error("--target-kid needs a key id");
      if (args.targetKid === "legacy" && value !== "legacy") throw new Error("--rollback cannot be combined with --target-kid");
      args.targetKid = value;
      i += 1;
    } else if (flag === "--artist-id") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error("--artist-id needs a band id");
      args.artistIds.push(value);
      i += 1;
    } else if (flag === "--batch-size") {
      const value = Number(argv[i + 1]);
      if (!Number.isInteger(value) || value < 1 || value > 1000) throw new Error("--batch-size must be an integer from 1 to 1000");
      args.batchSize = value;
      i += 1;
    } else {
      throw new Error(`Unknown option ${flag}`);
    }
  }
  return args;
}

/** The three stored-secret columns. Identifiers are fixed here, never from input. */
export const SECRET_MODELS = [
  {
    model: "IntegrationConnection",
    keys: ["id"],
    column: "encryptedSecrets",
    wrapped: true,
    listSql: (scoped) => `SELECT "id" FROM "IntegrationConnection" WHERE "encryptedSecrets" IS NOT NULL${scoped ? ` AND "artistId" = ANY($1::text[])` : ""} ORDER BY "id"`,
    lockSql: `SELECT "id", "encryptedSecrets" AS value FROM "IntegrationConnection" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR UPDATE`,
    updateSql: `UPDATE "IntegrationConnection" SET "encryptedSecrets" = jsonb_set("encryptedSecrets", '{blob}', to_jsonb($2::text)) WHERE "id" = $1`
  },
  {
    model: "PersonalGoogleConnection",
    keys: ["artistId", "operatorId"],
    column: "encryptedSecrets",
    wrapped: true,
    listSql: (scoped) => `SELECT "artistId", "operatorId" FROM "PersonalGoogleConnection"${scoped ? ` WHERE "artistId" = ANY($1::text[])` : ""} ORDER BY "artistId", "operatorId"`,
    lockSql: `SELECT "artistId", "operatorId", "encryptedSecrets" AS value FROM "PersonalGoogleConnection"
      WHERE ("artistId", "operatorId") IN (SELECT * FROM unnest($1::text[], $2::text[])) ORDER BY "artistId", "operatorId" FOR UPDATE`,
    updateSql: `UPDATE "PersonalGoogleConnection" SET "encryptedSecrets" = jsonb_set("encryptedSecrets", '{blob}', to_jsonb($3::text))
      WHERE "artistId" = $1 AND "operatorId" = $2`
  },
  {
    model: "SocialPageSelection",
    keys: ["id"],
    column: "encryptedPayload",
    wrapped: false,
    listSql: (scoped) => `SELECT "id" FROM "SocialPageSelection"${scoped ? ` WHERE "artistId" = ANY($1::text[])` : ""} ORDER BY "id"`,
    lockSql: `SELECT "id", "encryptedPayload" AS value FROM "SocialPageSelection" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR UPDATE`,
    updateSql: `UPDATE "SocialPageSelection" SET "encryptedPayload" = $2 WHERE "id" = $1`
  },
  {
    model: "BandLlmCredential",
    keys: ["id"],
    column: "encryptedPayload",
    wrapped: false,
    listSql: (scoped) => `SELECT "id" FROM "BandLlmCredential"${scoped ? ` WHERE "artistId" = ANY($1::text[])` : ""} ORDER BY "id"`,
    lockSql: `SELECT "id", "artistId", "provider", "encryptedPayload" AS value FROM "BandLlmCredential" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR UPDATE`,
    updateSql: `UPDATE "BandLlmCredential" SET "encryptedPayload" = $2 WHERE "id" = $1`
  }
];

function rowLabel(spec, row) {
  return spec.keys.map((key) => row[key]).join("/");
}

function lockParams(spec, batch) {
  return spec.keys.length === 1
    ? [batch.map((row) => row[spec.keys[0]])]
    : spec.keys.map((key) => batch.map((row) => row[key]));
}

function blobOf(spec, value) {
  if (!spec.wrapped) return typeof value === "string" && value ? value : null;
  const parsed = typeof value === "string" ? safeJson(value) : value;
  return parsed && typeof parsed === "object" && typeof parsed.blob === "string" && parsed.blob ? parsed.blob : null;
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * @param {{ query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }} client  node-postgres client
 * @param {{ box: any, SecretBox: any, targetKid?: string | null, apply?: boolean, batchSize?: number }} options
 */
export async function rotateIntegrationSecrets(client, options) {
  const { box, SecretBox } = options;
  const apply = options.apply === true;
  const batchSize = options.batchSize ?? 100;
  const targetKid = options.targetKid ?? box.activeKid();
  const artistIds = options.artistIds?.length ? [...options.artistIds] : null;
  if (!targetKid) throw new Error("No integration secrets key is configured.");
  if (!box.kids().includes(targetKid)) {
    throw new Error(`Key id "${targetKid}" is not configured. Configured key ids: ${box.kids().join(", ") || "none"}.`);
  }
  const report = { apply, targetKid, artistIds, models: {}, failed: [], stopped: false };
  for (const spec of SECRET_MODELS) {
    const stats = { total: 0, rewritten: 0, alreadyCurrent: 0, noBlob: 0, failed: 0 };
    report.models[spec.model] = stats;
    if (report.stopped) continue;
    const { rows: keys } = artistIds
      ? await client.query(spec.listSql(true), [artistIds])
      : await client.query(spec.listSql(false));
    stats.total = keys.length;
    for (let start = 0; start < keys.length; start += batchSize) {
      const batch = keys.slice(start, start + batchSize);
      const pending = { rewritten: 0, alreadyCurrent: 0, noBlob: 0 };
      const failures = [];
      await client.query("BEGIN");
      try {
        const { rows } = await client.query(spec.lockSql, lockParams(spec, batch));
        // A row deleted since the listing is simply gone; it has no secret left.
        for (const row of rows) {
          const blob = blobOf(spec, row.value);
          if (!blob) {
            pending.noBlob += 1;
            continue;
          }
          let plain;
          try {
            plain = box.decryptJson(blob);
            if (spec.model === "BandLlmCredential" && (plain?.artistId !== row.artistId || plain.provider !== row.provider)) {
              throw new Error("Credential binding mismatch");
            }
            if (!SecretBox.needsRewrite(blob, targetKid)) {
              pending.alreadyCurrent += 1;
              continue;
            }
          } catch (error) {
            failures.push({ model: spec.model, row: rowLabel(spec, row), reason: reasonOf(error) });
            continue;
          }
          const next = box.encryptJsonWith(plain, targetKid);
          if (!isDeepStrictEqual(box.decryptJson(next), plain)) {
            failures.push({ model: spec.model, row: rowLabel(spec, row), reason: "re-encrypted payload did not verify" });
            continue;
          }
          await client.query(spec.updateSql, [...spec.keys.map((key) => row[key]), next]);
          pending.rewritten += 1;
        }
        if (failures.length || !apply) {
          await client.query("ROLLBACK");
        } else {
          await client.query("COMMIT");
        }
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
      stats.rewritten += failures.length && apply ? 0 : pending.rewritten;
      stats.alreadyCurrent += pending.alreadyCurrent;
      stats.noBlob += pending.noBlob;
      stats.failed += failures.length;
      report.failed.push(...failures);
      if (failures.length && apply) {
        report.stopped = true;
        break;
      }
    }
  }
  return report;
}

function reasonOf(error) {
  const message = error instanceof Error ? error.message : "";
  // SecretBox messages name the problem only; anything else is not echoed.
  return /^(Unreadable secrets blob|Unsupported secrets blob version|Secrets blob did not decrypt|No integration secrets key with id)/.test(message)
    ? message
    : "did not decrypt";
}

export function formatRotateIntegrationSecretsReport(report) {
  const lines = [
    `${report.apply ? "Applied" : "Dry run"}: re-encrypt under key id "${report.targetKid}"${report.targetKid === "legacy" ? " (v: 1 rollback format)" : ""}${report.artistIds ? ` for ${report.artistIds.length} band(s)` : ""}.`
  ];
  for (const [model, stats] of Object.entries(report.models)) {
    lines.push(`${model}: ${stats.total} rows, ${stats.rewritten} ${report.apply ? "re-encrypted" : "would be re-encrypted"}, ${stats.alreadyCurrent} already current, ${stats.noBlob} without secrets, ${stats.failed} failed.`);
  }
  for (const failure of report.failed) lines.push(`Failed: ${failure.model} ${failure.row}: ${failure.reason}.`);
  if (report.stopped) lines.push("Stopped at the first failed batch. That batch was rolled back; earlier batches stay committed and are readable with the configured keys.");
  else if (!report.apply) lines.push("Nothing was written. Re-run with --apply to write.");
  return lines.join("\n");
}
