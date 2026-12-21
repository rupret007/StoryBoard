import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { createPrismaClient } from "../../dist/lib/prisma.js";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const client = createPrismaClient();
after(() => client.$disconnect());

async function columnDefault(table, column) {
  const [row] = await client.$queryRaw`
    SELECT column_default AS "columnDefault", is_nullable AS "isNullable"
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = ${table}
      AND column_name = ${column}
  `;
  assert.ok(row, `${table}.${column} must exist`);
  return row;
}

test("database integration: SocialMediaAsset.updatedAt has no leftover insert default", async (t) => {
  const artistId = randomUUID();
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId } });
    await client.artist.deleteMany({ where: { id: artistId } });
  });
  await client.artist.create({
    data: { id: artistId, slug: `example-asset-${artistId.slice(0, 8)}`, name: "Example Band" }
  });

  const updatedAt = await columnDefault("SocialMediaAsset", "updatedAt");
  assert.equal(updatedAt.isNullable, "NO");
  assert.equal(updatedAt.columnDefault, null, "Prisma @updatedAt must not keep a CURRENT_TIMESTAMP insert default");

  const createdAt = await columnDefault("SocialMediaAsset", "createdAt");
  assert.ok(createdAt.columnDefault, "createdAt still uses now() so the catalog query is looking at this table");

  const created = await client.socialMediaAsset.create({
    data: {
      artistId,
      filename: "poster.jpg",
      mimeType: "image/jpeg",
      publicUrl: "https://example.test/poster.jpg",
      kind: "photo"
    }
  });
  assert.ok(created.updatedAt instanceof Date);
  assert.ok(created.createdAt instanceof Date);

  await assert.rejects(
    () => client.$executeRaw`
      INSERT INTO "SocialMediaAsset" (
        id, "artistId", filename, "mimeType", "publicUrl", kind
      ) VALUES (
        ${randomUUID()}, ${artistId}, 'raw.jpg', 'image/jpeg', 'https://example.test/raw.jpg', 'photo'
      )
    `,
    /null value in column "updatedAt"/i
  );

  const before = created.updatedAt;
  await new Promise((resolve) => setTimeout(resolve, 5));
  const updated = await client.socialMediaAsset.update({
    where: { id: created.id },
    data: { filename: "poster-v2.jpg" }
  });
  assert.equal(updated.filename, "poster-v2.jpg");
  assert.ok(updated.updatedAt.getTime() >= before.getTime());
});
