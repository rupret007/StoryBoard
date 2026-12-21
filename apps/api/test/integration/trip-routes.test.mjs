import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, serviceMod, controllerMod, membershipMod] = await Promise.all([
  load("lib/prisma.js"),
  load("booking/trip-routes.service.js"),
  load("booking/trip-routes.controller.js"),
  load("auth/membership.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const service = new serviceMod.TripRoutesService(prisma);
const controller = new controllerMod.TripRoutesController(service, new membershipMod.MembershipService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

// Friday Dec 4, 2026, noon in Chicago.
const now = new Date("2026-12-04T18:00:00.000Z");
const status = (error) => error?.getStatus?.();
const AUSTIN = { lat: 30.2672, lng: -97.7431 };

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-trip-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const viewer = await client.operator.create({ data: { email: `viewer-${randomUUID().slice(0, 8)}@example.com` } });
  created.operators.push(viewer.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: viewer.id, role: "viewer" } });
  return { artistId: artist.id, viewer };
}

test("open nights around a confirmed gig and a held booking get this band's nearby venues; busy and away nights are skipped", async () => {
  const { artistId, viewer } = await band("main");
  const other = await band("other");
  const hall = await client.venue.create({ data: { artistId, name: "Example Hall", city: "Austin", region: "TX", ...AUSTIN } });
  const near = await client.venue.create({ data: { artistId, name: "Example Room", city: "Round Rock", region: "TX", lat: 30.5083, lng: -97.6789, fitScore: 75 } });
  const sameCity = await client.venue.create({ data: { artistId, name: "Example Bar", city: "Austin", region: "TX" } });
  await client.venue.create({ data: { artistId, name: "Example Far Club", city: "Dallas", region: "TX", lat: 32.7767, lng: -96.797 } });
  await client.venue.create({ data: { artistId, name: "Example Closed Door", city: "Austin", region: "TX", doNotContact: true } });
  const talking = await client.venue.create({ data: { artistId, name: "Example Talking Room", city: "Austin", region: "TX" } });
  await client.bookingOpportunity.create({ data: { artistId, venueId: talking.id, title: "Talks", stage: "conversation" } });
  await client.venue.create({ data: { artistId: other.artistId, name: "Other Band Room", city: "Austin", region: "TX", ...AUSTIN } });

  // Saturday Dec 12, 8 PM Chicago.
  const confirmed = await client.bookingOpportunity.create({ data: { artistId, venueId: hall.id, title: "Example Hall show", stage: "confirmed", targetDate: new Date("2026-12-12T00:00:00Z") } });
  await client.bandEvent.create({ data: { artistId, type: "gig", title: "Example Hall show", status: "confirmed", startsAt: new Date("2026-12-13T02:00:00Z"), venueId: hall.id, opportunityId: confirmed.id } });
  // Something else already on Sunday Dec 13.
  await client.bandEvent.create({ data: { artistId, type: "gig", title: "Brunch set", status: "confirmed", startsAt: new Date("2026-12-13T18:00:00Z") } });
  const sam = await client.bandMember.create({ data: { artistId, name: "Sam" } });
  await client.memberUnavailability.create({ data: { artistId, bandMemberId: sam.id, startsOn: new Date("2026-12-14T00:00:00Z"), endsOn: new Date("2026-12-14T00:00:00Z"), note: "Private reason" } });
  // A held booking later in the month, and one beyond the horizon.
  const holdRoom = await client.venue.create({ data: { artistId, name: "Example Hold Room", city: "San Antonio", region: "TX", lat: 29.4241, lng: -98.4936 } });
  await client.bookingOpportunity.create({ data: { artistId, venueId: holdRoom.id, title: "Example Room hold", stage: "hold", targetDate: new Date("2026-12-26T00:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId, venueId: hall.id, title: "Far future", stage: "hold", targetDate: new Date("2027-08-01T00:00:00Z") } });

  const trips = await service.list(artistId, now);
  assert.equal(trips.generatedFor, "2026-12-04");
  assert.deepEqual(trips.routes.map((route) => [route.anchorId.split(":")[0], route.kind, route.date, route.title]), [
    ["event", "confirmed", "2026-12-12", "Example Hall show"],
    ["booking", "held", "2026-12-26", "Example Room hold"]
  ], "one anchor per show, the gig wins over its own booking, beyond 120 days is left out");
  const first = trips.routes[0];
  assert.deepEqual(first.openNights.map((night) => night.date), ["2026-12-10", "2026-12-11"]);
  assert.deepEqual(first.skipped.map((night) => [night.date, night.reason]), [["2026-12-13", "Already booked or held"], ["2026-12-14", "Sam away"]]);
  const friday = first.openNights[1];
  assert.deepEqual(friday.venues.map((row) => row.venueId), [near.id, sameCity.id], "nearby first, same city last; far, DNC, in-progress and other bands left out");
  assert.match(friday.venues[0].reason, /miles from Example Hall; your rating 75\/100/);
  const second = trips.routes[1];
  assert.ok(second.openNights.length > 0);
  assert.ok(second.openNights.every((night) => night.venues.every((row) => row.venueId !== holdRoom.id)), "the held venue is not suggested for its own trip");
  assert.ok(!friday.venues.some((row) => row.venueId === holdRoom.id), "a venue with a hold is in progress, so it is not pitched");

  const text = JSON.stringify(trips);
  assert.equal(text.includes("Other Band Room") || text.includes("Private reason") || text.includes("@example.com"), false, "no other bands, notes or contacts");
  assert.deepEqual(bookingCopyLintViolations(text), []);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "ideas only");
  assert.equal(await client.task.count({ where: { artistId } }), 0, "ideas only");

  const viaController = await controller.list(viewer, {}, artistId);
  assert.ok(Array.isArray(viaController.routes), "any band role can read");
  await assert.rejects(controller.list(viewer, {}, other.artistId), (error) => [403, 404].includes(status(error)));
});

test("venues on the band's opt-out list are never suggested, and a show past midnight blocks both nights", async () => {
  const { artistId } = await band("optout");
  const hall = await client.venue.create({ data: { artistId, name: "Example Hall", city: "Austin", region: "TX", ...AUSTIN } });
  const nearby = async (name, email) => {
    const row = await client.venue.create({ data: { artistId, name, city: "Round Rock", region: "TX", lat: 30.5083, lng: -97.6789, fitScore: 70 } });
    await client.contact.create({ data: { artistId, venueId: row.id, fullName: `${name} booker`, email } });
    return row;
  };
  await nearby("Example Exact", "exact@example-exact.test");
  await nearby("Example Mixed", "Mixed.Booker@Example-Mixed.TEST");
  await nearby("Example Domain", "talent@shows.example-domain.test");
  const open = await nearby("Example Open", "open@example-open.test");
  await client.bookingOptOut.createMany({ data: [
    { artistId, kind: "email", value: "exact@example-exact.test", source: "manual" },
    { artistId, kind: "email", value: "mixed.booker@example-mixed.test", source: "manual" },
    { artistId, kind: "domain", value: "example-domain.test", source: "manual" }
  ] });
  const confirmed = await client.bookingOpportunity.create({ data: { artistId, venueId: hall.id, title: "Example Hall show", stage: "confirmed", targetDate: new Date("2026-12-12T00:00:00Z") } });
  await client.bandEvent.create({ data: { artistId, type: "gig", title: "Example Hall show", status: "confirmed", startsAt: new Date("2026-12-13T02:00:00Z"), venueId: hall.id, opportunityId: confirmed.id } });
  // 10 PM Sunday Dec 13 to 1 AM Monday Dec 14, Chicago.
  await client.bandEvent.create({ data: { artistId, type: "gig", title: "Late set", status: "confirmed", startsAt: new Date("2026-12-14T04:00:00Z"), endsAt: new Date("2026-12-14T07:00:00Z") } });

  const trips = await service.list(artistId, now);
  const [route] = trips.routes;
  assert.deepEqual(route.openNights.map((night) => night.date), ["2026-12-10", "2026-12-11"]);
  assert.deepEqual(route.skipped.map((night) => [night.date, night.reason]), [["2026-12-13", "Already booked or held"], ["2026-12-14", "Already booked or held"]]);
  for (const night of route.openNights) assert.deepEqual(night.venues.map((row) => row.venueId), [open.id], "exact, mixed-case and domain opt-outs are left out");
  const text = JSON.stringify(trips);
  for (const hidden of ["Example Exact", "Example Mixed", "Example Domain", "example-"]) assert.equal(text.includes(hidden), false);
});
