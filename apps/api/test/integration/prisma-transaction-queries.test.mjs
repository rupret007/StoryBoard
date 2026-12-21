import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import prismaModule from "../../dist/lib/prisma.js";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

test("Prisma loads sibling relations on one transaction without overlapping pg queries", async () => {
  process.env.DATABASE_URL = requireTestDatabaseUrl();
  const client = prismaModule.createPrismaClient();
  const slug = `transaction-queries-${randomUUID()}`;
  const include = { opportunities: true, deals: true, bandMembers: true };
  const warnings = [];
  const recordWarning = (warning) => {
    if (warning.name === "DeprecationWarning" && warning.message.includes("client is already executing a query")) {
      warnings.push(warning.message);
    }
  };

  process.on("warning", recordWarning);
  try {
    const artist = await client.$transaction(async (tx) => {
      const created = await tx.artist.create({
        data: {
          name: "Example Band",
          slug,
          opportunities: { create: { title: "Example Booking" } },
          deals: { create: { title: "Example Deal" } },
          bandMembers: { create: { name: "Example Member" } }
        }
      });
      return tx.artist.findUniqueOrThrow({ where: { id: created.id }, include });
    });

    assert.deepEqual(artist.opportunities.map(({ title }) => title), ["Example Booking"]);
    assert.deepEqual(artist.deals.map(({ title }) => title), ["Example Deal"]);
    assert.deepEqual(artist.bandMembers.map(({ name }) => name), ["Example Member"]);
    assert.equal(await client.artist.count({ where: { slug } }), 1);

    await assert.rejects(
      client.$transaction(async (tx) => {
        await tx.artist.update({ where: { id: artist.id }, data: { name: "Uncommitted Name" } });
        await tx.artist.findUniqueOrThrow({ where: { id: artist.id }, include });
        await tx.artist.create({ data: { name: "Duplicate Example Band", slug } });
      }),
      { code: "P2002" }
    );
    assert.equal((await client.artist.findUniqueOrThrow({ where: { slug } })).name, "Example Band");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(warnings, []);
  } finally {
    process.off("warning", recordWarning);
    try {
      const doomed = (await client.artist.findMany({ where: { slug }, select: { id: true } })).map(({ id }) => id);
      await client.auditEvent.deleteMany({ where: { artistId: { in: doomed } } });
      await client.artist.deleteMany({ where: { slug } });
    } finally {
      await client.$disconnect();
    }
  }
});
