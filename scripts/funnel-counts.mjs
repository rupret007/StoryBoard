#!/usr/bin/env node
/**
 * Counts only: how far the bands in a database got, step by step.
 *
 * Every number is a COUNT. The script never selects a name, email, title,
 * note, amount or any other free-text column, and it refuses to print a row
 * that is not made of fixed labels and whole numbers. It runs read-only.
 *
 * Usage (the connection comes from DATABASE_URL and nothing else):
 *   DATABASE_URL=postgresql://... node scripts/funnel-counts.mjs
 *
 * There is no fallback to the PostgreSQL defaults (PGHOST, PGDATABASE, the
 * current user). Without DATABASE_URL the script stops, so the documented
 * command can never count a different database than the one it names.
 */
import { spawnSync } from "node:child_process";
import console from "node:console";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";

/**
 * One row of the funnel. `table` is counted per band (distinct artistId) and
 * in rows; `actions` are the activity-log actions that show a person doing it.
 * `audit` marks a step that happened in the past: its bands and rows come from
 * the activity log, because the table only shows the present state.
 */
export const STEPS = [
  { step: "band_created", table: "Artist", column: "id", actions: ["artist.created_onboarding"] },
  { step: "band_has_owner", table: "ArtistMembership", where: "role = 'owner'", actions: [] },
  { step: "booking_profile_saved", table: "ArtistBookingProfile", actions: ["booking_profile.saved"] },
  { step: "contact_added", table: "Contact", actions: ["contact.created"] },
  { step: "venue_added", table: "Venue", actions: ["venue.created"] },
  { step: "song_added", table: "Song", actions: ["song.created"] },
  { step: "setlist_created", table: "Setlist", actions: ["setlist.created"] },
  { step: "market_sprint_created", table: "BookingMarketSprint", actions: ["booking_market_sprint.created"] },
  { step: "prospect_added", table: "BookingProspect", actions: ["booking_prospect.created"] },
  { step: "campaign_drafted", table: "BookingCampaign", actions: ["booking_campaign.created"] },
  { step: "approval_requested", table: "ApprovalRequest", actions: ["approval.created"] },
  // approved, then executed or failed. rejected, expired and proposed are not approvals.
  { step: "approval_approved", table: "ApprovalRequest", where: "status IN ('approved', 'executed', 'failed')", actions: ["approval.approved"] },
  { step: "pitch_sent", table: "BookingCampaignDelivery", where: "\"sentAt\" IS NOT NULL", actions: ["outreach.sent", "booking_campaign.sent"] },
  { step: "reply_received", table: "BookingReply", actions: ["outreach.reply_received", "booking_reply.logged"] },
  { step: "opportunity_created", table: "BookingOpportunity", actions: ["booking.created"] },
  // A hold that was placed and later released is still a hold that was placed.
  // Bands and rows are the bookings that ever reached a hold; the ones still
  // held today are the `hold` row of opportunity_stage.
  { step: "hold_placed", audit: ["booking.hold_placed", "hold_placed"], actions: ["booking.hold_placed", "hold_placed"] },
  // A show is a gig. Rehearsals, studio days, meetings and the rest are calendar events, not shows.
  {
    step: "show_created", table: "BandEvent", where: "type = 'gig'",
    actions: ["event.created", "event.created_from_opportunity", "event.created_from_manager_chat"],
    actorJoin: `JOIN "BandEvent" g ON e."aggregateType" = 'BandEvent' AND g.id = e."aggregateId" AND g."artistId" = e."artistId" AND g.type = 'gig'`
  },
  { step: "invoice_created", table: "Invoice", actions: [] },
  { step: "settlement_created", table: "Settlement", actions: [] },
  { step: "social_post_created", table: "SocialPost", actions: [] },
  { step: "manager_chat_started", table: "ManagerConversation", actions: ["manager.chat_completed"] }
];

/** Section, table, column and the values that column may hold. Kept in step with prisma/schema.prisma. */
export const STATUS_TABLES = [
  ["approval_status", "ApprovalRequest", "status", "", ["proposed", "pending", "approved", "rejected", "expired", "executed", "failed"]],
  ["campaign_status", "BookingCampaign", "status", "", ["draft", "active", "closed"]],
  ["delivery_status", "BookingCampaignDelivery", "status", "", ["pending", "drafted", "sending", "sent", "failed", "unknown"]],
  ["opportunity_stage", "BookingOpportunity", "stage", "", ["target", "outreach", "conversation", "nurture", "offer", "hold", "confirmed", "closed"]],
  ["show_status", "BandEvent", "status", "type = 'gig'", ["draft", "hold", "confirmed", "completed", "cancelled"]],
  ["invoice_status", "Invoice", "status", "", ["draft", "issued", "partially_paid", "paid", "overdue", "voided"]],
  ["social_post_status", "SocialPost", "status", "", ["draft", "pending_approval", "approved", "posting", "posted", "partial", "failed", "cancelled", "simulated", "draft_only", "private_upload", "processing", "unknown", "scheduled_in_metricool"]]
];

export const TOTAL_LABELS = ["operators", "bands", "demo_bands", "bands_with_no_member", "memberships", "audit_events"];

