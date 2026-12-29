import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import operationsMod from "../../dist/operations/operations.service.js";
import managerMod from "../../dist/manager/manager.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const DAY_MS = 24 * 60 * 60 * 1000;

test("Shows, the day-of view and Duder all name a job the band can finish now", async (t) => {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `next-job-${suffix}` } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: artist.id } });
    await client.artist.delete({ where: { id: artist.id } });
    await client.$disconnect();
  });
  const artistId = artist.id;
  // Duder reads the real clock, so the show is dated from it.
  const now = new Date();
  const startsAt = new Date(now.getTime() + 15 * DAY_MS);
  const dueAt = new Date(now.getTime() + 7 * DAY_MS);
  const member = await client.bandMember.create({ data: { artistId, name: "Alex Player" } });
  const contact = await client.contact.create({ data: { artistId, fullName: "Robin Vale" } });
  const song = await client.song.create({ data: { artistId, title: "Paper Boats", durationSeconds: 240 } });
  const setlist = await client.setlist.create({ data: { artistId, name: "Friday set", items: { create: [{ songId: song.id, sortOrder: 0 }] } } });
  const event = await client.bandEvent.create({
    data: {
      artistId, type: "gig", status: "confirmed", title: "Harbor Night", startsAt, timezone: "America/Chicago", currency: "USD",
      locationName: "Example Hall", loadInAt: startsAt, setAt: startsAt, contactId: contact.id, setlistId: setlist.id, productionNotes: "Two amps",
      participants: { create: [{ bandMemberId: member.id, response: "available" }] }
    }
  });
  const deal = await client.dealOffer.create({ data: { artistId, eventId: event.id, title: "Hall deal", status: "accepted", offerAmountMinor: 40000 } });
  await client.agreement.create({ data: { artistId, dealOfferId: deal.id, version: 1, status: "signed", title: "Agreement", renderedText: "Made-up terms", signedAt: now } });
  const job = (title) => client.task.create({ data: { artistId, eventId: event.id, title, ownerLabel: "Show advance", status: "todo", dueAt } });
  const agreement = await job("Confirm agreement");
  const venue = await job("Confirm venue");
  await client.taskDependency.create({ data: { artistId, taskId: agreement.id, prerequisiteTaskId: venue.id } });

  const audit = new auditMod.AuditService(prisma);
  const operations = new operationsMod.OperationsService(prisma, audit);
  const manager = new managerMod.ManagerService(prisma, audit, { get: () => false }, {});
  const views = {
    one: await operations.eventReadiness(artistId, event.id, now),
    list: (await operations.eventReadinessList(artistId, 90, now))[0],
    dayOf: (await operations.eventDayOf(artistId, event.id, now)).readiness,
    duder: (await manager.facts(artistId)).events.find((row) => row.id === event.id)?.readiness
  };
  for (const [label, readiness] of Object.entries(views)) {
    assert.deepEqual(readiness?.gaps, [], label);
    assert.match(readiness.nextAction, /^Finish “Confirm venue”\. It is due /, label);
    assert.equal(readiness.nextTaskId, venue.id, label);
  }
});
