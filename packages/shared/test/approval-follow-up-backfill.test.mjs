import test from "node:test";
import assert from "node:assert/strict";
import {
  APPROVAL_FOLLOW_UP_BACKFILL_ACTOR,
  backfillApprovalFollowUpDueAt,
  formatApprovalFollowUpBackfillReport,
  parseApprovalFollowUpBackfillArgs,
  parsePgTimestampUtc,
  describeBackfillFailure,
  statusFilter
} from "../dist/approval-follow-up-backfill.js";

test("script arguments: dry-run by default, --apply and --artist-id opt in, typos fail closed", () => {
  assert.deepEqual(parseApprovalFollowUpBackfillArgs([]), { apply: false, artistId: null, statuses: ["proposed", "pending"], help: false });
  assert.deepEqual(parseApprovalFollowUpBackfillArgs(["--", "--apply", "--artist-id", "band-a"]), { apply: true, artistId: "band-a", statuses: ["proposed", "pending"], help: false });
  assert.deepEqual(parseApprovalFollowUpBackfillArgs(["--artist-id=band-b"]), { apply: false, artistId: "band-b", statuses: ["proposed", "pending"], help: false });
  assert.deepEqual(parseApprovalFollowUpBackfillArgs(["--statuses", "approved,pending"]).statuses, ["approved", "pending"]);
  assert.deepEqual(parseApprovalFollowUpBackfillArgs(["--statuses=approved"]).statuses, ["approved"]);
  assert.throws(() => parseApprovalFollowUpBackfillArgs(["--statuses", "executed"]), /only accepts/);
  assert.throws(() => parseApprovalFollowUpBackfillArgs(["--statuses"]), /comma-separated/);
  assert.throws(() => parseApprovalFollowUpBackfillArgs(["--apply"]), /requires --artist-id/);
  assert.throws(() => parseApprovalFollowUpBackfillArgs(["--apply", "--statuses", "approved"]), /requires --artist-id/);
  assert.equal(parseApprovalFollowUpBackfillArgs(["--help"]).help, true);
  assert.throws(() => parseApprovalFollowUpBackfillArgs(["--aply"]), /Unknown argument/);
  assert.throws(() => parseApprovalFollowUpBackfillArgs(["--artist-id"]), /needs a band id/);
  assert.throws(() => parseApprovalFollowUpBackfillArgs(["--artist-id", "--apply"]), /needs a band id/);
});
import { outboundEmailBatchPayloadSchema } from "../dist/index.js";

const now = new Date("2026-12-14T15:00:00.000Z");
const message = (to) => ({ to, subject: "Private subject", body: "Private body" });
const pitch = (campaignId, recipients) => ({
  drafts: recipients.map((_, index) => ({ message: message(`booker${index}@example.test`) })),
  campaign: { campaignId, deliveryMode: "send_on_execution", recipients }
});

