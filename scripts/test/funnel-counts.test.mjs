import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { URL, fileURLToPath } from "node:url";
import { STATUS_TABLES, STEPS, TOTAL_LABELS, assertCountsOnly, buildSql, connectionEnv, formatRows, runCounts } from "../funnel-counts.mjs";

const URL_UNDER_TEST = "postgresql://counter:s3cret@db.example:6543/storyboard_copy";
const statementFor = (label, also) => buildSql().find((statement) => statement.includes(`'${label}'`) && (!also || statement.includes(also)));

test("the report asks the database for counts and fixed labels only", () => {
  const sql = buildSql().join("\n");
  // Columns that hold a person's or a band's private content.
  const privateColumns = ["email", "name", "title", "subject", "body", "phone", "snippet", "actorLabel", "metadata", "notes", "city", "address", "Minor", "fromEmail", "fromName", "recipientName", "slug"];
  for (const column of privateColumns) {
    assert.equal(new RegExp(`"[^"]*${column}[^"]*"|\\b${column}\\b`, "i").test(sql), false, `SQL must not touch ${column}`);
  }
  assert.equal(buildSql()[0], "SET default_transaction_read_only = on");
  assert.equal(STEPS.length >= 15, true);
});

test("an approval counts as approved only when it was approved", () => {
  const statement = statementFor("approval_approved");
  assert.match(statement, /t\.status IN \('approved', 'executed', 'failed'\)/);
  for (const notApproved of ["pending", "proposed", "rejected", "expired"]) {
    assert.equal(statement.includes(`'${notApproved}'`), false, `${notApproved} is not an approval`);
  }
  // Every status the schema allows is either in the list or deliberately left out.
  const allowed = new Set(["proposed", "pending", "approved", "rejected", "expired", "executed", "failed"]);
  const counted = [...statement.match(/t\.status IN \(([^)]*)\)/)[1].matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
  for (const status of counted) assert.equal(allowed.has(status), true);
});

