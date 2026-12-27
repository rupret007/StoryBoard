import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import operationsMod from "../../dist/operations/operations.service.js";
import askMod from "../../dist/manager/ask-storyboard.service.js";
import managerMod from "../../dist/manager/manager.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const now = new Date("2031-04-01T18:00:00.000Z");

test("a band whose recorded people are all inactive is told to reactivate them, not to add them", async (t) => {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `inactive-lineup-${suffix}` } });
  const other = await client.artist.create({ data: { name: "Other Band", slug: `inactive-lineup-other-${suffix}` } });
  const actor = await client.operator.create({ data: { email: `inactive-lineup-${suffix}@example.test` } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: [artist.id, other.id] } } });
    await client.artist.deleteMany({ where: { id: { in: [artist.id, other.id] } } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: actor.id, role: "owner" } });
  await client.bandMember.create({ data: { artistId: artist.id, name: "Alex Player", active: false } });
  await client.bandMember.create({ data: { artistId: artist.id, name: "Sam Player", active: false } });
  const audit = new auditMod.AuditService(prisma);
  const operations = new operationsMod.OperationsService(prisma, audit);
  const ask = new askMod.AskStoryBoardService(prisma, audit, {}, {}, {});
  const event = await client.bandEvent.create({
    data: {
      artistId: artist.id, type: "gig", status: "confirmed", title: "Harbor Night",
      startsAt: new Date("2031-04-12T01:00:00.000Z"), timezone: "America/Chicago", currency: "USD"
    }
  });

  const views = {
    one: await operations.eventReadiness(artist.id, event.id, now),
    list: (await operations.eventReadinessList(artist.id, 90, now))[0],
    dayOf: (await operations.eventDayOf(artist.id, event.id, now)).readiness
  };
  for (const [label, readiness] of Object.entries(views)) {
    const gap = readiness.gaps.find((row) => row.category === "people");
    assert.equal(gap?.code, "lineup_all_inactive", label);
    assert.match(gap.nextAction, /Band profile/, label);
    assert.match(gap.nextAction, /Reactivate/, label);
    assert.doesNotMatch(`${gap.title} ${gap.detail}`, /nobody .*recorded|no people recorded/i, label);
    assert.doesNotMatch(gap.nextAction, /add each person/i, label);
  }

  const answer = (await ask.ask(artist.id, { id: actor.id, email: actor.email, devBypass: false }, "What is our next show?", now)).answer;
  assert.match(answer, /Harbor Night/);
  assert.match(answer, /inactive/i);
  assert.doesNotMatch(answer, /no people recorded|nobody who plays/i);

  // Another band's inactive people must not change what a band with nobody recorded is told.
  const empty = await client.bandEvent.create({
    data: { artistId: other.id, type: "gig", status: "confirmed", title: "Dock Night", startsAt: new Date("2031-04-13T01:00:00.000Z"), timezone: "America/Chicago", currency: "USD" }
  });
  const emptyGap = (await operations.eventReadiness(other.id, empty.id, now)).gaps.find((row) => row.category === "people");
  assert.equal(emptyGap?.code, "no_active_lineup");

  // One person back means the question is availability again.
  await client.bandMember.updateMany({ where: { artistId: artist.id, name: "Alex Player" }, data: { active: true } });
  const back = await operations.eventReadiness(artist.id, event.id, now);
  assert.equal(back.gaps.find((row) => row.category === "people")?.code, "availability_unresolved");
});