function seed() {
  let order = 0;
  const approval = (id, patch) => ({
    id, artistId: "band-a", actionType: "outbound_email_send_batch", status: "pending", executionAttemptedAt: null, createdAt: order++, ...patch
  });
  return {
    approvals: [
      approval("pending-missing", { payload: pitch("campaign-1", [{ recipientId: "r1" }]) }),
      approval("proposed-missing", { status: "proposed", actionType: "outbound_email_batch", payload: pitch("campaign-2", [{ recipientId: "r2" }]) }),
      approval("approved-unclaimed", { status: "approved", payload: pitch("campaign-3", [{ recipientId: "r3" }]) }),
      approval("approved-claimed", { status: "approved", executionAttemptedAt: new Date(), payload: pitch("campaign-1", [{ recipientId: "r1" }]) }),
      approval("executed", { status: "executed", payload: pitch("campaign-1", [{ recipientId: "r1" }]) }),
      approval("rejected", { status: "rejected", payload: pitch("campaign-1", [{ recipientId: "r1" }]) }),
      approval("failed", { status: "failed", payload: pitch("campaign-1", [{ recipientId: "r1" }]) }),
      approval("expired", { status: "expired", payload: pitch("campaign-1", [{ recipientId: "r1" }]) }),
      approval("valid", { payload: pitch("campaign-1", [{ recipientId: "r1", followUpDueAt: "2026-12-20T00:00:00.000Z" }]) }),
      approval("follow-up", { payload: { drafts: [{ message: message("booker@example.test") }], followUp: { campaignId: "campaign-1", step: 1, deliveryMode: "send_on_execution", recipients: [{ recipientId: "r1" }] } } }),
      approval("other-type", { actionType: "booking_agent_reply_review", payload: pitch("campaign-1", [{ recipientId: "r1" }]) }),
      approval("unresolved", { payload: pitch("campaign-other-band", [{ recipientId: "r9" }]) }),
      approval("band-b-missing", { artistId: "band-b", payload: pitch("campaign-b", [{ recipientId: "rb" }]) })
    ],
    campaigns: [
      { id: "campaign-1", artistId: "band-a", defaultFollowUpDays: 7 },
      { id: "campaign-2", artistId: "band-a", defaultFollowUpDays: 3 },
      { id: "campaign-3", artistId: "band-a", defaultFollowUpDays: 7 },
      { id: "campaign-other-band", artistId: "band-b", defaultFollowUpDays: 7 },
      { id: "campaign-b", artistId: "band-b", defaultFollowUpDays: 7 }
    ],
    recipients: [
      { id: "r1", campaignId: "campaign-1", followUpDueAt: null },
      { id: "r2", campaignId: "campaign-2", followUpDueAt: null },
      { id: "r3", campaignId: "campaign-3", followUpDueAt: new Date("2026-12-19T17:00:00.000Z") },
      { id: "r9", campaignId: "campaign-other-band", followUpDueAt: null },
      { id: "rb", campaignId: "campaign-b", followUpDueAt: null }
    ],
    audits: []
  };
}

/** A tiny in-memory stand-in for pg that understands only the backfill's queries. */
function fakeClient(db, { failInsert = false } = {}) {
  const log = [];
  let snapshot = null;
  const notYetExecuted = (row, sql = "") => {
    const wantsApproved = !sql || sql.includes("'approved'");
    const wanted = ["proposed", "pending", "approved"].filter((status) => !sql || sql.includes("'" + status + "'"));
    if (row.status === "approved") return wantsApproved && row.executionAttemptedAt === null;
    return wanted.includes(row.status);
  };
  const project = (row) => structuredClone({ id: row.id, artistId: row.artistId, actionType: row.actionType, status: row.status, payload: row.payload });
  return {
    log,
    async query(text, values = []) {
      const sql = text.replace(/\s+/g, " ").trim();
      log.push(sql);
      if (sql === "BEGIN") { snapshot = structuredClone({ approvals: db.approvals, audits: db.audits }); return { rows: [] }; }
      if (sql === "COMMIT") { snapshot = null; return { rows: [] }; }
      if (sql === "ROLLBACK") { Object.assign(db, snapshot); snapshot = null; return { rows: [] }; }
      if (sql.includes('FROM "ApprovalRequest"') && sql.includes("FOR UPDATE")) {
        const [id, types] = values;
        return { rows: db.approvals.filter((row) => row.id === id && types.includes(row.actionType) && notYetExecuted(row, sql)).map(project) };
      }
      if (sql.startsWith("SELECT") && sql.includes('FROM "ApprovalRequest"')) {
        const [types, artistId] = values;
        return {
          rows: db.approvals
            .filter((row) => types.includes(row.actionType) && notYetExecuted(row, sql) && row.payload?.campaign && typeof row.payload.campaign === "object" &&
              (!artistId || row.artistId === artistId))
            .sort((a, b) => a.createdAt - b.createdAt)
            .map(project)
        };
      }
      if (sql.includes('FROM "BookingCampaign"')) {
        const [campaignId, artistId, recipientIds] = values;
        const campaign = db.campaigns.find((row) => row.id === campaignId && row.artistId === artistId);
        if (!campaign) return { rows: [] };
        const matches = db.recipients.filter((row) => row.campaignId === campaign.id && recipientIds.includes(row.id));
        const base = { campaignId: campaign.id, defaultFollowUpDays: campaign.defaultFollowUpDays };
        return { rows: matches.length ? matches.map((row) => ({ ...base, recipientId: row.id, followUpDueAt: row.followUpDueAt })) : [{ ...base, recipientId: null, followUpDueAt: null }] };
      }
      if (sql.startsWith('UPDATE "ApprovalRequest"')) {
        const row = db.approvals.find((candidate) => candidate.id === values[0] && notYetExecuted(candidate, sql));
        if (row) row.payload = JSON.parse(values[1]);
        return { rows: [], rowCount: row ? 1 : 0 };
      }
      if (sql.startsWith('INSERT INTO "AuditEvent"')) {
        if (failInsert) throw new Error("insert failed");
        const [id, artistId, aggregateId, action, actorLabel, metadata] = values;
        db.audits.push({ id, artistId, aggregateId, action, actorLabel, metadata: JSON.parse(metadata) });
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`unexpected query: ${sql}`);
    }
  };
}

