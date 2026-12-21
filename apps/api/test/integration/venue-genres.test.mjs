import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, venuesMod, controllerMod, membershipMod, rolesMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("venues/venues.service.js"),
  load("venues/venues.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const venues = new venuesMod.VenuesService(prisma, new auditMod.AuditService(prisma));
const controller = new controllerMod.VenuesController(venues, null, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});
const status = (error) => error?.getStatus?.();
const req = {};

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-genres-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  return { artistId: artist.id, member: await operator(artist.id, "member"), viewer: await operator(artist.id, "viewer") };
}

test("a venue starts with no genres; members set them normalized; viewers and other bands cannot", async () => {
  const ctx = await band("main");
  const other = await band("other");
  const venue = await controller.create({ name: "Example Hall", city: "Example City", genres: ["Rock", " punk ", "rock"] }, ctx.member, req, ctx.artistId);
  assert.deepEqual(venue.genres, ["rock", "punk"]);
  const plain = await client.venue.create({ data: { artistId: ctx.artistId, name: "Example Room", city: "Example City" } });
  assert.deepEqual(plain.genres, [], "existing and new rows default to none");

  const updated = await controller.update(plain.id, { genres: ["Indie", "Alt  Country"] }, ctx.member, req, ctx.artistId);
  assert.deepEqual(updated.genres, ["indie", "alt country"]);
  const cleared = await controller.update(plain.id, { genres: [] }, ctx.member, req, ctx.artistId);
  assert.deepEqual(cleared.genres, []);
  const untouched = await controller.update(venue.id, { capacity: 200 }, ctx.member, req, ctx.artistId);
  assert.deepEqual(untouched.genres, ["rock", "punk"], "a patch without genres leaves them alone");

  await assert.rejects(controller.update(venue.id, { genres: Array.from({ length: 11 }, (_, i) => `g${i}`) }, ctx.member, req, ctx.artistId), (error) => status(error) === 400);
  await assert.rejects(controller.update(venue.id, { genres: "rock" }, ctx.member, req, ctx.artistId), (error) => status(error) === 400);
  await assert.rejects(controller.update(venue.id, { genres: ["jazz"] }, ctx.viewer, req, ctx.artistId), (error) => status(error) === 403);
  await assert.rejects(controller.update(venue.id, { genres: ["jazz"] }, other.member, req, other.artistId), (error) => status(error) === 404);
  assert.deepEqual((await client.venue.findUniqueOrThrow({ where: { id: venue.id } })).genres, ["rock", "punk"]);
  const audit = await client.auditEvent.findFirst({ where: { artistId: ctx.artistId, action: "venue.updated", aggregateId: plain.id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(audit.metadata.genres, ["indie", "alt country"], "the change is audited");
});