test("Manager tells a band whose recorded people are all inactive to reactivate them on Band profile", async (t) => {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `inactive-lineup-manager-${suffix}` } });
  const actor = await client.operator.create({ data: { email: `inactive-lineup-manager-${suffix}@example.test` } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: artist.id } });
    await client.artist.delete({ where: { id: artist.id } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: actor.id, role: "owner" } });
  // Manager AI is on, so these answers have to come from records because the question is routed there.
  await client.managerSettings.create({ data: { artistId: artist.id, aiEnabled: true, timezone: "America/Chicago" } });
  await client.bandEvent.create({
    data: {
      artistId: artist.id, type: "gig", status: "confirmed", title: "Harbor Night",
      startsAt: new Date("2031-04-12T01:00:00.000Z"), timezone: "America/Chicago", currency: "USD"
    }
  });
  await client.bookingOpportunity.create({ data: { artistId: artist.id, title: "Harbor Hall", stage: "hold" } });
  const audit = new auditMod.AuditService(prisma);
  const manager = new managerMod.ManagerService(prisma, audit, {
    get: (key) => key === "OPENAI_ENABLED" ? true : undefined,
    getOrThrow: () => { throw new Error("No provider permitted in this test"); }
  });
  const ask = (question) => manager.chat(artist.id, { message: question }, actor.email, actor.id, true);

  const questions = ["Who is available?", "Who is in the lineup?", "Who is in our active lineup?", "What’s our lineup?", "Package Harbor Hall"];
  const create = t.mock.fn(async () => ({ output: [] }));
  manager.openAiClient = () => ({ responses: { create } });
  async function recordedAnswer(question) {
    create.mock.resetCalls();
    const { message } = await ask(question);
    const run = await client.managerRun.findUniqueOrThrow({ where: { id: message.managerRunId } });
    assert.equal(create.mock.callCount(), 0, question);
    assert.equal(run.trace.recordedDesk.providerBypassed, true, question);
    assert.equal(run.trace.providerContext.attempted, false, question);
    return message.content;
  }

  for (const question of questions) {
    await t.test(`nobody recorded: ${question}`, async () => {
      const answer = await recordedAnswer(question);
      assert.match(answer, /Open Band profile and add each person who plays/);
      assert.doesNotMatch(answer, /lineup in Manager|performers in Manager|Reactivate/i);
    });
  }

  await client.bandMember.create({ data: { artistId: artist.id, name: "Alex Player", active: true } });
  await client.bandMember.create({ data: { artistId: artist.id, name: "Sam Player", active: true } });
  const before = (await ask("Who is in the lineup?")).message.content;
  assert.match(before, /Alex Player/);
  assert.match(before, /Sam Player/);

  // Every recorded person is deactivated.
  await client.bandMember.updateMany({ where: { artistId: artist.id }, data: { active: false } });

  for (const question of questions) {
    await t.test(`all inactive: ${question}`, async () => {
      const answer = await recordedAnswer(question);
      assert.match(answer, /inactive/i, question);
      assert.match(answer, /Open Band profile and tap Reactivate for each person who plays/, question);
      assert.doesNotMatch(answer, /add (?:the|your) lineup|add performers|add the real performers|add each person who plays|no active lineup is recorded/i, question);
    });
  }

  // A question about a venue contact and its dates is not a question about who plays,
  // so it is not answered with the lineup gap and never bypasses the provider.
  const venueAnswer = (await ask("Who is the contact at Harbor Hall, and which dates are available?")).message.content;
  assert.doesNotMatch(venueAnswer, /Open Band profile/);
  const venueRun = await client.managerRun.findFirst({ where: { artistId: artist.id }, orderBy: { createdAt: "desc" } });
  assert.equal(venueRun.trace.recordedDesk.providerBypassed, false);
});

test("Manager still reaches the provider for an availability question when people are active", async (t) => {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `active-lineup-manager-${suffix}` } });
  const actor = await client.operator.create({ data: { email: `active-lineup-manager-${suffix}@example.test` } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: artist.id } });
    await client.artist.delete({ where: { id: artist.id } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: actor.id, role: "owner" } });
  // Manager AI is on, and the provider can read each recorded response for the show.
  await client.managerSettings.create({ data: { artistId: artist.id, aiEnabled: true, timezone: "America/Chicago" } });
  const alex = await client.bandMember.create({ data: { artistId: artist.id, name: "Alex Player", active: true } });
  const sam = await client.bandMember.create({ data: { artistId: artist.id, name: "Sam Player", active: true } });
  const show = await client.bandEvent.create({
    data: {
      artistId: artist.id, type: "gig", status: "confirmed", title: "Harbor Night",
      startsAt: new Date("2031-04-12T01:00:00.000Z"), timezone: "America/Chicago", currency: "USD"
    }
  });
  await client.eventParticipant.create({ data: { eventId: show.id, bandMemberId: alex.id, response: "available" } });
  await client.eventParticipant.create({ data: { eventId: show.id, bandMemberId: sam.id, response: "tentative" } });
  const audit = new auditMod.AuditService(prisma);
  const manager = new managerMod.ManagerService(prisma, audit, {
    get: (key) => key === "OPENAI_ENABLED" ? true : undefined,
    getOrThrow: () => { throw new Error("No provider permitted in this test"); }
  });
  const ask = (question) => manager.chat(artist.id, { message: question }, actor.email, actor.id, true);
  // Exercise both provider turns locally, without requiring credentials or network access.
  const create = t.mock.fn(async ({ tools }) => tools
    ? { output: [{ type: "function_call", name: "read_manager_snapshot", call_id: "test" }] }
    : { output_text: "{}" });
  manager.openAiClient = () => ({ responses: { create } });
  const lastRun = () => client.managerRun.findFirst({ where: { artistId: artist.id }, orderBy: { createdAt: "desc" } });

  // With no show named, nothing routes the question to records: the provider is asked.
  const open = (await ask("Who is available?")).message.content;
  assert.doesNotMatch(open, /Open Band profile/);
  const run = await lastRun();
  assert.equal(run.trace.recordedDesk.providerBypassed, false);
  assert.equal(run.trace.providerContext.attempted, true);
  assert.equal(create.mock.callCount(), 2);
  const snapshot = JSON.parse(create.mock.calls[1].arguments[0].input.at(-1).output);
  const { participants } = snapshot.events.find(({ id }) => id === show.id);
  assert.deepEqual(Object.fromEntries(participants.map(p => [p.bandMemberId, p.response])), {
    [alex.id]: "available", [sam.id]: "tentative"
  });

  // Naming the show is answered by the existing show-subject route, not by the recorded desk.
  const named = (await ask("Who is available for Harbor Night?")).message.content;
  assert.doesNotMatch(named, /Open Band profile/);
  assert.equal((await lastRun()).trace.recordedDesk.providerBypassed, false);
});