const writes = (log) => log.filter((sql) => /^(BEGIN|COMMIT|ROLLBACK|UPDATE|INSERT|DELETE)/.test(sql));
let ids = 0;
const newId = () => `audit-${++ids}`;

test("dry-run is the default: it reports what would change and writes nothing", async () => {
  const db = seed();
  const before = structuredClone(db);
  const client = fakeClient(db);
  const report = await backfillApprovalFollowUpDueAt(client, { now });
  assert.equal(report.mode, "dry-run");
  assert.deepEqual(report.wouldRepair, ["pending-missing", "proposed-missing", "band-b-missing"]);
  assert.deepEqual(report.artistIds, ["band-a", "band-b"]);
  assert.deepEqual(report.statuses, ["proposed", "pending"]);
  assert.deepEqual(report.repaired, []);
  assert.equal(report.recipientsFilled, 3);
  assert.deepEqual(report.unresolved, [{ id: "unresolved", problems: ["campaign_not_found"] }]);
  assert.deepEqual(writes(client.log), []);
  assert.deepEqual(db, before);
  const text = formatApprovalFollowUpBackfillReport(report);
  assert.match(text, /Dry run: nothing was written/);
  assert.match(text, /would repair pending-missing/);
  assert.doesNotMatch(text, /example\.test|Private/);
});

test("apply fills only missing dates on not-yet-executed pitches, one transaction and audit event per approval", async () => {
  const db = seed();
  const untouched = structuredClone(db.approvals.filter((row) => !["pending-missing", "proposed-missing", "band-b-missing"].includes(row.id)));
  const draftsBefore = structuredClone(db.approvals.map((row) => [row.id, row.payload.drafts]));
  const client = fakeClient(db);
  const report = await backfillApprovalFollowUpDueAt(client, { apply: true, now, newId });
  assert.equal(report.mode, "apply");
  assert.deepEqual(report.repaired, ["pending-missing", "proposed-missing", "band-b-missing"]);
  assert.deepEqual(report.unresolved, [{ id: "unresolved", problems: ["campaign_not_found"] }]);
  assert.deepEqual(report.failed, []);

  const byId = new Map(db.approvals.map((row) => [row.id, row]));
  assert.equal(byId.get("pending-missing").payload.campaign.recipients[0].followUpDueAt, "2026-12-21T15:00:00.000Z", "now + 7 days");
  assert.equal(byId.get("proposed-missing").payload.campaign.recipients[0].followUpDueAt, "2026-12-17T15:00:00.000Z", "now + the campaign's 3 days");
  for (const id of report.repaired) assert.equal(outboundEmailBatchPayloadSchema.safeParse(byId.get(id).payload).success, true, id);
  assert.deepEqual(db.approvals.filter((row) => untouched.some((other) => other.id === row.id)), untouched,
    "executed, rejected, failed, expired, claimed, valid, follow-up, other-type and unresolved approvals are unchanged");
  assert.deepEqual(db.approvals.map((row) => [row.id, row.payload.drafts]), draftsBefore, "drafts are never modified");

  assert.equal(writes(client.log).filter((sql) => sql === "BEGIN").length, 3);
  assert.equal(writes(client.log).filter((sql) => sql === "COMMIT").length, 3);
  assert.deepEqual(db.audits.map((row) => [row.aggregateId, row.action, row.actorLabel, row.artistId]), [
    ["pending-missing", "approval.followup_due_backfilled", APPROVAL_FOLLOW_UP_BACKFILL_ACTOR, "band-a"],
    ["proposed-missing", "approval.followup_due_backfilled", "backfill-script", "band-a"],
    ["band-b-missing", "approval.followup_due_backfilled", "backfill-script", "band-b"]
  ]);
  assert.deepEqual(db.audits[0].metadata.filled, [{ recipientId: "r1", followUpDueAt: "2026-12-21T15:00:00.000Z", source: "campaign_default" }]);
  assert.doesNotMatch(JSON.stringify(db.audits), /example\.test|Private/);
});