const DEMO = `(SELECT DISTINCT "artistId" FROM "AuditEvent" WHERE action = 'demo.seeded' AND "artistId" IS NOT NULL)`;
const NOT_DEMO = `"artistId" NOT IN ${DEMO}`;

const quoted = (values) => values.map((value) => `'${value}'`).join(", ");

function actorsCount(actions, actorJoin = "") {
  return actions.length
    ? `(SELECT count(DISTINCT e."actorOperatorId") FROM "AuditEvent" e ${actorJoin} WHERE e.action IN (${quoted(actions)}) AND e."actorOperatorId" IS NOT NULL AND e.${NOT_DEMO})`
    : "0";
}

function stepCount({ step, table, column = "artistId", where, audit, actions = [], actorJoin }) {
  if (audit) {
    return `SELECT 'step', '${step}', count(DISTINCT e."artistId"), count(DISTINCT e."aggregateId"), ${actorsCount(actions)} FROM "AuditEvent" e WHERE e.action IN (${quoted(audit)}) AND e."artistId" IS NOT NULL AND e.${NOT_DEMO}`;
  }
  // The demo band is left out of every step, band_created included.
  const outer = ` WHERE t."${column}" NOT IN ${DEMO}`;
  return `SELECT 'step', '${step}', count(DISTINCT t."${column}"), count(*), ${actorsCount(actions, actorJoin)} FROM "${table}" t${outer}${where ? ` AND t.${where}` : ""}`;
}

/** The same step for one band, as a count for the per-band row. */
function bandStepCount({ table, column = "artistId", where, audit }) {
  if (audit) return `(SELECT count(DISTINCT e."aggregateId") FROM "AuditEvent" e WHERE e."artistId" = b.id AND e.action IN (${quoted(audit)}))`;
  return `(SELECT count(*) FROM "${table}" t WHERE t."${column}" = b.id${where ? ` AND t.${where}` : ""})`;
}

/** The whole report as read-only statements. Only COUNT() and fixed labels are selected. */
export function buildSql() {
  const parts = [];
  parts.push(`SELECT 'total', 'operators', 0, count(*), count(*) FROM "Operator"`);
  parts.push(`SELECT 'total', 'bands', count(*), 0, 0 FROM "Artist"`);
  parts.push(`SELECT 'total', 'demo_bands', count(*), 0, 0 FROM "Artist" WHERE id IN ${DEMO}`);
  parts.push(`SELECT 'total', 'bands_with_no_member', count(*), 0, 0 FROM "Artist" a WHERE NOT EXISTS (SELECT 1 FROM "ArtistMembership" m WHERE m."artistId" = a.id)`);
  parts.push(`SELECT 'total', 'memberships', count(DISTINCT "artistId"), count(*), count(DISTINCT "operatorId") FROM "ArtistMembership"`);
  parts.push(`SELECT 'total', 'audit_events', count(DISTINCT "artistId"), count(*), count(DISTINCT "actorOperatorId") FROM "AuditEvent"`);
  for (const step of STEPS) parts.push(stepCount(step));
  for (const [label, table, column, where] of STATUS_TABLES) {
    parts.push(`SELECT '${label}', t."${column}"::text, count(DISTINCT t."artistId"), count(*), 0 FROM "${table}" t WHERE t.${NOT_DEMO}${where ? ` AND t.${where}` : ""} GROUP BY t."${column}"`);
  }
  const bandSteps = STEPS.map((s) => bandStepCount(s)).join(", ");
  parts.push(
    `SELECT 'band', b.n::text, (b.demo)::int, (SELECT count(*) FROM "ArtistMembership" m WHERE m."artistId" = b.id), (SELECT count(*) FROM "ArtistMembership" m WHERE m."artistId" = b.id AND m.role = 'owner'), ${bandSteps}, (SELECT count(*) FROM "AuditEvent" e WHERE e."artistId" = b.id)
     FROM (SELECT a.id, row_number() OVER (ORDER BY a."createdAt", a.id) AS n, (a.id IN ${DEMO}) AS demo FROM "Artist" a) b`
  );
  parts.push(
    `SELECT 'person', p.n::text, 0, (SELECT count(*) FROM "ArtistMembership" m WHERE m."operatorId" = p.id), (SELECT count(*) FROM "AuditEvent" e WHERE e."actorOperatorId" = p.id), (SELECT count(DISTINCT date_trunc('day', e."createdAt")) FROM "AuditEvent" e WHERE e."actorOperatorId" = p.id)
     FROM (SELECT o.id, row_number() OVER (ORDER BY o."createdAt", o.id) AS n FROM "Operator" o) p`
  );
  parts.push(`SELECT 'audit_day', to_char(e."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD'), count(DISTINCT e."artistId"), count(*), count(DISTINCT e."actorOperatorId") FROM "AuditEvent" e GROUP BY 2`);
  // One statement per section: the band and person rows have different widths.
  return ["SET default_transaction_read_only = on", ...parts.map((part) => `SELECT * FROM (${part}) x`)];
}

