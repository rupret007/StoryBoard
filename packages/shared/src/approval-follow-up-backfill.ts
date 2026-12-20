import { approvalContentCanonical, approvalEnvelope } from "./approval-envelope";
import { createHash, randomBytes } from "node:crypto";
import {
  APPROVAL_FOLLOW_UP_BACKFILL_ACTION,
  APPROVAL_FOLLOW_UP_BACKFILL_POLICY,
  CAMPAIGN_OUTBOUND_ACTION_TYPES,
  campaignFollowUpRepairNeeded,
  repairCampaignFollowUpDueAt,
  type CampaignFollowUpLookup
} from "./approval-follow-up-due";

/**
 * Backfill missing `campaign.recipients[].followUpDueAt` on campaign pitch
 * approvals that have not run yet. Used by
 * `scripts/backfill-approval-followup-due-at.mjs`; kept here so it is unit tested.
 *
 * Scope: `outbound_email_batch` / `outbound_email_send_batch` approvals that are
 * `proposed`, `pending`, or `approved` with no execution attempt. An approved
 * send-batch pitch reaches that last state when /approve succeeds but /execute
 * refuses the payload before its claim. Executed, failed, rejected and expired
 * approvals, and any approval with an execution attempt, are never touched.
 *
 * Dry-run by default: only SELECTs. `apply` repairs each approval in its own
 * transaction, re-reading it `FOR UPDATE`, and writes one AuditEvent per
 * approval changed. Only missing dates are filled; drafts are never modified.
 * A second run finds nothing to do.
 */

export type BackfillPgClient = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
};

export type ApprovalFollowUpBackfillOptions = {
  apply?: boolean;
  artistId?: string | null;
  /** Defaults to proposed and pending. */
  statuses?: readonly ApprovalFollowUpBackfillStatus[] | null;
  now?: Date;
  /** Id for AuditEvent rows (Prisma's cuid() is client-side). */
  newId?: () => string;
};

export type ApprovalFollowUpBackfillReport = {
  mode: "dry-run" | "apply";
  statuses: ApprovalFollowUpBackfillStatus[];
  /** Band ids of the approvals that would be repaired or were repaired (ids only). */
  artistIds: string[];
  /** Not-yet-executed pitch approvals with a campaign block that were checked. */
  scanned: number;
  /** Approvals missing at least one campaign follow-up date. */
  needingRepair: number;
  /** Dry-run: approval ids that would be repaired. */
  wouldRepair: string[];
  /** Apply: approval ids repaired. */
  repaired: string[];
  /** Recipient dates filled (or that would be filled). */
  recipientsFilled: number;
  /** Approvals whose campaign or recipient could not be found; left unchanged. */
  unresolved: { id: string; problems: string[] }[];
  /** Apply: approvals that changed state or were fixed between scan and lock. */
  skipped: string[];
  /** Apply: approvals whose transaction failed and was rolled back. */
  failed: { id: string; code: string; cause: string }[];
};

export const APPROVAL_FOLLOW_UP_BACKFILL_ACTOR = "backfill-script";

/** Statuses the backfill may touch. approved only ever means approved with no execution attempt. */
export const APPROVAL_FOLLOW_UP_BACKFILL_STATUSES = ["proposed", "pending", "approved"] as const;
export type ApprovalFollowUpBackfillStatus = (typeof APPROVAL_FOLLOW_UP_BACKFILL_STATUSES)[number];
/** Approved-but-never-executed rows are excluded unless --statuses asks for them. */
export const DEFAULT_APPROVAL_FOLLOW_UP_BACKFILL_STATUSES: readonly ApprovalFollowUpBackfillStatus[] = ["proposed", "pending"];

/**
 * Status predicate for the scan and the locked re-read. Only the allowlist is
 * interpolated; anything else is dropped. With nothing valid left, the clause
 * matches no rows.
 */
export function statusFilter(statuses: readonly string[]): string {
  const wanted = new Set(statuses);
  const plain = APPROVAL_FOLLOW_UP_BACKFILL_STATUSES.filter((status) => status !== "approved" && wanted.has(status));
  const parts: string[] = [];
  if (plain.length) parts.push(`"status" IN (${plain.map((status) => "'" + status + "'").join(", ")})`);
  if (wanted.has("approved")) parts.push(`("status" = 'approved' AND "executionAttemptedAt" IS NULL)`);
  if (!parts.length) return "(FALSE)";
  return `(${parts.join(" OR ")})`;
}

