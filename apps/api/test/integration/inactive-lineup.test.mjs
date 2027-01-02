import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import operationsMod from "../../dist/operations/operations.service.js";
import askMod from "../../dist/manager/ask-storyboard.service.js";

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

test("Ask Duder links availability, lineup and venue packages to the right Band profile step", async (t) => {
  const client = prismaMod.createPrismaClient();
  const suffix = randomUUID();
  const { id: artistId } = await client.artist.create({ data: { name: "Lanterns", slug: `ask-lineup-${suffix}` } });
  const actor = await client.operator.create({ data: { email: `ask-lineup-${suffix}@example.test` } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId } });
    await client.artist.delete({ where: { id: artistId } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  await client.artistMembership.create({ data: { artistId, operatorId: actor.id, role: "owner" } });
  const venue = await client.venue.create({ data: { artistId, name: "Cedar Room", city: "Tulsa" } });
  await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: "Summer nights" } });
  const prisma = { client };
  const ask = new askMod.AskStoryBoardService(prisma, new auditMod.AuditService(prisma), { answerRecordedQuestion: async () => null }, {}, {});
  const question = text => ask.ask(artistId, { id: actor.id, email: actor.email, devBypass: false }, text, now);
  async function check(step) {
    for (const text of ["Who is available?", "Who is available for our next show?", "Who’s in the lineup?", 'Package "Cedar Room"']) {
      const { answer, citations } = await question(text);
      assert.match(answer, step, `${text} — ${answer}`);
      assert.equal(citations[0]?.href, "/band#band-members");
      assert.doesNotMatch(answer, /add performers|Band context/i);
      if (text.startsWith("Package")) assert.match(answer, /Summer nights/);
    }
  }
  await check(/Open Band profile and add each person who plays/);
  await client.bandMember.createMany({ data: ["Alex", "Rory"].map(name => ({ artistId, name })) });
  await client.bandMember.updateMany({ where: { artistId }, data: { active: false } });
  await check(/Band profile.*Reactivate/);
  await client.bandMember.updateMany({ where: { artistId, name: "Alex" }, data: { active: true } });
  assert.doesNotMatch((await question("Who is available?")).answer, /add each person|Reactivate/);
});