const SECTIONS = new Set(["total", "step", ...STATUS_TABLES.map(([label]) => label), "band", "person", "audit_day"]);
const STEP_LABELS = new Set(STEPS.map((s) => s.step));
const STATUS_LABELS = new Map(STATUS_TABLES.map(([label, , , , values]) => [label, new Set(values)]));
const TOTAL = new Set(TOTAL_LABELS);
const ORDINAL = /^\d+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A row may hold only a fixed section word, a label this report itself writes
 * and whole numbers. Anything else (a name, an email, free text, or a word the
 * report does not know) throws instead of printing.
 */
export function assertCountsOnly(cells) {
  if (!Array.isArray(cells) || cells.length < 3) throw new Error("counts row is too short");
  const [section, label] = cells;
  if (!SECTIONS.has(section)) throw new Error("unknown section");
  const known =
    section === "band" || section === "person" ? ORDINAL.test(label)
    : section === "audit_day" ? DAY.test(label)
    : section === "step" ? STEP_LABELS.has(label)
    : section === "total" ? TOTAL.has(label)
    : STATUS_LABELS.get(section).has(label);
  if (!known) throw new Error("label is not one this report writes");
  for (const cell of cells.slice(2)) {
    if (!/^\d+$/.test(cell)) throw new Error("a cell is not a whole number");
  }
  return cells;
}

const LIBPQ_PARAMETERS = {
  sslmode: "PGSSLMODE", sslrootcert: "PGSSLROOTCERT", sslcert: "PGSSLCERT", sslkey: "PGSSLKEY", sslcrl: "PGSSLCRL",
  sslcrlfile: "PGSSLCRLFILE", connect_timeout: "PGCONNECT_TIMEOUT", application_name: "PGAPPNAME",
  channel_binding: "PGCHANNELBINDING", target_session_attrs: "PGTARGETSESSIONATTRS"
};
// Prisma's own pool settings; they say nothing about which database is reached.
const PRISMA_ONLY_PARAMETERS = new Set(["connection_limit", "pool_timeout", "pgbouncer", "socket_timeout", "sslaccept"]);

/**
 * The environment psql is given: the database DATABASE_URL names, and no
 * ambient PG* setting that could point somewhere else. Credentials travel in
 * the environment, never in the command line.
 */
export function connectionEnv(env = process.env) {
  let url;
  try { url = new URL(env.DATABASE_URL ?? ""); } catch { throw new Error("DATABASE_URL must hold a PostgreSQL URL, for example postgresql://user@host:5432/database"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.hash) throw new Error("DATABASE_URL must name a PostgreSQL host and database");
  let database, user, password;
  try {
    database = decodeURIComponent(url.pathname.slice(1));
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch { throw new Error("DATABASE_URL contains invalid URL encoding"); }
  if (!database || !user || /[\r\n\0]/.test(database + user + password)) throw new Error("DATABASE_URL must name a database and a user without control characters");
  const pgEnv = {
    PGHOST: url.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: url.port || "5432",
    PGDATABASE: database,
    PGUSER: user,
    PGCONNECT_TIMEOUT: "10",
    PGOPTIONS: "-c default_transaction_read_only=on"
  };
  if (password) pgEnv.PGPASSWORD = password;
  for (const [key, value] of url.searchParams) {
    if (PRISMA_ONLY_PARAMETERS.has(key)) continue;
    if (key === "schema" && value === "public") continue;
    if (!Object.hasOwn(LIBPQ_PARAMETERS, key) || /[\r\n\0]/.test(value)) throw new Error("DATABASE_URL parameter is not supported by this report");
    pgEnv[LIBPQ_PARAMETERS[key]] = value;
  }
  return pgEnv;
}

/** Runs psql against the database DATABASE_URL names and returns checked rows. */
export function runCounts({ exec = spawnSync, env = process.env } = {}) {
  const childEnv = { ...env };
  for (const key of Object.keys(childEnv)) if (key.startsWith("PG") || key === "DATABASE_URL") delete childEnv[key];
  Object.assign(childEnv, connectionEnv(env));
  const args = ["-X", "-q", "-At", "-F", "\t", "-v", "ON_ERROR_STOP=1", "--no-password"];
  for (const statement of buildSql()) args.push("-c", statement);
  const result = exec("psql", args, { encoding: "utf8", env: childEnv });
  if (result.status !== 0) throw new Error("psql failed");
  return (result.stdout || "")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => assertCountsOnly(line.split("\t")));
}

export function formatRows(rows) {
  const bandHeader = ["band", "n", "demo", "members", "owners", ...STEPS.map((s) => s.step), "audit_events"];
  const personHeader = ["person", "n", "demo", "memberships", "audit_events", "active_days"];
  const ordered = [...rows].sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : 0));
  return ordered.map((cells) => `${cells.join("\t")}${cells[0] === "band" && cells[1] === "1" ? `\n# ${bandHeader.join("\t")}` : ""}${cells[0] === "person" && cells[1] === "1" ? `\n# ${personHeader.join("\t")}` : ""}`).join("\n");
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const rows = runCounts();
  console.log("# section\tlabel\tbands\trows\tpeople");
  console.log(formatRows(rows));
}