function cuidLike(): string {
  return `c${Date.now().toString(36)}${randomBytes(8).toString("hex")}`.slice(0, 25);
}

type CandidateRow = { id: string; artistId: string; actionType: string; status: string; payload: unknown };

function candidate(row: Record<string, unknown>): CandidateRow {
  return {
    id: String(row.id),
    artistId: String(row.artistId),
    actionType: String(row.actionType),
    status: String(row.status),
    payload: typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload
  };
}

const PG_TIMESTAMP_WITHOUT_ZONE =
  /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/**
 * A Postgres timestamp without time zone value as the UTC instant it stores.
 * Prisma writes UTC into TIMESTAMP(3) columns, but node-postgres parses them in
 * the process's local time zone, so on a Central-time host a Date read back is
 * shifted by the offset. The lookup therefore selects the column as text and
 * this reads a zone-less string as UTC. Date objects (already parsed) pass
 * through; null, blank and unreadable values give null.
 */
export function parsePgTimestampUtc(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string") return null;
  const match = PG_TIMESTAMP_WITHOUT_ZONE.exec(value.trim());
  if (!match) return null;
  const [, day, time, zone] = match;
  const suffix = !zone ? "Z" : zone === "Z" ? "Z" : zone.length === 3 ? zone + ":00" : zone;
  const date = new Date(day + "T" + time + suffix);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function campaignLookup(
  client: BackfillPgClient,
  artistId: string,
  campaignId: string,
  recipientIds: string[]
): Promise<CampaignFollowUpLookup | null> {
  const result = await client.query(
    `SELECT c."id" AS "campaignId", c."defaultFollowUpDays", r."id" AS "recipientId",
              to_char(r."followUpDueAt", 'YYYY-MM-DD HH24:MI:SS.MS') AS "followUpDueAt"
       FROM "BookingCampaign" c
       LEFT JOIN "BookingCampaignRecipient" r ON r."campaignId" = c."id" AND r."id" = ANY($3::text[])
      WHERE c."id" = $1 AND c."artistId" = $2`,
    [campaignId, artistId, recipientIds]
  );
  const first = result.rows[0];
  if (!first) return null;
  const recipients = new Map<string, Date | string | null>();
  for (const row of result.rows) {
    if (typeof row.recipientId === "string") {
      recipients.set(row.recipientId, parsePgTimestampUtc(row.followUpDueAt));
    }
  }
  const days = Number(first.defaultFollowUpDays);
  return { campaignId: String(first.campaignId), defaultFollowUpDays: Number.isFinite(days) ? days : null, recipients };
}

async function planRepair(client: BackfillPgClient, row: CandidateRow, now: Date) {
  const needed = campaignFollowUpRepairNeeded(row.payload);
  if (!needed) return null;
  const lookup = needed.campaignId
    ? await campaignLookup(client, row.artistId, needed.campaignId, needed.recipientIds)
    : null;
  return repairCampaignFollowUpDueAt(row.payload, lookup, now);
}

export async function backfillApprovalFollowUpDueAt(
  client: BackfillPgClient,
  options: ApprovalFollowUpBackfillOptions = {}
): Promise<ApprovalFollowUpBackfillReport> {
  const apply = options.apply === true;
  const requested = [...new Set(options.statuses?.length ? options.statuses : DEFAULT_APPROVAL_FOLLOW_UP_BACKFILL_STATUSES)];
  const allowed = new Set<string>(APPROVAL_FOLLOW_UP_BACKFILL_STATUSES);
  const statuses = requested.filter((status): status is ApprovalFollowUpBackfillStatus => allowed.has(status));
  const statusSql = statusFilter(statuses);
  const artistIds = new Set<string>();
  const now = options.now ?? new Date();
  const newId = options.newId ?? cuidLike;
  const report: ApprovalFollowUpBackfillReport = {
    mode: apply ? "apply" : "dry-run",
    statuses,
    artistIds: [],
    scanned: 0,
    needingRepair: 0,
    wouldRepair: [],
    repaired: [],
    recipientsFilled: 0,
    unresolved: [],
    skipped: [],
    failed: []
  };

  const values: unknown[] = [[...CAMPAIGN_OUTBOUND_ACTION_TYPES]];
  if (options.artistId) values.push(options.artistId);
  const scan = await client.query(
    `SELECT "id", "artistId", "actionType", "status", "payload"
       FROM "ApprovalRequest"
      WHERE "actionType" = ANY($1::text[])
        AND ${statusSql}
        AND jsonb_typeof("payload"->'campaign') = 'object'
        ${options.artistId ? `AND "artistId" = $2` : ""}
      ORDER BY "createdAt" ASC, "id" ASC`,
    values
  );

  for (const raw of scan.rows) {
    const row = candidate(raw);
    report.scanned += 1;
    if (!campaignFollowUpRepairNeeded(row.payload)) continue;
    report.needingRepair += 1;

    const preview = await planRepair(client, row, now);
    if (!preview) continue;
    if (preview.problems.length) {
      report.unresolved.push({ id: row.id, problems: preview.problems.map((problem) => problem.code) });
      continue;
    }
    if (!apply) {
      report.wouldRepair.push(row.id);
      artistIds.add(row.artistId);
      report.recipientsFilled += preview.changes.length;
      continue;
    }

    // Re-read under a row lock and re-plan, so a concurrent approve/execute or edit wins.
    await client.query("BEGIN");
    try {
      const locked = await client.query(
        `SELECT "id", "artistId", "actionType", "status", "payload"
           FROM "ApprovalRequest"
          WHERE "id" = $1 AND "actionType" = ANY($2::text[]) AND ${statusSql}
          FOR UPDATE`,
        [row.id, [...CAMPAIGN_OUTBOUND_ACTION_TYPES]]
      );
      const current = locked.rows[0] ? candidate(locked.rows[0]) : null;
      const plan = current ? await planRepair(client, current, now) : null;
      if (!current || !plan || !plan.changes.length) {
        await client.query("ROLLBACK");
        if (plan?.problems.length) {
          report.unresolved.push({ id: row.id, problems: plan.problems.map((problem) => problem.code) });
        } else {
          report.skipped.push(row.id);
        }
        continue;
      }
      const { campaignId } = (plan.payload as { campaign: { campaignId: string } }).campaign;
      await client.query(
        `UPDATE "ApprovalRequest" SET "payload" = $2::jsonb, "revision" = "revision" + 1,
          "contentHash" = $3, "approvedSnapshot" = NULL, "approvedBy" = NULL, "approvedAt" = NULL,
          "status" = 'pending', "executionState" = 'none', "updatedAt" = timezone('UTC', now())
          WHERE "id" = $1 AND ${statusSql}`,
        [current.id, JSON.stringify(plan.payload), createHash("sha256")
          .update(approvalContentCanonical(approvalEnvelope({ ...current, payload: plan.payload }))).digest("hex")]
      );
      await client.query(
        `INSERT INTO "AuditEvent" ("id", "artistId", "severity", "aggregateType", "aggregateId", "action", "actorLabel", "metadata", "createdAt")
         VALUES ($1, $2, 'warning', 'ApprovalRequest', $3, $4, $5, $6::jsonb, timezone('UTC', now()))`,
        [
          newId(),
          current.artistId,
          current.id,
          APPROVAL_FOLLOW_UP_BACKFILL_ACTION,
          APPROVAL_FOLLOW_UP_BACKFILL_ACTOR,
          JSON.stringify({
            policy: APPROVAL_FOLLOW_UP_BACKFILL_POLICY,
            actionType: current.actionType,
            status: current.status,
            campaignId,
            filled: plan.changes.map(({ recipientId, followUpDueAt, source }) => ({ recipientId, followUpDueAt, source }))
          })
        ]
      );
      await client.query("COMMIT");
      report.repaired.push(current.id);
      artistIds.add(current.artistId);
      report.recipientsFilled += plan.changes.length;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      report.failed.push({ id: row.id, ...describeBackfillFailure(error) });
    }
  }
  report.artistIds = [...artistIds].sort();
  return report;
}

const PG_FAILURE_CAUSES: Record<string, string> = {
  "23505": "unique_violation",
  "23503": "foreign_key_violation",
  "23502": "not_null_violation",
  "40001": "serialization_failure",
  "40P01": "deadlock_detected",
  "55P03": "lock_not_available",
  "57014": "statement_timeout",
  "42501": "insufficient_privilege",
  "42P01": "undefined_table",
  "42703": "undefined_column",
  "08000": "connection_error",
  "08003": "connection_error",
  "08006": "connection_error",
  "57P01": "connection_error",
  ECONNREFUSED: "connection_error",
  ECONNRESET: "connection_error",
  ETIMEDOUT: "connection_error"
};

/** A pg error code and a short fixed cause label. Never the raw message, which can echo row values. */
export function describeBackfillFailure(error: unknown): { code: string; cause: string } {
  const raw = error && typeof error === "object" && "code" in error ? (error as { code: unknown }).code : undefined;
  const code = typeof raw === "string" && /^[A-Za-z0-9_]{1,20}$/.test(raw) ? raw : "unknown";
  return { code, cause: PG_FAILURE_CAUSES[code] ?? "unknown" };
}

export const APPROVAL_FOLLOW_UP_BACKFILL_USAGE =
  "Usage: pnpm exec node scripts/backfill-approval-followup-due-at.mjs [--artist-id <id>] [--statuses proposed,pending[,approved]] [--apply]\n" +
  "Dry-run by default: prints counts and approval ids only. --apply writes the repair and requires --artist-id.\n" +
  "Default statuses: proposed,pending. Add approved to include approved pitches that were never executed.";

/** Parse script arguments. Unknown flags are an error so a typo never turns into an unfiltered apply. */
export function parseApprovalFollowUpBackfillArgs(argv: readonly string[]):
  { apply: boolean; artistId: string | null; statuses: ApprovalFollowUpBackfillStatus[]; help: boolean } {
  let apply = false;
  let artistId: string | null = null;
  let statuses: ApprovalFollowUpBackfillStatus[] | null = null;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") apply = false;
    else if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--artist-id" || arg.startsWith("--artist-id=")) {
      const value = arg === "--artist-id" ? argv[++index] : arg.slice("--artist-id=".length);
      if (!value || value.startsWith("--")) throw new Error("--artist-id needs a band id");
      artistId = value;
    } else if (arg === "--statuses" || arg.startsWith("--statuses=")) {
      const value = arg === "--statuses" ? argv[++index] : arg.slice("--statuses=".length);
      if (!value || value.startsWith("--")) throw new Error("--statuses needs a comma-separated list");
      const picked = value.split(",").map((part) => part.trim()).filter(Boolean);
      if (!picked.length) throw new Error("--statuses needs a comma-separated list");
      for (const status of picked) {
        if (!(APPROVAL_FOLLOW_UP_BACKFILL_STATUSES as readonly string[]).includes(status)) {
          throw new Error("--statuses only accepts " + APPROVAL_FOLLOW_UP_BACKFILL_STATUSES.join(", "));
        }
      }
      statuses = [...new Set(picked)] as ApprovalFollowUpBackfillStatus[];
    } else if (arg === "--") continue;
    else throw new Error("Unknown argument: " + arg);
  }
  if (apply && !artistId && !help) throw new Error("--apply requires --artist-id <id> so one band is repaired at a time");
  return { apply, artistId, statuses: statuses ?? [...DEFAULT_APPROVAL_FOLLOW_UP_BACKFILL_STATUSES], help };
}