test("the demo band is left out of every step, band_created included", () => {
  const statement = statementFor("band_created");
  assert.match(statement, /FROM "Artist" t WHERE t\."id" NOT IN \(SELECT DISTINCT "artistId" FROM "AuditEvent" WHERE action = 'demo\.seeded'/);
  const demo = statementFor("demo_bands");
  assert.match(demo, /FROM "Artist" WHERE id IN \(SELECT DISTINCT "artistId" FROM "AuditEvent" WHERE action = 'demo\.seeded'/);
});

test("a hold counts when it was placed, and a show is a gig", () => {
  // Holds come from the activity log, so a hold that was released still counts.
  const hold = statementFor("hold_placed");
  assert.match(hold, /FROM "AuditEvent" e WHERE e\.action IN \('booking\.hold_placed', 'hold_placed'\)/);
  assert.match(hold, /count\(DISTINCT e\."aggregateId"\)/);
  assert.equal(/FROM "BookingOpportunity" t WHERE t\."artistId" NOT IN .*stage = 'hold'/.test(hold), false);
  // The holds still standing today stay visible as the current stage.
  assert.match(statementFor("opportunity_stage"), /GROUP BY t\."stage"/);

  const show = statementFor("show_created");
  assert.match(show, /FROM "BandEvent" t WHERE t\."artistId" NOT IN .* AND t\.type = 'gig'/);
  assert.match(statementFor("show_status"), /FROM "BandEvent" t WHERE t\."artistId" NOT IN .* AND t\.type = 'gig'/);
  const bandRow = statementFor("band", "b.n::text");
  assert.match(bandRow, /FROM "BandEvent" t WHERE t\."artistId" = b\.id AND t\.type = 'gig'/);
});

test("show creators are distinct actors who created a gig in the same non-demo band", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE BandEvent (id TEXT, artistId TEXT, type TEXT);
      CREATE TABLE AuditEvent (artistId TEXT, aggregateType TEXT, aggregateId TEXT, action TEXT, actorOperatorId TEXT);
      INSERT INTO BandEvent VALUES ('1','1','gig'), ('2','1','rehearsal'), ('3','1','meeting'), ('4','2','gig'), ('5','1','gig'),
        ('6','1','gig'), ('7','1','gig');
      INSERT INTO AuditEvent VALUES
        ('1','BandEvent','1','event.created','1'),
        ('1','BandEvent','5','event.created','1'),
        ('1','BandEvent','2','event.created','2'),
        ('1','BandEvent','3','event.created','3'),
        ('2','Artist','2','demo.seeded',NULL),
        ('2','BandEvent','4','event.created','4'),
        ('3','BandEvent','1','event.created','5'),
        ('1','BandEvent','1','event.updated','6'),
        ('1','BandEvent','6','event.created_from_opportunity','7'),
        ('1','BandEvent','7','event.created_from_manager_chat','8');
    `);
    const query = db.prepare(statementFor("show_created"));
    assert.deepEqual(Object.values(query.get()), ["step", "show_created", 1, 4, 3]);
    db.exec("DELETE FROM AuditEvent WHERE actorOperatorId IN ('1','7','8')");
    assert.deepEqual(Object.values(query.get()), ["step", "show_created", 1, 4, 0]);
  } finally {
    db.close();
  }
});

test("a row with anything but a fixed label and whole numbers is refused", () => {
  assert.deepEqual(assertCountsOnly(["step", "pitch_sent", "2", "16", "1"]), ["step", "pitch_sent", "2", "16", "1"]);
  assert.deepEqual(assertCountsOnly(["audit_day", "2026-12-21", "1", "1", "1"]), ["audit_day", "2026-12-21", "1", "1", "1"]);
  assert.deepEqual(assertCountsOnly(["total", "demo_bands", "1", "0", "0"]), ["total", "demo_bands", "1", "0", "0"]);
  assert.deepEqual(assertCountsOnly(["approval_status", "executed", "1", "5", "0"]), ["approval_status", "executed", "1", "5", "0"]);
  assert.deepEqual(assertCountsOnly(["band", "12", "0", "1", "1"]), ["band", "12", "0", "1", "1"]);
  assert.throws(() => assertCountsOnly(["step", "pitch_sent", "Made Up Band", "16", "1"]), /not a whole number/);
  assert.throws(() => assertCountsOnly(["step", "someone@example.com", "1", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["step", "a venue name", "1", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["notes", "pitch_sent", "1", "1", "1"]), /unknown section/);
  assert.throws(() => assertCountsOnly(["step", "pitch_sent", "$1,200", "1", "1"]), /not a whole number/);
});

test("a lowercase word the report does not write is refused", () => {
  // The shape of a real row, with the label swapped for free text that happens to look like a label.
  assert.throws(() => assertCountsOnly(["step", "pitch_sent_twice", "1", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["step", "madeupband", "1", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["total", "everyone", "1", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["approval_status", "ok", "1", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["opportunity_stage", "targeted", "1", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["band", "one", "0", "1", "1"]), /label/);
  assert.throws(() => assertCountsOnly(["audit_day", "2026-12-21t", "1", "1", "1"]), /label/);
  // Every label the SQL can produce is accepted.
  for (const step of STEPS) assert.doesNotThrow(() => assertCountsOnly(["step", step.step, "0", "0", "0"]));
  for (const label of TOTAL_LABELS) assert.doesNotThrow(() => assertCountsOnly(["total", label, "0", "0", "0"]));
  for (const [section, , , , values] of STATUS_TABLES) for (const value of values) assert.doesNotThrow(() => assertCountsOnly([section, value, "0", "0", "0"]));
});

test("the status labels are exactly the values the schema allows", () => {
  const schema = readFileSync(fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)), "utf8");
  const enums = new Map([...schema.matchAll(/^enum (\w+) \{\n([\s\S]*?)^\}/gm)].map(([, name, body]) => [name, body.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("//") && !line.startsWith("@@"))]));
  const sources = {
    approval_status: "ApprovalStatus", campaign_status: "BookingCampaignStatus", delivery_status: "BookingCampaignDeliveryStatus",
    opportunity_stage: "BookingStage", show_status: "BandEventStatus", invoice_status: "InvoiceStatus", social_post_status: "SocialPostStatus"
  };
  for (const [section, , , , values] of STATUS_TABLES) {
    assert.deepEqual([...values].sort(), [...enums.get(sources[section])].sort(), `${section} must match ${sources[section]}`);
  }
});

test("psql is pointed at the database DATABASE_URL names", () => {
  const env = connectionEnv({ DATABASE_URL: URL_UNDER_TEST });
  assert.deepEqual(
    { host: env.PGHOST, port: env.PGPORT, database: env.PGDATABASE, user: env.PGUSER, password: env.PGPASSWORD },
    { host: "db.example", port: "6543", database: "storyboard_copy", user: "counter", password: "s3cret" }
  );
  assert.equal(env.PGOPTIONS, "-c default_transaction_read_only=on");
  assert.equal(connectionEnv({ DATABASE_URL: "postgresql://counter@localhost/storyboard_copy?schema=public&sslmode=require&connection_limit=5" }).PGSSLMODE, "require");

  let seen;
  const rows = runCounts({
    env: { DATABASE_URL: URL_UNDER_TEST, PGHOST: "live.example", PGDATABASE: "storyboard_live", PGUSER: "postgres", PGSERVICE: "production", PATH: "/usr/bin" },
    exec: (command, args, options) => { seen = { command, args, options }; return { status: 0, stdout: "total\toperators\t0\t3\t3\n", stderr: "" }; }
  });
  assert.equal(rows.length, 1);
  assert.equal(seen.command, "psql");
  assert.equal(seen.options.env.PGHOST, "db.example");
  assert.equal(seen.options.env.PGDATABASE, "storyboard_copy");
  assert.equal(seen.options.env.PGUSER, "counter");
  assert.equal(seen.options.env.PGSERVICE, undefined);
  assert.equal(seen.options.env.DATABASE_URL, undefined);
  assert.equal(seen.options.env.PATH, "/usr/bin");
  // The password never reaches the command line.
  assert.equal(seen.args.join(" ").includes("s3cret"), false);
  assert.equal(seen.args.includes("--no-password"), true);
});

test("without DATABASE_URL the report stops instead of using PostgreSQL defaults", () => {
  assert.throws(() => connectionEnv({}), /DATABASE_URL/);
  assert.throws(() => connectionEnv({ PGHOST: "live.example", PGDATABASE: "storyboard_live" }), /DATABASE_URL/);
  assert.throws(() => connectionEnv({ DATABASE_URL: "mysql://counter@db.example/storyboard" }), /DATABASE_URL/);
  assert.throws(() => connectionEnv({ DATABASE_URL: "postgresql://counter@db.example" }), /DATABASE_URL/);
  assert.throws(() => connectionEnv({ DATABASE_URL: "postgresql://counter@db.example/storyboard_copy?host=other" }), /not supported/);
  let ran = false;
  assert.throws(() => runCounts({ env: { PGHOST: "live.example" }, exec: () => { ran = true; return { status: 0, stdout: "", stderr: "" }; } }), /DATABASE_URL/);
  assert.equal(ran, false);
});

test("runCounts checks every line psql returns and prints nothing else", () => {
  const good = ["total\toperators\t0\t3\t3", "step\tpitch_sent\t2\t15\t1", "band\t1\t0\t3\t2\t1\t1\t104"].join("\n") + "\n";
  const rows = runCounts({ env: { DATABASE_URL: URL_UNDER_TEST }, exec: () => ({ status: 0, stdout: good, stderr: "" }) });
  assert.equal(rows.length, 3);
  assert.equal(formatRows(rows).includes("Made Up Band"), false);

  const leaked = good.replace("band\t1\t0", "band\t1\tMade Up Band");
  assert.throws(() => runCounts({ env: { DATABASE_URL: URL_UNDER_TEST }, exec: () => ({ status: 0, stdout: leaked, stderr: "" }) }), /not a whole number/);
  assert.throws(() => runCounts({ env: { DATABASE_URL: URL_UNDER_TEST }, exec: () => ({ status: 1, stdout: "", stderr: "connection refused" }) }), /psql failed/);
});

test("database failures never echo psql diagnostics or URL parameters", () => {
  const sensitive = "synthetic@example.invalid";
  assert.throws(() => runCounts({
    env: { DATABASE_URL: URL_UNDER_TEST },
    exec: () => ({ status: 1, stdout: "", stderr: `ERROR: ${sensitive}\nDETAIL: private text` })
  }), { message: "psql failed" });
  assert.throws(() => connectionEnv({ DATABASE_URL: `${URL_UNDER_TEST}?${sensitive}=1` }), {
    message: "DATABASE_URL parameter is not supported by this report"
  });
});

test("a malformed database name is rejected before Node can echo it in a spawn error", () => {
  const env = { DATABASE_URL: "postgresql://counter@db.example/synthetic%40example.invalid%00" };
  assert.throws(() => connectionEnv(env), { message: "DATABASE_URL must name a database and a user without control characters" });
});
