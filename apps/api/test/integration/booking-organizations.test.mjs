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
const [prismaMod, auditMod, orgsMod, controllerMod, membershipMod, rolesMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("venues/booking-organizations.service.js"),
  load("venues/booking-organizations.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const service = new orgsMod.BookingOrganizationsService(prisma, new auditMod.AuditService(prisma));
const controller = new controllerMod.BookingOrganizationsController(service, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const status = (error) => error?.getStatus?.();

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com`, name: `Example ${role}` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: row.name };
}

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-orgs-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  return { artistId: artist.id, member: await operator(artist.id, "member"), viewer: await operator(artist.id, "viewer") };
}

test("members group this band's rooms under a promoter; viewers read; counts come from real rows", async () => {
  const ctx = await band("main");
  const { artistId } = ctx;
  const hall = await client.venue.create({ data: { artistId, name: "Example Hall", city: "Example City" } });
  const room = await client.venue.create({ data: { artistId, name: "Example Room", city: "Example City", doNotContact: true } });
  const bar = await client.venue.create({ data: { artistId, name: "Example Bar", city: "Other City" } });
  await client.contact.create({ data: { artistId, venueId: hall.id, fullName: "Casey Booker", email: "casey@example.com" } });
  await client.bandEvent.create({ data: { artistId, type: "gig", status: "completed", title: "Played", startsAt: new Date(Date.now() - 20 * 86_400_000), venueId: hall.id } });
  await client.bandEvent.create({ data: { artistId, type: "gig", status: "confirmed", title: "Ahead", startsAt: new Date(Date.now() + 20 * 86_400_000), venueId: room.id } });
  await client.bandEvent.create({ data: { artistId, type: "gig", status: "cancelled", title: "Off", startsAt: new Date(Date.now() - 5 * 86_400_000), venueId: hall.id } });
  await client.bookingOpportunity.create({ data: { artistId, venueId: hall.id, title: "Hold", stage: "hold" } });

  await assert.rejects(controller.create({ name: "Example Presents" }, ctx.viewer, {}, artistId), (error) => status(error) === 403, "viewers cannot write");
  const org = await controller.create({ name: " Example Presents ", kind: "promoter" }, ctx.member, {}, artistId);
  await assert.rejects(controller.create({ name: "Example Presents" }, ctx.member, {}, artistId), (error) => status(error) === 409);
  const set = await controller.setVenues(org.id, { venueIds: [hall.id, room.id] }, ctx.member, {}, artistId);
  assert.deepEqual([set.added, set.removed, set.moved], [2, 0, 0]);

  const [view] = await controller.list(ctx.viewer, {}, artistId);
  assert.equal(view.name, "Example Presents");
  assert.deepEqual(view.venues.map((venue) => venue.name), ["Example Hall", "Example Room"]);
  assert.deepEqual(view.summary, { venueCount: 2, showsPlayed: 1, showsAhead: 1, openBookings: 1, doNotContact: 1 });
  assert.doesNotMatch(JSON.stringify(view), /@|Casey/, "no contacts in the list");

  // Moving a room to another group, and dropping one, are explicit.
  const fest = await controller.create({ name: "Example Fest", kind: "festival" }, ctx.member, {}, artistId);
  const moved = await controller.setVenues(fest.id, { venueIds: [room.id, bar.id] }, ctx.member, {}, artistId);
  assert.deepEqual([moved.added, moved.removed, moved.moved], [2, 0, 1]);
  const dropped = await controller.setVenues(org.id, { venueIds: [] }, ctx.member, {}, artistId);
  assert.deepEqual([dropped.added, dropped.removed], [0, 1]);
  const venues = await client.venue.findMany({ where: { artistId }, select: { name: true, organizationId: true }, orderBy: { name: "asc" } });
  assert.deepEqual(venues.map((venue) => [venue.name, venue.organizationId]), [["Example Bar", fest.id], ["Example Hall", null], ["Example Room", fest.id]]);

  await controller.update(org.id, { name: "Example Presents OKC", notes: "Books Thursdays" }, ctx.member, {}, artistId);
  await assert.rejects(controller.update(org.id, { name: "Example Fest" }, ctx.member, {}, artistId), (error) => status(error) === 409);
  await assert.rejects(controller.update(org.id, {}, ctx.member, {}, artistId), (error) => status(error) === 400);
  const audits = await client.auditEvent.findMany({ where: { artistId, aggregateType: "BookingOrganization" }, select: { action: true, metadata: true } });
  assert.ok(audits.length >= 6);
  assert.doesNotMatch(JSON.stringify(audits), /Thursdays|Example Presents|@/, "audit keeps ids, kinds and counts");
});

test("another band's organization is 404 and its venues cannot be linked", async () => {
  const ctx = await band("iso");
  const other = await band("iso-other");
  const mine = await controller.create({ name: "Example Presents" }, ctx.member, {}, ctx.artistId);
  const theirs = await controller.create({ name: "Example Presents" }, other.member, {}, other.artistId);
  const myVenue = await client.venue.create({ data: { artistId: ctx.artistId, name: "Mine", city: "Example City" } });
  const theirVenue = await client.venue.create({ data: { artistId: other.artistId, name: "Theirs", city: "Example City" } });
  await assert.rejects(controller.setVenues(theirs.id, { venueIds: [myVenue.id] }, ctx.member, {}, ctx.artistId), (error) => status(error) === 404);
  await assert.rejects(controller.update(theirs.id, { name: "Taken" }, ctx.member, {}, ctx.artistId), (error) => status(error) === 404);
  await assert.rejects(controller.setVenues(mine.id, { venueIds: [myVenue.id, theirVenue.id] }, ctx.member, {}, ctx.artistId), (error) => status(error) === 400);
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: myVenue.id } })).organizationId, null, "a refused change changes nothing");
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: theirVenue.id } })).organizationId, null);
  await assert.rejects(controller.setVenues(mine.id, { venueIds: [myVenue.id, myVenue.id] }, ctx.member, {}, ctx.artistId), (error) => status(error) === 400);
  assert.deepEqual((await controller.list(other.viewer, {}, other.artistId)).map((row) => row.id), [theirs.id]);
  await assert.rejects(controller.list(ctx.viewer, {}, other.artistId), (error) => [403, 404].includes(status(error)));
});
