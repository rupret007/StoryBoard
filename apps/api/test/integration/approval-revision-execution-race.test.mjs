import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import pg from "pg";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import { fixture } from "../helpers/approval-race.mjs";
import hash from "../../dist/approvals/approval-content-hash.js";

test("a winning edit invalidates an open review and reopens an unclaimed approval", async t => {
  const { service, client, id, artistId, actor, decide, input } = await fixture(t);
  // Start the competing approval only once the edit has the row lock,
  // while its decision and new revision are still uncommitted.
  let competing;
  const original = service.decisions.prisma;
  service.decisions.prisma = { client: client.$extends({ query: { approvalDecision: {
    async create({ args, query }) {
      if (args.data.kind === "edit") {
        service.decisions.prisma = original;
        competing = decide();
      }
      return query(args);
    }
  } } }) };
  const edit = await service.decisions.edit(artistId, id, actor, { expectedRevision: 1, idempotencyKey: randomUUID(), body: "Saturday?" });
  assert.equal(edit.approval.revision, 2);
  assert.equal((await competing).outcome, "stale_revision");
  const reviewed = { expectedRevision: 2, contentHash: edit.approval.contentHash };
  assert.notEqual(reviewed.contentHash, input.contentHash);
  assert.equal((await decide({ ...reviewed, idempotencyKey: randomUUID() })).outcome, "applied");
  const changed = await service.decisions.edit(artistId, id, actor, { expectedRevision: 2, idempotencyKey: randomUUID(), body: "Sunday?" });
  assert.equal(changed.approval.approvedSnapshot, null);
  assert.equal(changed.approval.status, "pending");
  await assert.rejects(service.execution.execute(artistId, id, actor, { ...input, ...reviewed }), /changed/);
});

test("parallel claims use only the frozen message and one verified receipt", async t => {
  const sent = [];
  const { service, client, id, artistId, actor, input, decide } = await fixture(t, async message => {
    sent.push(message);
    return { draftId: "draft", preview: "Friday?" };
  });
  assert.equal((await decide()).outcome, "applied");
  await client.approvalRequest.update({ where: { id }, data: { payload: { drafts: [] } } });
  const results = await Promise.allSettled(Array.from({ length: 6 }, () =>
    service.execution.execute(artistId, id, actor, { ...input, idempotencyKey: randomUUID() })));
  for (const r of results) if (r.status === "rejected") assert.ok([400, 409].includes(r.reason.getStatus?.()), String(r.reason));
  assert.deepEqual(sent.map(m => m.body), ["Friday?"]);
  const row = await service.get(artistId, id);
  assert.equal(row.executionState, "confirmed");
  assert.ok(row.executionClaimId && row.executionAttemptedAt);
});

test("timeout leaves a single unknown attempt even on replay", async t => {
  let calls = 0;
  const { service, artistId, id, actor, input, decide } = await fixture(t, async () => { calls++; throw new Error("timeout"); });
  const execute = () => decide({ decision: "approve_and_send" });
  assert.equal((await execute()).outcome, "execution_unknown");
  assert.equal((await execute()).outcome, "duplicate");
  await assert.rejects(service.execution.execute(artistId, id, actor, input), /confirm delivery/);
  assert.equal(calls, 1);
});

for (const upgrade of [false, true]) test(upgrade ? "migration upgrades a legacy approval" : "fresh migration replay", async () => {
  const db = new pg.Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  const schema = "approval_test_" + randomUUID().replaceAll("-", "");
  const root = new URL("../../../../prisma/migrations/", import.meta.url);
  try {
    await db.query(`CREATE SCHEMA "${schema}"`);
    await db.query(`SET search_path TO "${schema}"`);
    for (const name of readdirSync(root).filter(n => /^\d{14}_/.test(n)).sort()) {
      if (upgrade && name === "20261221000000_approval_revision_foundation") {
        await db.query(`INSERT INTO "Artist" (id,name,slug,"updatedAt") VALUES ('a','A','a',now());
          INSERT INTO "ApprovalRequest" (id,"artistId",title,"actionType",payload,"updatedAt")
          VALUES ('draft','a','Title','example','{"body":"Hello"}',now())`);
      }
      await db.query(readFileSync(new URL(name + "/migration.sql", root), "utf8"));
    }
    const { rows } = await db.query('SELECT *, "revision","contentHash" FROM "ApprovalRequest"');
    assert.equal(rows.length, upgrade ? 1 : 0);
    if (upgrade) {
      assert.equal(rows[0].revision, 1);
      assert.match(rows[0].contentHash, /^[a-f0-9]{64}$/);
      const row = await hash.bindApproval({ approvalRequest: { updateMany: ({ data }) =>
        db.query('UPDATE "ApprovalRequest" SET "contentHash"=$1 WHERE id=$2', [data.contentHash, "draft"]) } }, rows[0]);
      assert.equal((await db.query('SELECT "contentHash" FROM "ApprovalRequest"')).rows[0].contentHash, hash.approvalContentHash(row));
    }
  } finally {
    await db.query("ROLLBACK");
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.end();
  }
});
