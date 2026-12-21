#!/usr/bin/env node
import "dotenv/config";
import pg from "pg";
import { pathToFileURL } from "node:url";
import { artistChecks, indirectArtistChecks, schemaModels } from "./artist-audit-checks.mjs";

const { Client } = pg;

// Every check's SELECT list must stay restricted to this allowlist. These are
// all opaque record identifiers; no secrets, free text, tokens or payloads.
const ALLOWED_COLUMNS = new Set(["recordId", "recordArtistId", "relatedId", "relatedArtistId"]);
const IDENTIFIERS = new Set([
  "id", "artistId", "originId", "connectionId", "managerRecommendationId", "prospectId", "contactId", "opportunityId",
  "followUpTaskId", "approvalId", "recipientId", "eventId", "songId", "setlistId", "bandMemberId", "taskId",
  "decisionId", "memoryFactId", "projectId", "initiativeId", "goalId", "createdByOperatorId", "managerMessageId"
]);
export const SAMPLE_LIMIT = 50;

// Deliberately small SQL grammar. Only bare identifier columns and COALESCE
// over those columns may be projected. Fail closed on any new expression.
export function checkColumns(query) {
  let depth = 0, start, item, end;
  const items = [];
  for (const match of query.matchAll(/"[^"]*"|'(?:''|[^'])*'|\w+|[(),]/g)) {
    const token = match[0].toUpperCase();
    if (token === "(") depth++;
    if (token === ")") depth--;
    if (depth !== 0) continue;
    if (token === "SELECT") {
      if (start !== undefined) throw new Error("Unexpected extra SELECT");
      start = item = match.index + token.length;
    } else if (item !== undefined && (token === "," || token === "FROM")) {
      items.push(query.slice(item, match.index).trim());
      item = match.index + 1;
      if (token === "FROM") {
        end = match.index;
        item = undefined;
      }
    }
  }
  if (!end || depth || /--|\/\*|\$\$/.test(query)) throw new Error("Unsupported audit projection");
  const identifier = /^(?:[a-z]+\d*\.)?"(\w+)"$/;
  const names = items.map((raw, i) => {
    const projection = i ? raw : raw.replace(/^DISTINCT\s+/i, "");
    const match = /^(.+?)\s+AS\s+"(\w+)"$/is.exec(projection);
    if (!match || !ALLOWED_COLUMNS.has(match[2])) throw new Error(`Invalid audit projection: ${raw}`);
    const args = /^COALESCE\((.*)\)$/s.exec(match[1])?.[1].split(",") ?? [match[1]];
    if (!args.every(arg => IDENTIFIERS.has(identifier.exec(arg.trim())?.[1]))) throw new Error(`Invalid identifier projection: ${raw}`);
    return match[2];
  });
  if (new Set(names).size !== names.length) throw new Error("Duplicate diagnostic column");
  return names;
}

/**
 * Pure: builds the full checklist (generated direct, generated indirect, and
 * the hand-written graph/JSON-link checks) from a loaded model map. Exported
 * so tests can exercise it without a database connection.
 */
export function buildChecks(models) {
  const generated = artistChecks(models);
  const indirect = indirectArtistChecks(models);
  return { generated, indirect, checks: [...generated, ...indirect, ...manualChecks] };
}

/**
 * Runs one check with a bounded sample. Returns the true total row count and
 * up to `sampleLimit` sample rows, so a large SaaS database never loads an
 * unbounded result set into memory just to report an integrity issue.
 */