test("running the backfill twice changes nothing the second time", async () => {
  const db = seed();
  await backfillApprovalFollowUpDueAt(fakeClient(db), { apply: true, now, newId });
  const afterFirst = structuredClone(db);
  const client = fakeClient(db);
  const second = await backfillApprovalFollowUpDueAt(client, { apply: true, now: new Date("2027-02-01T00:00:00.000Z"), newId });
  assert.deepEqual(second.repaired, []);
  assert.equal(second.needingRepair, 1, "only the unresolved approval still lacks a date");
  assert.deepEqual(second.unresolved, [{ id: "unresolved", problems: ["campaign_not_found"] }]);
  assert.deepEqual(db, afterFirst);
  assert.equal(writes(client.log).filter((sql) => /^(UPDATE|INSERT)/.test(sql)).length, 0);
});

test("--artist-id limits the scan to one band", async () => {
  const db = seed();
  const report = await backfillApprovalFollowUpDueAt(fakeClient(db), { apply: true, artistId: "band-b", now, newId });
  assert.deepEqual(report.repaired, ["band-b-missing"]);
  assert.equal(db.approvals.find((row) => row.id === "pending-missing").payload.campaign.recipients[0].followUpDueAt, undefined);
});

test("a failed write rolls that approval back and is reported", async () => {
  const db = seed();
  const before = structuredClone(db.approvals);
  const report = await backfillApprovalFollowUpDueAt(fakeClient(db, { failInsert: true }), { apply: true, now, newId });
  assert.deepEqual(report.repaired, []);
  assert.deepEqual(report.failed, ["pending-missing", "proposed-missing", "band-b-missing"].map((id) => ({ id, code: "unknown", cause: "unknown" })));
  assert.deepEqual(db.approvals, before);
  assert.deepEqual(db.audits, []);
  assert.match(formatApprovalFollowUpBackfillReport(report), /Failed and rolled back/);
});

test("an approval that was executed between scan and lock is skipped", async () => {
  const db = seed();
  const client = fakeClient(db);
  const query = client.query;
  client.query = async (text, values) => {
    if (text.includes("FOR UPDATE") && values[0] === "pending-missing") {
      db.approvals.find((row) => row.id === "pending-missing").status = "executed";
    }
    return query(text, values);
  };
  const report = await backfillApprovalFollowUpDueAt(client, { apply: true, now, newId });
  assert.deepEqual(report.skipped, ["pending-missing"]);
  assert.equal(report.repaired.includes("pending-missing"), false);
});

test("--statuses approved includes approved pitches that were never executed, and uses the recipient's own date", async () => {
  const db = seed();
  const report = await backfillApprovalFollowUpDueAt(fakeClient(db), { apply: true, statuses: ["approved"], now, newId });
  assert.deepEqual(report.repaired, ["approved-unclaimed"]);
  assert.equal(db.approvals.find((row) => row.id === "approved-unclaimed").payload.campaign.recipients[0].followUpDueAt, "2026-12-19T17:00:00.000Z");
  assert.equal(db.approvals.find((row) => row.id === "approved-claimed").payload.campaign.recipients[0].followUpDueAt, undefined);
  assert.equal(db.approvals.find((row) => row.id === "pending-missing").payload.campaign.recipients[0].followUpDueAt, undefined);
});

