import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bandToday } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, holdsMod, conflictsMod] = await Promise.all([load("lib/prisma.js"), load("booking/booking-holds.service.js"), load("booking/opportunity-conflicts.js")]);
const client = prismaMod.createPrismaClient();
const holds = new holdsMod.BookingHoldsService({ client });
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const today = bandToday(new Date(), "America/Chicago");
const day = (offset) => new Date(Date.parse(`${today}T00:00:00.000Z`) + offset * 86_400_000).toISOString().slice(0, 10);

async function band(homeCity) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `travel-${suffix}` } });
  created.artists.push(artist.id);
  const operator = await client.operator.create({ data: { email: `owner-${suffix}@example.com` } });
  created.operators.push(operator.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  if (homeCity !== undefined) await client.artistBookingProfile.create({ data: { artistId: artist.id, homeCity } });
  return { id: artist.id, actor: { actorLabel: operator.email, actorOperatorId: operator.id } };
}
async function booking(ctx, city, stage = "conversation", targetDate = null) {
  const venue = await client.venue.create({ data: { artistId: ctx.id, name: `${city} Room`, city } });
  return client.bookingOpportunity.create({ data: { artistId: ctx.id, venueId: venue.id, title: `${city} show`, stage, targetDate } });
}

test("holding an out-of-town night next to another out-of-town city warns, and hold anyway still works", async () => {
  const ctx = await band("Home City");
  await booking(ctx, "Far City", "hold", new Date(`${day(30)}T12:00:00.000Z`));
  const next = await booking(ctx, "Other City");
  await assert.rejects(holds.place(ctx.id, next.id, { date: day(31), expiresOn: day(7) }, ctx.actor), /Travel day: show in Far City the night before/);
  const placed = await holds.place(ctx.id, next.id, { date: day(31), expiresOn: day(7), acknowledgeConflicts: true }, ctx.actor);
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: placed.id ?? next.id } })).stage, "hold");
});

test("home nights, the same city, two nights apart, or no home city never warn", async () => {
  const ctx = await band("Home City");
  await booking(ctx, "Far City", "hold", new Date(`${day(40)}T12:00:00.000Z`));
  const home = await booking(ctx, "home city");
  const same = await booking(ctx, "Far City");
  const apart = await booking(ctx, "Other City");
  const conflicts = await conflictsMod.opportunityDatesConflicts(client, ctx.id, [
    { date: day(41), excludeOpportunityId: home.id }, { date: day(39), excludeOpportunityId: same.id }, { date: day(42), excludeOpportunityId: apart.id }
  ]);
  assert.deepEqual(conflicts, [[], [], []]);
  const noHome = await band(undefined);
  await booking(noHome, "Far City", "hold", new Date(`${day(40)}T12:00:00.000Z`));
  const near = await booking(noHome, "Other City");
  assert.deepEqual(await conflictsMod.opportunityDateConflicts(client, noHome.id, { date: day(41), excludeOpportunityId: near.id }), []);
});
