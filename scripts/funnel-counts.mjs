#!/usr/bin/env node
/**
 * Counts only: how far the bands in a database got, step by step.
 *
 * Every number is a COUNT. The script never selects a name, email, title,
 * note, amount or any other free-text column, and it refuses to print a row
 * that is not made of fixed labels and whole numbers. It runs read-only.
 *
 * Usage (connection comes from DATABASE_URL or the usual PG* variables):
 *   DATABASE_URL=postgresql://... node scripts/funnel-counts.mjs
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * One row of the funnel. `table` is counted per band (distinct artistId) and
 * in rows; `actions` are the activity-log actions that show a person doing it.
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
  { step: "approval_approved", table: "ApprovalRequest", where: "status <> 'pending'", actions: ["approval.approved"] },
  { step: "pitch_sent", table: "BookingCampaignDelivery", where: "\"sentAt\" IS NOT NULL", actions: ["outreach.sent", "booking_campaign.sent"] },
  { step: "reply_received", table: "BookingReply", actions: ["outreach.reply_received", "booking_reply.logged"] },
  { step: "opportunity_created", table: "BookingOpportunity", actions: ["booking.created"] },
  { step: "hold_placed", table: "BookingOpportunity", where: "stage = 'hold'", actions: ["booking.hold_placed"] },
  { step: "show_created", table: "BandEvent", actions: ["event.created"] },
  { step: "invoice_created", table: "Invoice", actions: [] },
  { step: "settlement_created", table: "Settlement", actions: [] },
  { step: "social_post_created", table: "SocialPost", actions: [] },
  { step: "manager_chat_started", table: "ManagerConversation", actions: ["manager.chat_completed"] }
];

const STATUS_TABLES = [
  ["approval_status", "ApprovalRequest", "status"],
  ["campaign_status", "BookingCampaign", "status"],
  ["delivery_status", "BookingCampaignDelivery", "status"],
  ["opportunity_stage", "BookingOpportunity", "stage"],
  ["show_status", "BandEvent", "status"],
  ["invoice_status", "Invoice", "status"],
  ["social_post_status", "SocialPost", "status"]
];

const DEMO = `(SELECT DISTINCT "artistId" FROM "AuditEvent" WHERE action = 'demo.seeded' AND "artistId" IS NOT NULL)`;
const NOT_DEMO = `"artistId" NOT IN ${DEMO}`;

function stepCount({ step, table, column = "artistId", where, actions = [] }) {
  const actors = actions.length
    ? `(SELECT count(DISTINCT e."actorOperatorId") FROM "AuditEvent" e WHERE e.action IN (${actions.map((a) => `'${a}'`).join(", ")}) AND e."actorOperatorId" IS NOT NULL AND e.${NOT_DEMO})`
    : "0";
  const outer = table === "Artist" ? "" : ` WHERE t.${NOT_DEMO}`;
  return `SELECT 'step', '${step}', count(DISTINCT t."${column}"), count(*), ${actors} FROM "${table}" t${outer}${where ? (outer ? " AND" : " WHERE") + ` t.${where}` : ""}`;
}

/** The whole report as one read-only statement. Only COUNT() and fixed labels are selected. */
export function buildSql() {
  const parts = [];
  parts.push(`SELECT 'total', 'operators', 0, count(*), count(*) FROM "Operator"`);
  parts.push(`SELECT 'total', 'bands', count(*), 0, 0 FROM "Artist"`);
  parts.push(`SELECT 'total', 'demo_bands', count(*), 0, 0 FROM "Artist" WHERE id IN ${DEMO}`);
  parts.push(`SELECT 'total', 'bands_with_no_member', count(*), 0, 0 FROM "Artist" a WHERE NOT EXISTS (SELECT 1 FROM "ArtistMembership" m WHERE m."artistId" = a.id)`);
  parts.push(`SELECT 'total', 'memberships', count(DISTINCT "artistId"), count(*), count(DISTINCT "operatorId") FROM "ArtistMembership"`);
  parts.push(`SELECT 'total', 'audit_events', count(DISTINCT "artistId"), count(*), count(DISTINCT "actorOperatorId") FROM "AuditEvent"`);
  for (const step of STEPS) parts.push(stepCount(step));
  for (const [label, table, column] of STATUS_TABLES) {
    parts.push(`SELECT '${label}', t."${column}"::text, count(DISTINCT t."artistId"), count(*), 0 FROM "${table}" t WHERE t.${NOT_DEMO} GROUP BY t."${column}"`);
  }
  const bandSteps = STEPS.map((s) => `(SELECT count(*) FROM "${s.table}" t WHERE t."${s.column ?? "artistId"}" = b.id${s.where ? ` AND t.${s.where}` : ""})`).join(", ");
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
const LABEL = /^(?:[a-z0-9_]+|\d{4}-\d{2}-\d{2}|\d+)$/;

/**
 * A row may hold only a fixed section word, a fixed label and whole numbers.
 * Anything else (a name, an email, free text) throws instead of printing.
 */
export function assertCountsOnly(cells) {
  if (!Array.isArray(cells) || cells.length < 3) throw new Error("counts row is too short");
  if (!SECTIONS.has(cells[0])) throw new Error(`unknown section "${cells[0]}"`);
  if (!LABEL.test(cells[1])) throw new Error("label is not a fixed word or a date");
  for (const cell of cells.slice(2)) {
    if (!/^\d+$/.test(cell)) throw new Error("a cell is not a whole number");
  }
  return cells;
}

/** Runs psql with the given runner and returns checked rows. */
export function runCounts({ exec = spawnSync } = {}) {
  const args = ["-X", "-q", "-At", "-F", "\t", "-v", "ON_ERROR_STOP=1"];
  for (const statement of buildSql()) args.push("-c", statement);
  const result = exec("psql", args, {
    encoding: "utf8",
    env: { ...process.env, PGOPTIONS: "-c default_transaction_read_only=on" }
  });
  if (result.status !== 0) throw new Error(`psql failed: ${(result.stderr || "").trim().split("\n")[0]}`);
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
