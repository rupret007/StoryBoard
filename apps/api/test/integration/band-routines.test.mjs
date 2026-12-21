import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const load = async (path) => (await import(`../../dist/${path}.js`)).default;
const { createPrismaClient } = await load("lib/prisma");
const { AuditService } = await load("audit/audit.service");
const { MembershipService } = await load("auth/membership.service");
const { RolePolicyService } = await load("auth/role-policy.service");
const { RoutineCompilerService } = await load("routines/routine-compiler.service");
const { RoutineExecutorService } = await load("routines/routine-executor.service");
const { RoutinesController } = await load("routines/routines.controller");

test("compile and trial stay band-scoped, draft-only, and leave business rows unchanged", async (t) => {
  const client = createPrismaClient();
  const prisma = { client };
  const audit = new AuditService(prisma);
  const compiler = new RoutineCompilerService(prisma, audit);
  const executor = new RoutineExecutorService(prisma, audit);
  const controller = new RoutinesController(compiler, executor, new MembershipService(prisma), new RolePolicyService(prisma));
  const ids = [randomUUID(), randomUUID()];
  const [a, b] = ids;
  const operators = [];
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: ids } } });
    await client.artist.deleteMany({ where: { id: { in: ids } } });
    await client.operator.deleteMany({ where: { id: { in: operators } } });
    await client.$disconnect();
  });

  for (const id of ids) await client.artist.create({ data: { id, slug: id, name: "Routine test" } });
  await client.bandAutomationSettings.create({ data: { artistId: a, timeZone: "America/Chicago" } });
  await client.bandAutomationSettings.create({ data: { artistId: b, timeZone: "America/Chicago" } });
  const campaignA = await client.bookingCampaign.create({
    data: { artistId: a, name: "OKC spring rooms", subjectTemplate: "Hi", bodyTemplate: "Hello" }
  });
  const campaignB = await client.bookingCampaign.create({
    data: { artistId: b, name: "OKC other band", subjectTemplate: "Hi", bodyTemplate: "Hello" }
  });

  async function member(artistId, role) {
    const op = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
    operators.push(op.id);
    await client.artistMembership.create({ data: { artistId, operatorId: op.id, role } });
    return [op, { storyboardSession: { currentArtistId: artistId }, headers: { "x-artist-id": artistId } }, artistId];
  }

  const owner = await member(a, "owner");
  const other = await member(b, "owner");
  const viewer = await member(a, "viewer");
  const shared = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
  operators.push(shared.id);
  await client.artistMembership.create({ data: { artistId: a, operatorId: shared.id, role: "member" } });
  await client.artistMembership.create({ data: { artistId: b, operatorId: shared.id, role: "viewer" } });

  const before = {
    campaigns: await client.bookingCampaign.count({ where: { artistId: a } }),
    approvals: await client.approvalRequest.count({ where: { artistId: a } }),
    replies: await client.bookingReply.count({ where: { artistId: a } })
  };

  const compiled = await controller.compile(
    { text: "Every Monday at 9 check OKC replies and draft follow-ups." },
    owner[0], owner[1], a
  );
  assert.equal(compiled.status, "preview");
  assert.equal(compiled.campaign.id, campaignA.id);
  assert.equal(compiled.timeZone, "America/Chicago");
  assert.equal(compiled.neverSendsOnItsOwn, true);
  assert.equal(compiled.activationAvailable, false);
  assert.ok(compiled.nextOccurrence);

  const trial = await controller.trial(compiled.id, { expectedVersion: compiled.version, expectedEvidenceHash: compiled.evidenceHash }, owner[0], owner[1], a);
  assert.equal(trial.qualifiedCount, 0);
  assert.match(trial.summary, /0/);

  const run = await client.bandRoutineRun.findFirstOrThrow({ where: { artistId: a, routineId: compiled.id } });
  const constraintFailure = err => ["P2003", "P2004"].includes(err.code) || /constraint/i.test(err.message);
  await assert.rejects(client.bandRoutine.update({
    where: { id: compiled.id }, data: { campaignId: campaignB.id }
  }), constraintFailure);
  await assert.rejects(client.bandRoutine.update({
    where: { id: compiled.id }, data: { campaignArtistId: b, campaignId: campaignB.id }
  }), constraintFailure);
  await assert.rejects(client.bandRoutineRun.create({
    data: { ...run, id: randomUUID(), artistId: b }
  }), constraintFailure);
  await assert.rejects(client.bandRoutineProcessedItem.create({
    data: { artistId: b, routineId: compiled.id, runId: run.id, itemKey: "foreign", outcome: "skipped", reason: "test" }
  }), constraintFailure);
  const otherRoutine = await controller.compile({ text: "Every Tuesday at 10 check OKC replies and draft follow-ups." },
    owner[0], owner[1], a);
  await assert.rejects(client.bandRoutineProcessedItem.create({
    data: { artistId: a, routineId: otherRoutine.id, runId: run.id, itemKey: "mismatch", outcome: "skipped", reason: "test" }
  }), constraintFailure);

  await assert.rejects(controller.compile({ text: "Every Monday at 9 check OKC replies and draft follow-ups." }, viewer[0], viewer[1], a), (error) => error.getStatus() === 403);
  await assert.rejects(controller.get(compiled.id, other[0], other[1], a), (error) => error.getStatus() === 403);
  await assert.rejects(controller.trial(compiled.id, { expectedVersion: compiled.version, expectedEvidenceHash: compiled.evidenceHash }, other[0], other[1], b), (error) => error.getStatus() === 404);
  await assert.rejects(controller.activate(compiled.id, owner[0], owner[1], a), (error) => error.getStatus() === 409);

  const listedB = await controller.list(other[0], other[1], b);
  assert.deepEqual(listedB, []);
  await client.bookingCampaign.createMany({ data: Array.from({length:102}, (_,i) => ({
    artistId:b, name:i===101 ? "New York" : "New Jersey York " + i, subjectTemplate:"Hi", bodyTemplate:"Hello"
  })) });
  const city = await controller.compile({text:"Every Monday at 9 check New York replies and draft follow-ups."}, ...other);
  assert.equal(city.campaign.name, "New York");
  const sharedOnB = await controller.list(shared, { storyboardSession: { currentArtistId: b }, headers: { "x-artist-id": b } }, b);
  assert.deepEqual(sharedOnB.map(row => row.id), [city.id]);
  assert.ok(!sharedOnB.some(row => row.id === compiled.id));

  const input = { expectedVersion: compiled.version, expectedEvidenceHash: compiled.evidenceHash };
  await assert.rejects(controller.trial(compiled.id, { ...input, expectedEvidenceHash: "0".repeat(64) },
    owner[0], owner[1], a), error => error.getStatus() === 409);
  const clock = new Date("2026-12-21T16:00:00Z");
  const venue = await client.venue.create({ data: { artistId: a, name: "Test Room", city: "OKC" } });
  const prospect = await client.bookingProspect.create({ data: {
    artistId: a, kind: "venue", name: "Test Room", city: "OKC", venueId: venue.id
  } });
  const recipient = await client.bookingCampaignRecipient.create({ data: {
    campaignId: campaignA.id, prospectId: prospect.id, status: "replied", followUpDueAt: clock
  } });
  const reply = await client.bookingReply.create({ data: {
    artistId: a, recipientId: recipient.id, fromEmail: "booker+shows@example.test",
    providerMessageId: randomUUID(), providerThreadId: randomUUID(),
    receivedAt: clock, intent: "interested", processingStatus: "reviewed"
  } });
  // A fixture running after Monday at 9 must use the occurrence reviewed at its own clock.
  const fixed = await compiler.compile(a, owner[0].id,
    { text: "Every Monday at 9 check OKC replies and draft follow-ups." }, clock);
  const fixedInput = { expectedVersion: fixed.version, expectedEvidenceHash: fixed.evidenceHash };
  const check = () => executor.trial(a, owner[0].id, fixed.id, fixedInput, clock);
  assert.equal((await check()).qualifiedCount, 1);
  const opt = await client.bookingOptOut.create({ data: {
    artistId: a, kind: "email", value: "booker@example.test", source: "manual"
  } });
  assert.equal((await check()).qualifiedCount, 0);
  await client.bookingOptOut.delete({ where: { id: opt.id } });
  await client.venue.update({ where: { id: venue.id }, data: { doNotContact: true } });
  assert.equal((await check()).qualifiedCount, 0);
  await client.venue.update({ where: { id: venue.id }, data: { doNotContact: false } });
  await client.bookingReply.update({ where: { id: reply.id }, data: { intent: "decline" } });
  const declined = await check();
  assert.equal(declined.qualifiedCount, 0);
  assert.equal(declined.skipped[0].reason, "The venue declined");
  const receipt = await client.bandRoutineRun.findFirstOrThrow({where:{id:declined.runId,artistId:a}});
  assert.deepEqual(receipt.resultJson.skipped, declined.skipped);
  assert.equal(await client.bookingReply.count({ where: { recipientId: recipient.id } }), 1);
  await client.bookingCampaignRecipient.delete({ where: { id: recipient.id } });
  await client.bandRoutineDailyUsage.upsert({
    where: { artistId_day: { artistId: a, day: "2026-12-21" } },
    create: { artistId: a, day: "2026-12-21", trialCount: 19 }, update: { trialCount: 19 }
  });
  const attempts = await Promise.allSettled([1, 2].map(() =>
    executor.trial(a, owner[0].id, fixed.id, fixedInput, clock)));
  assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(attempts.find(x => x.status === "rejected").reason.getStatus(), 429);
  assert.equal((await client.bandRoutineDailyUsage.findUniqueOrThrow({
    where: { artistId_day: { artistId: a, day: "2026-12-21" } }
  })).trialCount, 20);

  await client.artistMembership.delete({ where: { operatorId_artistId: { operatorId: owner[0].id, artistId: a } } });
  await assert.rejects(controller.trial(compiled.id, { expectedVersion: compiled.version, expectedEvidenceHash: compiled.evidenceHash }, owner[0], owner[1], a), (error) => error.getStatus() === 403);

  assert.equal(await client.bookingCampaign.count({ where: { artistId: a } }), before.campaigns);
  assert.equal(await client.approvalRequest.count({ where: { artistId: a } }), before.approvals);
  assert.equal(await client.bookingReply.count({ where: { artistId: a } }), before.replies);
  const logs = await client.auditEvent.findMany({ where: { artistId: a } });
  assert.ok(logs.some((row) => row.action === "band_routine.compiled"));
  assert.ok(logs.some((row) => row.action === "band_routine.trial"));
  assert.doesNotMatch(JSON.stringify(logs), /Every Monday|OKC spring|@example\.test/);
});
