import "reflect-metadata";
import test from "node:test";
import process from "node:process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import managerMod from "../../dist/manager/manager.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

async function lineupDesk(t) {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const manager = new managerMod.ManagerService(prisma, new auditMod.AuditService(prisma), { get: () => false });
  const slug = `lineup-${randomUUID()}`;
  const { id: artistId } = await client.artist.create({ data: { name: "Example Band", slug } });
  const owner = await client.operator.create({ data: { email: `${slug}@example.test` } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId } });
    await client.artist.delete({ where: { id: artistId } });
    await client.operator.delete({ where: { id: owner.id } });
    await client.$disconnect();
  });
  await client.artistMembership.create({ data: { artistId, operatorId: owner.id, role: "owner" } });
  await client.bookingOpportunity.create({ data: { artistId, title: "Example Hall", stage: "target" } });
  await client.bandEvent.create({ data: {
    artistId, type: "gig", title: "Harbor Night", status: "confirmed",
    startsAt: new Date(Date.now() + 7 * 86_400_000), timezone: "America/Chicago"
  } });
  const ask = async (message) => (await manager.chat(artistId, { message }, owner.email, owner.id)).message.content;
  return { client, artistId, ask };
}

test("a venue package tells an empty band where to add people", async (t) => {
  const { ask } = await lineupDesk(t);
  const answer = await ask("Package Example Hall");
  assert.match(answer, /Example Hall/);
  assert.match(answer, /open Band profile and add each person who plays/i);
  assert.doesNotMatch(answer, /add .*lineup in Manager/i);
});

test("availability directs a band with nobody recorded to Band profile", async (t) => {
  const { ask } = await lineupDesk(t);
  for (const question of ["Who is available?", "So who is available?", "Who has not responded?"]) {
    await t.test(question, async () => {
      const answer = await ask(question);
      assert.match(answer, /open Band profile and add each person who plays/i);
      assert.doesNotMatch(answer, /Manager → Band context/i);
    });
  }
});

test("Manager directs an all-inactive band to reactivate people for availability, lineup and venue packages", async (t) => {
  const { client, artistId, ask } = await lineupDesk(t);
  await client.bandMember.createMany({ data: ["Alex", "Sam"].map((name) => ({ artistId, name, active: true })) });
  const changed = await client.bandMember.updateMany({ where: { artistId }, data: { active: false } });
  assert.equal(changed.count, 2);
  for (const question of ["Who is available?", "Who has not responded?", "Who is in the lineup?", "Can you tell me who’s in the lineup?", "Package Example Hall"]) {
    await t.test(question, async () => {
      const answer = await ask(question);
      assert.match(answer, /Band profile.*Reactivate/i);
      assert.doesNotMatch(answer, /add (?:the |your |real )*(?:performers|lineup|each person|people|members)/i);
    });
  }
});
