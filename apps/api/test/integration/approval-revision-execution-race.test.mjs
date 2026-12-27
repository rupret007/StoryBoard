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
  await assert.rejects(service.execution.execute(artistId, id, actor, { ...input, ...reviewed, idempotencyKey: randomUUID() }), /changed/);
});

test("parallel claims use only the frozen message and one verified receipt", async t => {
  const sent = [];
  const { service, client, id, artistId, actor, input, decide } = await fixture(t, async message => {
    sent.push(message);
    return { draftId: "draft", preview: "Friday?" };
  });
  assert.equal((await decide()).outcome, "applied");
  const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id } });
  assert.deepEqual(saved.approvedSnapshot.payload, saved.payload);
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
  const replay = await execute();
  assert.equal(replay.outcome, "execution_unknown");
  assert.match(replay.message, /Check the account/);
  await assert.rejects(service.execution.execute(artistId, id, actor, { ...input, idempotencyKey: randomUUID() }), /confirm delivery/);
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
          SELECT name,'a','Title','example','{"body":"Hello"}',now() FROM unnest(ARRAY['draft','approved','attempted']) name;
          UPDATE "ApprovalRequest" SET status='approved', "executionAttemptedAt"=CASE WHEN id='attempted' THEN now() END WHERE id!='draft' `);
      }
      await db.query(readFileSync(new URL(name + "/migration.sql", root), "utf8"));
    }
    const { rows } = await db.query('SELECT *, "revision","contentHash" FROM "ApprovalRequest"');
    assert.equal(rows.length, upgrade ? 3 : 0);
    for (const row of rows) {
      assert.equal(row.revision, 1);
      assert.equal(row.contentHash, null);
      const canonical = hash.approvalContentHash(row);
      await hash.bindApproval({ approvalRequest: { updateMany: async ({ data }) => {
        assert.equal(data.contentHash, canonical);
        const result = await db.query('UPDATE "ApprovalRequest" SET "contentHash"=$1,"approvedSnapshot"=$2 WHERE id=$3',
          [data.contentHash, data.approvedSnapshot, row.id]);
        return { count: result.rowCount };
      } } }, row);
      const persisted = (await db.query('SELECT * FROM "ApprovalRequest" WHERE id=$1', [row.id])).rows[0];
      assert.equal(persisted.contentHash, canonical);
      assert.equal(!!persisted.approvedSnapshot, row.id === "approved");
      assert.equal(!!persisted.executionAttemptedAt, row.id === "attempted");
    }
  } finally {
    await db.query("ROLLBACK");
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.end();
  }
});

test("a rollback approval freezes only matching content and old-writer edits cannot execute", async t => {
  const { client, service, id, artistId, input, actor, decide } = await fixture(t, () => assert.fail("sent"));
  const original = await service.get(artistId, id);
  await client.approvalRequest.update({ where: { id }, data: { payload: { drafts: [] } } });
  assert.equal((await decide()).outcome, "content_mismatch");
  await client.approvalRequest.update({ where: { id }, data: { status: "approved", payload: original.payload } });
  assert.deepEqual((await service.get(artistId, id)).approvedSnapshot.payload, original.payload);
  await client.approvalRequest.update({ where: { id }, data: { payload: { drafts: [] } } });
  await assert.rejects(service.execution.execute(artistId, id, actor, { ...input, idempotencyKey: randomUUID() }), /changed/);
  assert.equal((await service.get(artistId, id)).executionAttemptedAt, null);
});

test("a Gmail account switch fails before claim for band and personal senders", async t => {
  for (const kind of ["band", "manual"]) {
    const { service, id, artistId, actor, decide } = await fixture(t);
    let mailboxId = "first";
    service.registryResolver.artistHasGoogleConnection = async (id, operatorId) => id === artistId && operatorId === actor.id;
    service.registryResolver.resolveForArtist = async () => ({
      gmail: { mode: "real", draftMessage: () => assert.fail("sent") },
      gmailReplyTracking: { kind, mailboxId }, gmailMailboxId: mailboxId
    });
    const { approval } = await decide();
    assert.equal(approval.approvedSnapshot.providerAccountId, mailboxId);
    mailboxId = "second";
    await assert.rejects(service.execution.execute(artistId, id, actor, {
      expectedRevision: approval.revision, contentHash: approval.contentHash, idempotencyKey: randomUUID()
    }), /Gmail account.*changed/);
    assert.equal((await service.get(artistId, id)).executionAttemptedAt, null);
  }
});

test("replaying a committed intent after a crash resumes only the unclaimed send", async t => {
  let calls = 0;
  const { service, decide } = await fixture(t, async () => ({ draftId: String(++calls), preview: "" }));
  const execute = service.execution.execute.bind(service.execution);
  service.execution.execute = () => { throw new Error("crash"); };
  const retry = () => decide({ decision: "approve_and_send" });
  await assert.rejects(retry(), /crash/);
  service.execution.execute = execute;
  assert.equal((await retry()).approval.executionState, "confirmed");
  assert.equal((await retry()).approval.executionState, "confirmed");
  assert.equal(calls, 1);
});

test("execute keys replay one receipt and reject a different binding or approval", async t => {
  let calls = 0;
  const { service, client, artistId, id, actor, decide, input } = await fixture(t, async () => ({ draftId: String(++calls), preview: "" }));
  const { approval } = await decide();
  const key = { ...input, idempotencyKey: randomUUID() };
  const execute = (target, patch = {}) => service.execution.execute(artistId, target, actor, { ...key, ...patch });
  const first = await execute(id);
  assert.deepEqual((await execute(id)).payload, first.payload);
  const other = await client.approvalRequest.create({ data: { artistId, title: "Other", actionType: approval.actionType, payload: approval.payload } });
  for (const attempt of [() => execute(id, { expectedRevision: 9 }), () => execute(other.id)])
    await assert.rejects(attempt, e => e.getResponse().code === "idempotency_conflict");
  assert.equal(calls, 1);
});

test("an edit between execution load and claim defeats the stale worker", async t => {
  const { service, artistId, id, actor, decide, input } = await fixture(t, () => assert.fail("sent"));
  await decide();
  const run = service.execution.run;
  service.execution.run = async (...args) => {
    await service.decisions.edit(artistId, id, actor, { expectedRevision: 1, body: "Replacement", idempotencyKey: randomUUID() });
    return run(...args);
  };
  assert.equal(await service.execution.execute(artistId, id, actor, { ...input, idempotencyKey: randomUUID() }), null);
  assert.equal((await service.get(artistId, id)).status, "pending");
});

test("invalid edits and stale or conflicting batches never report approval", async t => {
  const { service, client, artistId, id, actor, decide, input } = await fixture(t);
  for (const patch of [{ body: "" }, { body: "Hello", subject: "" }])
    await assert.rejects(service.decisions.edit(artistId, id, actor, { ...patch, expectedRevision: 1, idempotencyKey: randomUUID() }), /subject/);
  await decide();
  const item = { id, expectedRevision: 1, contentHash: input.contentHash };
  const batch = items => service.approveBatch(artistId, items, randomUUID(), actor.email, actor.id);
  assert.equal((await batch([{ ...item, expectedRevision: 2 }])).complete, false);
  assert.throws(() => batch([item, { ...item, expectedRevision: 2 }]), /Conflicting/);
  await client.artistMembership.updateMany({ where: { artistId }, data: { role: "member" } });
  await client.approvalRequest.update({ where: { id }, data: { actionType: "social_post_batch" } });
  assert.equal((await batch([item])).results[0].outcome, "forbidden");
});

test("legacy Gmail freezes the approving operator's mailbox once and never binds an attempted row", async t => {
  const { client, service, actor, id, artistId } = await fixture(t);
  await client.personalGoogleConnection.create({ data: {
    artistId, operatorId: actor.id, status: "active", scopes: [], encryptedSecrets: {}, accountLabel: "First@example.test", useForSending: true
  } });
  await client.approvalRequest.update({ where: { id }, data: { status: "approved", approvedBy: actor.email } });
  const first = await service.get(artistId, id);
  assert.equal(first.approvedSnapshot.providerAccountId, hash.sha256("first@example.test"));
  await client.personalGoogleConnection.updateMany({ where: { artistId }, data: { accountLabel: "second@example.test" } });
  assert.deepEqual((await service.get(artistId, id)).approvedSnapshot, first.approvedSnapshot);
  const attempted = await client.approvalRequest.create({ data: { artistId, approvedBy: actor.email, status: "approved",
    title: "Attempted", actionType: first.actionType, payload: first.payload, executionAttemptedAt: new Date() } });
  assert.equal((await service.get(artistId, attempted.id)).approvedSnapshot, null);
});