export async function runCheck(client, check, sampleLimit = SAMPLE_LIMIT) {
  // A CTE body cannot contain a bare statement-terminating semicolon.
  const body = check.query.trim().replace(/;\s*$/, "");
  const columns = checkColumns(body);
  const counted = await client.query(`WITH audit_check AS (${body}) SELECT count(*)::int AS total FROM audit_check`);
  const total = counted.rows[0].total;
  if (total === 0) return { total, rows: [] };
  const sampled = await client.query(
    `WITH audit_check AS (${body}) SELECT * FROM audit_check ORDER BY 1 LIMIT $1`,
    [sampleLimit]
  );
  if (sampled.fields.length !== columns.length || sampled.fields.some(({ name }, i) => name !== columns[i]) ||
      sampled.rows.some(row => Object.keys(row).some(key => !ALLOWED_COLUMNS.has(key)))) {
    throw new Error("Unexpected diagnostic result fields");
  }
  return { total, rows: sampled.rows };
}

const manualChecks = [
  {
    relation: "TaskDependency graph cycles",
    query: `
      WITH RECURSIVE walk AS (
        SELECT d."artistId", d."taskId" AS "originId", d."prerequisiteTaskId" AS current,
               ARRAY[d."taskId", d."prerequisiteTaskId"] AS path,
               d."taskId" = d."prerequisiteTaskId" AS cycle
        FROM "TaskDependency" d
        UNION ALL
        SELECT w."artistId", w."originId", d."prerequisiteTaskId",
               w.path || d."prerequisiteTaskId",
               d."prerequisiteTaskId" = ANY(w.path)
        FROM walk w
        INNER JOIN "TaskDependency" d
          ON d."artistId" = w."artistId" AND d."taskId" = w.current
        WHERE NOT w.cycle AND cardinality(w.path) < 100
      )
      SELECT DISTINCT "originId" AS "recordId", "artistId" AS "recordArtistId",
             "originId" AS "relatedId", "artistId" AS "relatedArtistId"
      FROM walk
      WHERE cycle
      ORDER BY "originId";
    `
  },
  {
    relation: "TaskDependency completion and date order",
    query: `
      SELECT d."id" AS "recordId", d."artistId" AS "recordArtistId",
             p."id" AS "relatedId", d."artistId" AS "relatedArtistId"
      FROM "TaskDependency" d
      INNER JOIN "Task" t ON t."id" = d."taskId"
      INNER JOIN "Task" p ON p."id" = d."prerequisiteTaskId"
      WHERE (t."status" = 'done' AND p."status" <> 'done')
         OR (t."dueAt" IS NOT NULL AND p."dueAt" IS NOT NULL AND p."dueAt" > t."dueAt")
      ORDER BY d."id";
    `
  },
  {
    relation: "ApprovalRequest → ManagerRecommendation",
    query: `
      SELECT a."id" AS "recordId", a."artistId" AS "recordArtistId",
             a."managerRecommendationId" AS "relatedId", run."artistId" AS "relatedArtistId"
      FROM "ApprovalRequest" a
      INNER JOIN "ManagerRecommendation" r ON r."id" = a."managerRecommendationId"
      INNER JOIN "ManagerRun" run ON run."id" = r."managerRunId"
      WHERE a."artistId" <> run."artistId"
      ORDER BY a."id";
    `
  },
  {
    relation: "BookingCampaignRecipient → Prospect",
    query: `
      SELECT r."id" AS "recordId", k."artistId" AS "recordArtistId",
             r."prospectId" AS "relatedId", p."artistId" AS "relatedArtistId"
      FROM "BookingCampaignRecipient" r
      INNER JOIN "BookingCampaign" k ON k."id" = r."campaignId"
      INNER JOIN "BookingProspect" p ON p."id" = r."prospectId"
      WHERE k."artistId" <> p."artistId"
      ORDER BY r."id";
    `
  },
  {
    relation: "BookingCampaignRecipient → Contact",
    query: `
      SELECT r."id" AS "recordId", k."artistId" AS "recordArtistId",
             r."contactId" AS "relatedId", c."artistId" AS "relatedArtistId"
      FROM "BookingCampaignRecipient" r
      INNER JOIN "BookingCampaign" k ON k."id" = r."campaignId"
      INNER JOIN "Contact" c ON c."id" = r."contactId"
      WHERE k."artistId" <> c."artistId"
      ORDER BY r."id";
    `
  },
  {
    relation: "BookingCampaignRecipient → BookingOpportunity",
    query: `
      SELECT r."id" AS "recordId", k."artistId" AS "recordArtistId",
             r."opportunityId" AS "relatedId", b."artistId" AS "relatedArtistId"
      FROM "BookingCampaignRecipient" r
      INNER JOIN "BookingCampaign" k ON k."id" = r."campaignId"
      INNER JOIN "BookingOpportunity" b ON b."id" = r."opportunityId"
      WHERE k."artistId" <> b."artistId"
      ORDER BY r."id";
    `
  },
  {
    relation: "BookingCampaignRecipient → FollowUpTask",
    query: `
      SELECT r."id" AS "recordId", k."artistId" AS "recordArtistId",
             r."followUpTaskId" AS "relatedId", t."artistId" AS "relatedArtistId"
      FROM "BookingCampaignRecipient" r
      INNER JOIN "BookingCampaign" k ON k."id" = r."campaignId"
      INNER JOIN "Task" t ON t."id" = r."followUpTaskId"
      WHERE k."artistId" <> t."artistId"
      ORDER BY r."id";
    `
  },
  {
    relation: "BookingCampaignDelivery → ApprovalRequest and Recipient",
    query: `
      SELECT d."id" AS "recordId", d."artistId" AS "recordArtistId",
             d."approvalId" AS "relatedId", a."artistId" AS "relatedArtistId"
      FROM "BookingCampaignDelivery" d
      INNER JOIN "ApprovalRequest" a ON a."id" = d."approvalId"
      INNER JOIN "BookingCampaignRecipient" r ON r."id" = d."recipientId"
      INNER JOIN "BookingCampaign" k ON k."id" = r."campaignId"
      WHERE d."artistId" <> a."artistId" OR d."artistId" <> k."artistId"
      ORDER BY d."id";
    `
  },
  {
    relation: "BookingReply → Recipient, Delivery, and Opportunity",
    query: `
      SELECT x."id" AS "recordId", x."artistId" AS "recordArtistId",
             x."recipientId" AS "relatedId", k."artistId" AS "relatedArtistId"
      FROM "BookingReply" x
      INNER JOIN "BookingCampaignRecipient" r ON r."id" = x."recipientId"
      INNER JOIN "BookingCampaign" k ON k."id" = r."campaignId"
      LEFT JOIN "BookingCampaignDelivery" d ON d."id" = x."deliveryId"
      LEFT JOIN "BookingOpportunity" b ON b."id" = x."opportunityId"
      WHERE x."artistId" <> k."artistId"
         OR (d."id" IS NOT NULL AND x."artistId" <> d."artistId")
         OR (b."id" IS NOT NULL AND x."artistId" <> b."artistId")
      ORDER BY x."id";
    `
  },
  {
    relation: "EventScheduleItem → BandEvent",
    query: `
      SELECT s."id" AS "recordId", e."artistId" AS "recordArtistId",
             s."eventId" AS "relatedId", e."artistId" AS "relatedArtistId"
      FROM "EventScheduleItem" s
      LEFT JOIN "BandEvent" e ON e."id" = s."eventId"
      WHERE e."id" IS NULL
      ORDER BY s."id";
    `
  },
  {
    relation: "SetlistItem → Setlist and Song",
    query: `
      SELECT i."id" AS "recordId", l."artistId" AS "recordArtistId",
             COALESCE(i."songId", i."setlistId") AS "relatedId",
             COALESCE(s."artistId", l."artistId") AS "relatedArtistId"
      FROM "SetlistItem" i
      INNER JOIN "Setlist" l ON l."id" = i."setlistId"
      LEFT JOIN "Song" s ON s."id" = i."songId"
      WHERE i."songId" IS NOT NULL
        AND (s."id" IS NULL OR l."artistId" <> s."artistId")
      ORDER BY i."id";
    `
  },
  {
    relation: "Settlement and MemberSplit → event and member",
    query: `
      SELECT s."id" AS "recordId", s."artistId" AS "recordArtistId",
             COALESCE(s."eventId", m."bandMemberId") AS "relatedId",
             COALESCE(e."artistId", b."artistId") AS "relatedArtistId"
      FROM "Settlement" s
      INNER JOIN "BandEvent" e ON e."id" = s."eventId"
      LEFT JOIN "MemberSplit" m ON m."settlementId" = s."id"
      LEFT JOIN "BandMember" b ON b."id" = m."bandMemberId"
      WHERE s."artistId" <> e."artistId"
         OR (b."id" IS NOT NULL AND s."artistId" <> b."artistId")
      ORDER BY s."id";
    `
  },
  {
    relation: "ManagerRecommendation → task, decision, memory, project, event, initiative, and eval example",
    query: `
      SELECT r."id" AS "recordId", run."artistId" AS "recordArtistId",
             COALESCE(r."taskId", r."decisionId", r."memoryFactId", r."projectId", r."eventId", r."initiativeId", x."id") AS "relatedId",
             COALESCE(t."artistId", d."artistId", f."artistId", p."artistId", e."artistId", i."artistId", x."artistId") AS "relatedArtistId"
      FROM "ManagerRecommendation" r
      INNER JOIN "ManagerRun" run ON run."id" = r."managerRunId"
      LEFT JOIN "Task" t ON t."id" = r."taskId"
      LEFT JOIN "ManagerDecision" d ON d."id" = r."decisionId"
      LEFT JOIN "ManagerMemoryFact" f ON f."id" = r."memoryFactId"
      LEFT JOIN "ArtistProject" p ON p."id" = r."projectId"
      LEFT JOIN "BandEvent" e ON e."id" = r."eventId"
      LEFT JOIN "ManagerInitiative" i ON i."id" = r."initiativeId"
      LEFT JOIN "ManagerEvalExample" x ON x."recommendationId" = r."id"
      WHERE (t."id" IS NOT NULL AND run."artistId" <> t."artistId")
         OR (d."id" IS NOT NULL AND run."artistId" <> d."artistId")
         OR (f."id" IS NOT NULL AND run."artistId" <> f."artistId")
         OR (p."id" IS NOT NULL AND run."artistId" <> p."artistId")
         OR (e."id" IS NOT NULL AND run."artistId" <> e."artistId")
         OR (i."id" IS NOT NULL AND run."artistId" <> i."artistId")
         OR (x."id" IS NOT NULL AND run."artistId" <> x."artistId")
      ORDER BY r."id";
    `
  },
  {
    relation: "Manager goal progress → artist-owned manager records",
    query: `
      SELECT p."id" AS "recordId", p."artistId" AS "recordArtistId",
             p."goalId" AS "relatedId", g."artistId" AS "relatedArtistId"
      FROM "ManagerGoalProgressEvent" p
      INNER JOIN "ManagerGoal" g ON g."id" = p."goalId"
      WHERE p."artistId" <> g."artistId"
    `
  },
  {
    relation: "Manager evaluation run → artist membership",
    query: `
      SELECT e."id" AS "recordId", e."artistId" AS "recordArtistId",
             e."createdByOperatorId" AS "relatedId", m."artistId" AS "relatedArtistId"
      FROM "ManagerEvaluationRun" e
      LEFT JOIN "ArtistMembership" m
        ON m."operatorId" = e."createdByOperatorId" AND m."artistId" = e."artistId"
      WHERE e."createdByOperatorId" IS NOT NULL AND m."id" IS NULL
      ORDER BY "recordId";
    `
  },
  {
    relation: "Manager response feedback → conversation and run",
    query: `
      SELECT f."id" AS "recordId", f."artistId" AS "recordArtistId",
             f."managerMessageId" AS "relatedId",
             COALESCE(c."artistId", r."artistId") AS "relatedArtistId"
      FROM "ManagerMessageFeedback" f
      INNER JOIN "ManagerMessage" m ON m."id" = f."managerMessageId"
      INNER JOIN "ManagerConversation" c ON c."id" = m."conversationId"
      LEFT JOIN "ManagerRun" r ON r."id" = m."managerRunId"
      WHERE f."artistId" <> c."artistId"
         OR (r."id" IS NOT NULL AND f."artistId" <> r."artistId")
      ORDER BY f."id";
    `
  },
  {
    relation: "Manager response eval → conversation, run, and reviewers",
    query: `
      SELECT x."id" AS "recordId", x."artistId" AS "recordArtistId",
             x."managerMessageId" AS "relatedId",
             COALESCE(c."artistId", r."artistId") AS "relatedArtistId"
      FROM "ManagerResponseEvalExample" x
      INNER JOIN "ManagerMessage" m ON m."id" = x."managerMessageId"
      INNER JOIN "ManagerConversation" c ON c."id" = m."conversationId"
      LEFT JOIN "ManagerRun" r ON r."id" = m."managerRunId"
      LEFT JOIN "ArtistMembership" p
        ON p."operatorId" = x."promotedByOperatorId" AND p."artistId" = x."artistId"
      LEFT JOIN "ArtistMembership" v
        ON v."operatorId" = x."resolvedByOperatorId" AND v."artistId" = x."artistId"
      WHERE x."artistId" <> c."artistId"
         OR (r."id" IS NOT NULL AND x."artistId" <> r."artistId")
         OR (x."promotedByOperatorId" IS NOT NULL AND p."id" IS NULL)
         OR (x."resolvedByOperatorId" IS NOT NULL AND v."id" IS NULL)
      ORDER BY x."id";
    `
  },
  {
    relation: "Manager brief notification → run and active team recipient",
    query: `
      SELECT n."id" AS "recordId", n."artistId" AS "recordArtistId",
             r."id" AS "relatedId",
             COALESCE(r."artistId", m."artistId") AS "relatedArtistId"
      FROM "WorkflowNotification" n
      LEFT JOIN "ManagerRun" r ON r."id" = n."metadata"->>'managerRunId'
      LEFT JOIN "ArtistMembership" m
        ON m."operatorId" = n."recipientOperatorId" AND m."artistId" = n."artistId"
      WHERE n."kind" = 'manager_brief_ready'
        AND (r."id" IS NULL
          OR n."artistId" <> r."artistId"
          OR m."id" IS NULL
          OR m."role" = 'viewer')
      ORDER BY n."id";
    `
  },
];

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL is required for the relationship audit.");
    process.exitCode = 1;
    return;
  }

  const models = schemaModels();
  const { generated, indirect, checks } = buildChecks(models);
  for (const check of checks) checkColumns(check.query);
  const scopedCount = Object.values(models).filter((model) => model.fields.some((field) => field.name === "artistId")).length;
  console.log(
    `Checking ${scopedCount} models with artistId, ${generated.length - scopedCount} direct band relationships, ` +
    `and ${indirect.length} indirect ownership relationships`
  );

  const client = new Client({ connectionString });
  let issueCount = 0;

  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    for (const check of checks) {
      const { total, rows } = await runCheck(client, check);
      if (total === 0) {
        console.log(`${check.relation}: no integrity issues`);
        continue;
      }
      issueCount += total;
      const shown = rows.length < total ? ` (showing first ${rows.length})` : "";
      console.error(`${check.relation}: ${total} integrity issue(s)${shown}`);
      console.table(rows);
    }
  } finally {
    await client.end().catch(() => undefined);
  }

  console.log(`Relationship audit: ${issueCount} mismatched rows across ${checks.length} checks`);
  if (issueCount > 0) {
    console.error(
      "No data was changed. Resolve these records deliberately before release."
    );
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
