import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { fixture } from "../helpers/approval-race.mjs";

test("parallel decisions apply once, replay by fingerprint and cannot cross bands", async t => {
  const { client, service, id, artistId, actor, input, decide, other } = await fixture(t);
  const results = await Promise.all([decide(), decide(), ...Array.from({ length: 5 }, () => decide({ idempotencyKey: randomUUID() }))]);
  assert.equal(results.filter(r => r.outcome === "applied").length, 1);
  assert.ok(results.every(r => ["applied", "duplicate", "not_pending"].includes(r.outcome)));
  const replay = await decide();
  assert.equal(replay.outcome, "duplicate");
  assert.equal(replay.storedOutcome, results.slice(0, 2).find(r => r.outcome !== "duplicate").outcome);
  assert.equal((await decide({ decision: "reject" })).outcome, "idempotency_conflict");
  assert.equal((await service.decisions.listDecisions(artistId, id)).length, 6);
  await assert.rejects(service.decisions.listDecisions(other, id), e => e.getStatus() === 404);
  await assert.rejects(service.decisions.decide(other, id, actor, input), e => e.getStatus() === 404);
  const { id: decisionId, ...decision } = await client.approvalDecision.findFirstOrThrow({ where: { approvalId: id, outcome: "applied" } });
  assert.ok(decisionId);
  await assert.rejects(client.approvalDecision.create({ data: { ...decision, artistId: other, outcome: "not_pending" } }), { code: "P2003" });
  await assert.rejects(client.approvalDecision.create({ data: { ...decision, idempotencyKey: randomUUID() } }), { code: "P2002" });
});

test("a conflicting hash leaves the draft pending and replays the stored refusal", async t => {
  const { service, artistId, id, decide } = await fixture(t);
  const mismatch = { contentHash: "0".repeat(64) };
  assert.equal((await decide(mismatch)).outcome, "content_mismatch");
  assert.equal((await decide(mismatch)).storedOutcome, "content_mismatch");
  assert.equal((await service.get(artistId, id)).status, "pending");
  assert.equal((await service.decisions.listDecisions(artistId, id)).length, 1);
});

test("a failed decision insert rolls back approval, audit and execution intent", async t => {
  const { client, service, artistId, id, decide } = await fixture(t, () => assert.fail("provider called before commit"));
  service.decisions.prisma = { client: client.$extends({ query: { approvalDecision: {
    create() { throw new Error("simulated insert failure"); }
  } } }) };
  await assert.rejects(decide({ decision: "approve_and_send" }), /simulated insert failure/);
  const row = await service.get(artistId, id);
  assert.equal(row.status, "pending");
  assert.equal(row.approvedSnapshot, null);
  assert.equal(row.executionState, "none");
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: id } }), 0);
});
