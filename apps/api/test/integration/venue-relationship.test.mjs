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
const [prismaMod, auditMod, serviceMod, controllerMod, membershipMod, rolesMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("venues/venue-relationship.service.js"),
  load("venues/venue-relationship.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const service = new serviceMod.VenueRelationshipService(prisma, audit);
const controller = new controllerMod.VenueRelationshipController(service, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const DAY = 86_400_000;
const day = (date) => date.toISOString().slice(0, 10);
// Dates sent to the API are the band's calendar dates (the service checks "not in the future" in the band zone).
const ZONE = "America/Chicago";
const bandDay = (date) => bandToday(date, ZONE);
const status = (error) => error?.getStatus?.();
const req = {};

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-rel-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const owner = await operator(artist.id, "owner");
  const venue = await client.venue.create({ data: { artistId: artist.id, name: `Example Hall ${label}`, city: "Example City" } });
  const contact = await client.contact.create({ data: { artistId: artist.id, venueId: venue.id, fullName: "Example Booker", role: "Booker", email: `booker-${label}@example.com` } });
  return { artist, owner, venue, contact };
}

async function show(ctx, title, startsAt, patch = {}) {
  return client.bandEvent.create({
    data: { artistId: ctx.artist.id, venueId: ctx.venue.id, title, type: "gig", status: "confirmed", startsAt, timezone: "America/Chicago", ...patch }
  });
}

test("history merges notes and shows, outcomes are once per show, and dates and kinds are checked", async () => {
  const ctx = await band("history");
  const artistId = ctx.artist.id;
  const member = await operator(artistId, "member");
  const now = new Date();
  const played = await show(ctx, "Example Night", new Date(now.getTime() - 10 * DAY), { relationshipOutcome: "Good room" });
  const upcoming = await show(ctx, "Example Return", new Date(now.getTime() + 20 * DAY));
  await show(ctx, "Example Cancelled", new Date(now.getTime() - 30 * DAY), { status: "cancelled" });

  let detail = await controller.detail(ctx.venue.id, member, req, artistId);
  assert.equal(detail.lastContactedOn, null);
  assert.equal(detail.summary.showsPlayed, 1, "a cancelled show is not counted as played");
  assert.deepEqual(detail.showsNeedingOutcome.map((row) => row.id), [played.id]);
  assert.deepEqual(detail.timeline.map((row) => row.kind), ["upcoming_show", "show"]);
  assert.match(detail.timeline[1].text, /Example Night: Good room/);
  assert.deepEqual(detail.contacts.map((row) => Object.keys(row).sort()), [["fullName", "id", "role"]], "only names, never contact details");

  const callOn = bandDay(new Date(now.getTime() - 3 * DAY));
  detail = await controller.addTouch(ctx.venue.id, { kind: "call", occurredOn: callOn, summary: "Talked about spring" }, member, req, artistId);
  assert.equal(detail.lastContactedOn, callOn);
  detail = await controller.addTouch(ctx.venue.id, { kind: "note", occurredOn: bandDay(now), summary: "Load-in is round back" }, member, req, artistId);
  assert.equal(detail.lastContactedOn, callOn, "a note is not contact");

  await assert.rejects(controller.addTouch(ctx.venue.id, { kind: "note", occurredOn: bandDay(new Date(now.getTime() + 3 * DAY)), summary: "Future" }, member, req, artistId),
    (error) => status(error) === 400);
  await assert.rejects(controller.addTouch(ctx.venue.id, { kind: "note", occurredOn: callOn, summary: "x", wouldRebook: "yes" }, member, req, artistId),
    (error) => status(error) === 400);
  await assert.rejects(controller.addTouch(ctx.venue.id, { kind: "show_outcome", occurredOn: callOn, summary: "x", eventId: played.id }, member, req, artistId),
    (error) => status(error) === 400, "an outcome needs the rebook answer");
  await assert.rejects(controller.addTouch(ctx.venue.id, { kind: "show_outcome", occurredOn: callOn, summary: "x", eventId: upcoming.id, wouldRebook: "yes" }, member, req, artistId),
    (error) => status(error) === 400, "an upcoming show has no outcome yet");

  const outcome = { kind: "show_outcome", occurredOn: bandDay(played.startsAt), summary: "Full room, paid on time", eventId: played.id, paidAsAgreed: true, wouldRebook: "yes" };
  detail = await controller.addTouch(ctx.venue.id, outcome, member, req, artistId);
  assert.deepEqual(detail.showsNeedingOutcome, []);
  assert.deepEqual(detail.summary, { showsPlayed: 1, paidAsAgreed: 1, notPaidAsAgreed: 0, latestRebook: "yes" });
  await assert.rejects(controller.addTouch(ctx.venue.id, outcome, member, req, artistId), (error) => status(error) === 409);

  const audits = await client.auditEvent.findMany({ where: { artistId, action: "venue.touch_added" } });
  assert.equal(audits.length, 3);
  assert.equal(JSON.stringify(audits).includes("Talked about spring"), false, "audits carry no note text");
});

test("tier and our person: members set them, viewers cannot, and only this venue's contacts qualify", async () => {
  const ctx = await band("tier");
  const other = await band("tier-other");
  const artistId = ctx.artist.id;
  const viewer = await operator(artistId, "viewer");
  const member = await operator(artistId, "member");
  const elsewhere = await client.venue.create({ data: { artistId, name: "Example Other Room", city: "Example City" } });
  const elsewhereContact = await client.contact.create({ data: { artistId, venueId: elsewhere.id, fullName: "Example Other Booker" } });

  await assert.rejects(controller.update(ctx.venue.id, { tier: "warm" }, viewer, req, artistId), (error) => status(error) === 403);
  await assert.rejects(controller.update(ctx.venue.id, {}, member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.update(ctx.venue.id, { primaryContactId: elsewhereContact.id }, member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.update(ctx.venue.id, { primaryContactId: other.contact.id }, member, req, artistId), (error) => status(error) === 400);

  let detail = await controller.update(ctx.venue.id, { tier: "warm", primaryContactId: ctx.contact.id }, member, req, artistId);
  assert.equal(detail.venue.relationshipTier, "warm");
  assert.equal(detail.venue.primaryContactId, ctx.contact.id);
  detail = await controller.update(ctx.venue.id, { tier: null }, member, req, artistId);
  assert.equal(detail.venue.relationshipTier, null);
  assert.equal(detail.venue.primaryContactId, ctx.contact.id, "clearing the tier leaves our person");

  await client.contact.delete({ where: { id: ctx.contact.id } });
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: ctx.venue.id } })).primaryContactId, null, "deleting the contact clears our person");
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: other.venue.id } })).relationshipTier, null);
});

