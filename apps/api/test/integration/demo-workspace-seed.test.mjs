import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

const databaseUrl = requireTestDatabaseUrl();
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const id = (prefix) => `${prefix}${randomBytes(6).toString("hex")}`;

function run(email, ...args) {
  return execFileSync("node", ["scripts/seed-demo.mjs", ...args], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, DATABASE_URL: databaseUrl, NODE_ENV: "test", SEED_OPERATOR_EMAIL: email }
  });
}

test("demo seed creates an isolated fictional workspace and reset removes only that workspace", async () => {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const now = new Date();
  const operatorId = id("demo-op-");
  const email = `${operatorId}@example.com`;
  const bystanderId = id("demo-by-");
  const count = async (table, artistId) =>
    Number((await client.query(`SELECT count(*) FROM "${table}" WHERE "artistId" = $1`, [artistId])).rows[0].count);
  try {
    await client.query(`DELETE FROM "AuditEvent" WHERE "artistId" IN (SELECT id FROM "Artist" WHERE slug = 'demo-band' AND id LIKE 'demo-band-%')`);
    await client.query(`DELETE FROM "Artist" WHERE slug = 'demo-band' AND id LIKE 'demo-band-%'`);
    await client.query(`INSERT INTO "Operator" ("id","email","name","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5)`,
      [operatorId, email, "Demo Test Operator", now, now]);
    await client.query(`INSERT INTO "Artist" ("id","name","slug","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5)`,
      [bystanderId, "Bystander Test Band", bystanderId, now, now]);
    await client.query(`INSERT INTO "Venue" ("id","artistId","name","city","createdAt","updatedAt") VALUES ($1,$2,$3,$4,$5,$6)`,
      [id("v-"), bystanderId, "Bystander Hall", "Example City", now, now]);

    assert.match(run(email), /Created Demo Band/);
    const { rows: [demo] } = await client.query(`SELECT id, name FROM "Artist" WHERE slug = 'demo-band'`);
    assert.equal(demo.name, "Demo Band");
    assert.ok(await count("Venue", demo.id) >= 10);
    assert.ok(await count("BookingProspect", demo.id) >= 10);
    assert.ok(await count("BookingOpportunity", demo.id) >= 1);
    assert.equal(await count("DocumentTemplate", demo.id) >= 2, true);
    const { rows: [settings] } = await client.query(
      `SELECT enabled, "killSwitchEngaged", "autonomyLevel" FROM "BookingAgentSettings" WHERE "artistId" = $1`, [demo.id]);
    assert.deepEqual(settings, { enabled: false, killSwitchEngaged: true, autonomyLevel: "draft_only" });
    assert.equal(await count("BookingAgentAction", demo.id), 0);
    const { rows: contacts } = await client.query(`SELECT email FROM "Contact" WHERE "artistId" = $1`, [demo.id]);
    assert.ok(contacts.every(({ email: address }) => !address || /@example\.(com|org)$/.test(address)));
    const { rows: [membership] } = await client.query(
      `SELECT role FROM "ArtistMembership" WHERE "artistId" = $1 AND "operatorId" = $2`, [demo.id, operatorId]);
    assert.equal(membership.role, "viewer");

    assert.match(run(email), /already exists/);
    assert.match(run(email, "--reset"), /Removed Demo Band/);
    assert.equal((await client.query(`SELECT 1 FROM "Artist" WHERE slug = 'demo-band'`)).rowCount, 0);
    assert.equal(await count("Venue", demo.id), 0);
    assert.equal(await count("Venue", bystanderId), 1);
    assert.match(run(email, "--reset"), /already absent/);
  } finally {
    await client.query(`DELETE FROM "AuditEvent" WHERE "artistId" IN (SELECT id FROM "Artist" WHERE slug = 'demo-band' AND id LIKE 'demo-band-%')`);
    await client.query(`DELETE FROM "Artist" WHERE slug = 'demo-band' AND id LIKE 'demo-band-%'`);
    await client.query(`DELETE FROM "AuditEvent" WHERE "artistId" = $1`, [bystanderId]);
    await client.query(`DELETE FROM "Artist" WHERE id = $1`, [bystanderId]);
    await client.query(`DELETE FROM "Operator" WHERE id = $1`, [operatorId]);
    await client.end();
  }
});