/** Counts and ids only: no addresses, subjects, bodies or connection details. */
export function formatApprovalFollowUpBackfillReport(report: ApprovalFollowUpBackfillReport): string {
  const lines = [
    `Approval follow-up date backfill (${report.mode})`,
    `Scanned not-yet-executed campaign pitch approvals: ${report.scanned}`,
    `Missing a follow-up date: ${report.needingRepair}`,
    `Statuses checked: ${report.statuses.join(", ")}`
  ];
  if (report.mode === "dry-run") {
    lines.push(`Would repair: ${report.wouldRepair.length} approval(s), ${report.recipientsFilled} recipient date(s)`);
    for (const id of report.wouldRepair) lines.push(`  would repair ${id}`);
    if (report.artistIds.length) lines.push(`Bands involved: ${report.artistIds.join(", ")}`);
  } else {
    lines.push(`Repaired: ${report.repaired.length} approval(s), ${report.recipientsFilled} recipient date(s)`);
    for (const id of report.repaired) lines.push(`  repaired ${id}`);
    if (report.skipped.length) lines.push(`Skipped (changed since scan): ${report.skipped.join(", ")}`);
    if (report.failed.length) {
      lines.push(`Failed and rolled back: ${report.failed.length}`);
      for (const row of report.failed) lines.push(`  ${row.id}: ${row.cause} (code ${row.code})`);
    }
  }
  if (report.unresolved.length) {
    lines.push(`Unresolved (campaign or recipient not found; left unchanged): ${report.unresolved.length}`);
    for (const row of report.unresolved) lines.push(`  ${row.id}: ${row.problems.join(", ")}`);
  }
  if (report.mode === "dry-run") lines.push("Dry run: nothing was written. Re-run with --apply to repair.");
  return lines.join("\n");
}