test("another band's venue, contacts, shows and notes stay out of reach", async () => {
  const ctx = await band("iso");
  const other = await band("iso-other");
  const otherShow = await show(other, "Example Other Show", new Date(Date.now() - 5 * DAY));
  await client.venueTouch.create({ data: { artistId: other.artist.id, venueId: other.venue.id, kind: "note", occurredOn: new Date(), summary: "Other band note" } });

  await assert.rejects(controller.detail(other.venue.id, ctx.owner, req, ctx.artist.id), (error) => status(error) === 404);
  await assert.rejects(controller.update(other.venue.id, { tier: "cold" }, ctx.owner, req, ctx.artist.id), (error) => status(error) === 404);
  await assert.rejects(controller.addTouch(other.venue.id, { kind: "note", occurredOn: bandDay(new Date()), summary: "x" }, ctx.owner, req, ctx.artist.id),
    (error) => status(error) === 404);
  await assert.rejects(controller.detail(ctx.venue.id, ctx.owner, req, other.artist.id), (error) => status(error) === 403);
  await assert.rejects(controller.addTouch(ctx.venue.id, {
    kind: "show_outcome", occurredOn: bandDay(otherShow.startsAt), summary: "x", eventId: otherShow.id, wouldRebook: "no"
  }, ctx.owner, req, ctx.artist.id), (error) => status(error) === 400);

  const mine = await controller.detail(ctx.venue.id, ctx.owner, req, ctx.artist.id);
  assert.deepEqual(mine.timeline, []);
  assert.equal(JSON.stringify(mine).includes("Other band"), false);
  assert.equal(await client.venueTouch.count({ where: { artistId: ctx.artist.id } }), 0);
});