test("apply writes updatedAt and audit createdAt as UTC regardless of the session time zone", async () => {
  const db = seed();
  const client = fakeClient(db);
  await backfillApprovalFollowUpDueAt(client, { apply: true, artistId: "band-a", now, newId });
  const writesSql = client.log.filter((sql) => sql.startsWith('UPDATE "ApprovalRequest"') || sql.startsWith('INSERT INTO "AuditEvent"'));
  assert.ok(writesSql.length >= 2);
  for (const sql of writesSql) {
    assert.match(sql, /timezone\('UTC', now\(\)\)/);
    assert.doesNotMatch(sql.replaceAll("timezone('UTC', now())", ""), /\bnow\(\)/);
  }
});

test("an invalid status is ignored, and a filter with nothing valid matches no rows", async () => {
  assert.equal(statusFilter(["executed"]), "(FALSE)");
  assert.equal(statusFilter(["pending'); DROP TABLE \"ApprovalRequest\"; --"]), "(FALSE)");
  assert.equal(statusFilter(["executed", "pending"]), `("status" IN ('pending'))`);
  assert.equal(statusFilter([]), "(FALSE)");

  const db = seed();
  const before = structuredClone(db);
  const client = fakeClient(db);
  const report = await backfillApprovalFollowUpDueAt(client, { apply: true, statuses: ["executed"], now, newId });
  assert.deepEqual(report.statuses, []);
  assert.equal(report.scanned, 0);
  assert.deepEqual(report.repaired, []);
  assert.deepEqual(db, before);
  const scans = client.log.filter((sql) => sql.includes('FROM "ApprovalRequest"'));
  assert.ok(scans.length >= 1);
  for (const sql of scans) {
    assert.match(sql, /\(FALSE\)/);
    assert.doesNotMatch(sql, /executed|DROP/);
  }
});

test("a recipient timestamp returned as a zone-less Postgres string is read as UTC, even on a Central-time host", async () => {
  const previousTz = process.env.TZ;
  process.env.TZ = "America/Chicago";
  try {
    assert.equal(new Date("2026-12-24 12:00:00").toISOString(), "2026-12-24T18:00:00.000Z", "precondition: local parsing shifts the value");
    assert.equal(parsePgTimestampUtc("2026-12-24 12:00:00").toISOString(), "2026-12-24T12:00:00.000Z");
    assert.equal(parsePgTimestampUtc("2026-12-24 12:00:00.123").toISOString(), "2026-12-24T12:00:00.123Z");
    assert.equal(parsePgTimestampUtc(null), null);
    assert.equal(parsePgTimestampUtc("not a date"), null);

    const db = seed();
    db.recipients.find((row) => row.id === "r1").followUpDueAt = "2026-12-24 12:00:00";
    const report = await backfillApprovalFollowUpDueAt(fakeClient(db), { apply: true, now, newId });
    assert.ok(report.repaired.includes("pending-missing"));
    assert.equal(
      db.approvals.find((row) => row.id === "pending-missing").payload.campaign.recipients[0].followUpDueAt,
      "2026-12-24T12:00:00.000Z"
    );
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

test("a failed write reports the pg error code and a short cause without the raw message", async () => {
  assert.deepEqual(describeBackfillFailure({ code: "23505", message: "duplicate key value booker@example.test" }), { code: "23505", cause: "unique_violation" });
  assert.deepEqual(describeBackfillFailure({ code: "weird code with spaces" }), { code: "unknown", cause: "unknown" });
  const db = seed();
  const client = fakeClient(db);
  const query = client.query;
  client.query = async (text, values) => {
    if (text.startsWith('INSERT INTO "AuditEvent"')) {
      throw Object.assign(new Error("duplicate key value violates unique constraint: booker@example.test"), { code: "23505" });
    }
    return query(text, values);
  };
  const report = await backfillApprovalFollowUpDueAt(client, { apply: true, now, newId });
  assert.deepEqual(report.failed[0], { id: "pending-missing", code: "23505", cause: "unique_violation" });
  const text = formatApprovalFollowUpBackfillReport(report);
  assert.match(text, /pending-missing: unique_violation \(code 23505\)/);
  assert.doesNotMatch(text, /example\.test|duplicate key/);
});
