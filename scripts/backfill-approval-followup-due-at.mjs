#!/usr/bin/env node
/**
 * Backfill missing campaign.recipients[].followUpDueAt on campaign pitch
 * approvals (outbound_email_batch / outbound_email_send_batch) that have not
 * run yet. Dry-run by default; --apply writes. See docs/developer-runbook.md
 * ("Backfill missing pitch follow-up dates"). Logic and tests live in
 * packages/shared/src/approval-follow-up-backfill.ts.
 */
import "dotenv/config";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";

const modulePath = resolve("packages/shared/dist/approval-follow-up-backfill.js");
if (!existsSync(modulePath)) {
  console.error("The backfill needs the @storyboard/shared build. Run: pnpm --filter @storyboard/shared build");
  process.exit(1);
}
const loaded = await import(pathToFileURL(modulePath).href);
const {
  APPROVAL_FOLLOW_UP_BACKFILL_USAGE,
  backfillApprovalFollowUpDueAt,
  formatApprovalFollowUpBackfillReport,
  parseApprovalFollowUpBackfillArgs
} = loaded.default ?? loaded;

let args;
try {
  args = parseApprovalFollowUpBackfillArgs(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(APPROVAL_FOLLOW_UP_BACKFILL_USAGE);
  process.exit(2);
}
if (args.help) {
  console.log(APPROVAL_FOLLOW_UP_BACKFILL_USAGE);
  process.exit(0);
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is required for the follow-up date backfill.");
  process.exit(1);
}

// Prisma stores UTC in TIMESTAMP(3) columns without a time zone, but node-postgres
// reads those in the process's local time zone. The backfill selects the column as
// text and reads it as UTC; this per-client parser is a second guard so any
// timestamp without time zone (OID 1114) is read as UTC. Global pg.types are untouched.
const types = {
  getTypeParser: (oid, format) => {
    if (oid === 1114 && (format === undefined || format === "text")) {
      return (value) => new Date(value.replace(" ", "T") + (/(Z|[+-]\d{2}(:?\d{2})?)$/.test(value) ? "" : "Z"));
    }
    return pg.types.getTypeParser(oid, format);
  }
};
const client = new pg.Client({ connectionString, types });
let exitCode = 0;
try {
  await client.connect();
  const report = await backfillApprovalFollowUpDueAt(client, {
    apply: args.apply,
    artistId: args.artistId,
    statuses: args.statuses
  });
  console.log(formatApprovalFollowUpBackfillReport(report));
  if (report.failed.length) exitCode = 1;
} catch (error) {
  // pg error codes only; messages can echo query values.
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
  console.error(`Backfill stopped (database error code ${code}). Nothing further was written.`);
  exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
process.exit(exitCode);
