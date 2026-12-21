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
const [prismaMod, boardMod, controllerMod, membershipMod] = await Promise.all([
  load("lib/prisma.js"),
  load("booking/weekend-board.service.js"),
  load("booking/weekend-board.controller.js"),
  load("auth/membership.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const { OfferCoachService } = await load("booking/offer-coach.service.js");
const service = new boardMod.WeekendBoardService(prisma, new OfferCoachService(prisma, {}));
const controller = new controllerMod.WeekendBoardController(service, new membershipMod.MembershipService(prisma));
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

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-weekend-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const viewer = await client.operator.create({ data: { email: `viewer-${randomUUID().slice(0, 8)}@example.com`, name: "Example viewer" } });
  created.operators.push(viewer.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: viewer.id, role: "viewer" } });
  return { artistId: artist.id, viewer };
}

const member = (artistId, name, active = true) => client.bandMember.create({ data: { artistId, name, active, email: `${name.toLowerCase()}@example.com` } });

test("nights show this band's gigs, held dates and members away, in the band's time zone", async () => {
  const { artistId } = await band("main");
  const other = await band("other");
  const venue = await client.venue.create({ data: { artistId, name: "Example Hall", city: "Example City" } });
  const booked = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: "Example Hall show", stage: "confirmed", targetDate: new Date("2026-12-04T00:00:00Z") } });
  // 8 PM Friday in Chicago is Saturday 02:00 UTC: still Friday's gig.
  const gig = await client.bandEvent.create({ data: { artistId, type: "gig", title: "Example Hall", status: "confirmed", startsAt: new Date("2026-12-05T02:00:00Z"), venueId: venue.id, opportunityId: booked.id } });
  await client.bandEvent.create({ data: { artistId, type: "gig", title: "Cancelled show", status: "cancelled", startsAt: new Date("2026-12-12T02:00:00Z") } });
  await client.bandEvent.create({ data: { artistId, type: "rehearsal", title: "Practice", startsAt: new Date("2026-12-12T02:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId, title: "Example Room show", stage: "hold", targetDate: new Date("2026-12-05T00:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId, title: "Example Bar show", stage: "conversation", targetDate: new Date("2026-12-11T00:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId, title: "Lost show", stage: "closed", targetDate: new Date("2026-12-12T00:00:00Z") } });
  const sam = await member(artistId, "Sam");
  const alex = await member(artistId, "Alex");
  const gone = await member(artistId, "Pat", false);
  await client.memberUnavailability.create({ data: { artistId, bandMemberId: sam.id, startsOn: new Date("2026-12-05T00:00:00Z"), endsOn: new Date("2026-12-06T00:00:00Z"), note: "private reason" } });
  await client.memberUnavailability.create({ data: { artistId, bandMemberId: gone.id, startsOn: new Date("2026-12-11T00:00:00Z"), endsOn: new Date("2026-12-11T00:00:00Z") } });
  // Alex is away every Saturday.
  await client.memberUnavailabilityRule.create({ data: { artistId, bandMemberId: alex.id, frequency: "weekly", weekday: 6, startsOn: new Date("2026-12-10T00:00:00Z"), untilOn: new Date("2026-12-31T00:00:00Z"), note: "private reason" } });
  await client.bandEvent.create({ data: { artistId: other.artistId, type: "gig", title: "Other band show", startsAt: new Date("2026-12-12T02:00:00Z") } });
  await client.bookingOpportunity.create({ data: { artistId: other.artistId, title: "Other band hold", stage: "hold", targetDate: new Date("2026-12-11T00:00:00Z") } });

  const board = await service.board(artistId, 3, now);
  assert.equal(board.timezone, "America/Chicago");
  assert.equal(board.from, "2026-12-04");
  assert.equal(board.to, "2026-12-19");
  const nights = board.weekends.flatMap((weekend) => weekend.nights);
  assert.deepEqual(nights.map((night) => [night.date, night.state, night.away, night.conflict]), [
    ["2026-12-04", "booked", [], false],
    ["2026-12-05", "held", ["Sam"], true],
    ["2026-12-11", "open", [], false],
    ["2026-12-12", "away", ["Alex"], false],
    ["2026-12-18", "open", [], false],
    ["2026-12-19", "away", ["Alex"], false]
  ]);
  assert.deepEqual(nights[0].gigs.map((row) => [row.eventId, row.venueName]), [[gig.id, "Example Hall"]]);
  assert.equal(nights[0].holds.length, 0, "the booking behind the gig is not listed twice");
  assert.deepEqual(nights[2].talks.map((row) => row.title), ["Example Bar show"]);
  assert.deepEqual(board.counts, { open: 2, booked: 1, held: 1, offer_pending: 0, away: 2, conflicts: 1 });
  const json = JSON.stringify(board);
  assert.doesNotMatch(json, /@|private reason|Other band|Pat|Cancelled|Practice|Lost show/, "no contacts, notes, other bands, inactive members or dead rows");
});

test("any band role reads it; the query is strict; another band's header is refused", async () => {
  const ctx = await band("roles");
  const other = await band("roles-other");
  const view = await controller.board({ weeks: "1" }, ctx.viewer, {}, ctx.artistId);
  assert.equal(view.weeks, 1);
  assert.ok(view.weekends.flatMap((weekend) => weekend.nights).length >= 1);
  await assert.rejects(controller.board({ weeks: "13" }, ctx.viewer, {}, ctx.artistId), (error) => status(error) === 400);
  await assert.rejects(controller.board({ weeks: "2", artistId: other.artistId }, ctx.viewer, {}, ctx.artistId), (error) => status(error) === 400);
  await assert.rejects(controller.board({}, ctx.viewer, {}, other.artistId), (error) => [403, 404].includes(status(error)));
  assert.equal(await client.auditEvent.count({ where: { artistId: ctx.artistId } }), 0, "reading writes nothing");
});
