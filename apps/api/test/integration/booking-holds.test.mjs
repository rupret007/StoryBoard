import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bandToday, bookingCopyLintViolations, BOOKING_STAGE_STALE_MESSAGE } from "@storyboard/shared";
import { bookingRace } from "../helpers/booking-race.mjs";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, holdsMod, opportunitiesMod] = await Promise.all([
  load("lib/prisma.js"), load("audit/audit.service.js"), load("booking/booking-holds.service.js"), load("booking/booking-opportunities.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const holds = new holdsMod.BookingHoldsService(prisma);
const opportunities = new opportunitiesMod.BookingOpportunitiesService(prisma, new auditMod.AuditService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const today = bandToday(new Date(), "America/Chicago");
const day = (offset) => new Date(Date.parse(`${today}T00:00:00.000Z`) + offset * 86_400_000).toISOString().slice(0, 10);

async function band(label) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Stalemate", slug: `example-holds-${label}-${suffix}` } });
  created.artists.push(artist.id);
  const operator = await client.operator.create({ data: { email: `owner-${suffix}@example.com` } });
  created.operators.push(operator.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  return { artist, actor: { actorLabel: operator.email, actorOperatorId: operator.id } };
}

async function booking(ctx, title, stage = "conversation") {
  const venue = await client.venue.create({ data: { artistId: ctx.artist.id, name: `${title} Venue`, city: "Example City" } });
  return client.bookingOpportunity.create({ data: { artistId: ctx.artist.id, venueId: venue.id, title, stage } });
}

const holdTasks = (artistId, id) => client.task.findMany({ where: { artistId, sourceKey: { startsWith: `booking-hold:${id}:` } }, orderBy: { sourceKey: "asc" } });

test("holding a date moves the booking to hold with a last day and a task; other bands cannot touch it", async () => {
  const ctx = await band("a");
  const other = await band("b");
  const row = await booking(ctx, "Example Hall show");
  const artistId = ctx.artist.id;

  const placed = await holds.place(artistId, row.id, { date: day(30), expiresOn: day(7) }, ctx.actor);
  assert.deepEqual(placed.conflicts, []);
  const saved = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: row.id } });
  assert.equal(saved.stage, "hold");
  assert.equal(saved.targetDate.toISOString(), `${day(30)}T12:00:00.000Z`);
  assert.equal(saved.holdExpiresOn.toISOString().slice(0, 10), day(7));
  assert.deepEqual((await holdTasks(artistId, row.id)).map((task) => [task.sourceKey, task.status]), [[`booking-hold:${row.id}:${day(7)}`, "todo"]]);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: row.id, action: "booking.hold_placed" } }), 1);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: row.id, action: "booking.stage_changed" } }), 1);

  const list = await holds.list(artistId);
  assert.equal(list.timeZone, "America/Chicago");
  assert.deepEqual(list.holds.map((hold) => [hold.id, hold.date, hold.expiresOn, hold.state]), [[row.id, day(30), day(7), "active"]]);
  for (const hold of list.holds) assert.deepEqual(bookingCopyLintViolations(hold.nextStep), []);

  await assert.rejects(holds.place(other.artist.id, row.id, { date: day(30), expiresOn: day(7) }, other.actor), (error) => error.status === 404);
  await assert.rejects(holds.release(other.artist.id, row.id, other.actor), (error) => error.status === 404);
  assert.deepEqual((await holds.list(other.artist.id)).holds, []);
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: row.id } })).stage, "hold");
});

test("two bandmates saving a hold on the same booking get one save and one changed message", async () => {
  const ctx = await band("same-booking");
  const artistId = ctx.artist.id;
  const row = await booking(ctx, "Example Hall show");
  const { db, bandmate } = await bookingRace(client, artistId, created);
  const concurrent = new holdsMod.BookingHoldsService(db);
  const save = (actor, date) => concurrent.place(artistId, row.id, { date, expiresOn: day(7) }, actor);
  const results = await Promise.allSettled([
    save(ctx.actor, day(30)),
    save(bandmate, day(31))
  ]);
  const rejected = results.filter(result => result.status === "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.status, 409, rejected[0].reason.message);
  assert.equal(rejected[0].reason.message, BOOKING_STAGE_STALE_MESSAGE);
  const saved = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: row.id } });
  assert.equal(saved.stage, "hold");
  assert.equal(saved.targetDate.toISOString().slice(0, 10), results[0].status === "fulfilled" ? day(30) : day(31));
  assert.equal((await holdTasks(artistId, row.id)).length, 1);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: row.id, action: "booking.hold_placed" } }), 1);
});

for (const [field, changed] of [
  ["fee", { feeMinor: 79000 }],
  ["notes", { notes: "Bring full drums" }],
  ["date", { date: day(36) }]
]) {
  test(`two bandmates disagreeing on ${field} in Booked it get one save and one conflict`, async () => {
    const ctx = await band("booked-" + field);
    const artistId = ctx.artist.id;
    const row = await booking(ctx, "Example Hall show");
    const { db, bandmate } = await bookingRace(client, artistId, created);
    const service = new opportunitiesMod.BookingOpportunitiesService(db, new auditMod.AuditService(prisma));
    const terms = { date: day(30), feeMinor: 42500, currency: "USD", notes: "Acoustic set" };
    const inputs = [terms, { ...terms, ...changed }];
    const actors = [ctx.actor, bandmate];
    const book = (who, input) => service.booked(artistId, row.id, input, who.actorLabel, who.actorOperatorId);
    const results = await Promise.allSettled(actors.map((who, i) => book(who, inputs[i])));
    const winner = results.findIndex(result => result.status === "fulfilled");
    assert.notEqual(winner, -1);
    const loser = 1 - winner;
    assert.equal(results[loser].status, "rejected");
    assert.equal(results[loser].reason.status, 409);
    assert.match(results[loser].reason.message, /booking has changed/i);

    const saved = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: row.id }, include: { event: true } });
    assert.equal(saved.targetDate.toISOString().slice(0, 10), inputs[winner].date);
    assert.equal(saved.event.guaranteeMinor, inputs[winner].feeMinor);
    assert.equal(saved.event.productionNotes, inputs[winner].notes);
    assert.equal(saved.event.id, results[winner].value.event.id);
    // A bandmate retrying the same terms can safely recover the existing show.
    assert.equal((await book(actors[loser], inputs[winner])).event.id, saved.event.id);
    assert.equal(await client.bandEvent.count({ where: { artistId } }), 1);
    assert.equal(await client.task.count({ where: { artistId, opportunityId: row.id } }), 6);
    const audits = await client.auditEvent.findMany({ where: { artistId, action: "booking.booked" } });
    assert.deepEqual(audits.map(audit => audit.actorOperatorId), [actors[winner].actorOperatorId]);
  });
}

test("Booked it rejects a suffix of the winning notes and accepts the exact submission", async () => {
  const ctx = await band("booked-suffix");
  const artistId = ctx.artist.id;
  const row = await booking(ctx, "Example Hall show");
  const held = await client.bandEvent.create({ data: {
    artistId, opportunityId: row.id, title: row.title, type: "gig", status: "hold", productionNotes: "House PA"
  } });
  // Take the same band lock as Booked it so the longer submission always wins.
  const { db, bandmate } = await bookingRace(client, artistId, created,
    tx => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${artistId}))`);
  const service = new opportunitiesMod.BookingOpportunitiesService(db, new auditMod.AuditService(prisma));
  const terms = { date: day(30), feeMinor: 42500, notes: "Bring drums\nAcoustic set" };
  const book = (who, input) => service.booked(artistId, row.id, input, who.actorLabel, who.actorOperatorId);
  const [winner, shorter] = await Promise.allSettled([
    book(ctx.actor, terms), book(bandmate, { ...terms, notes: "Acoustic set" })
  ]);
  assert.equal(winner.status, "fulfilled", winner.reason?.message);
  assert.equal(shorter.status, "rejected");
  assert.equal(shorter.reason.status, 409);
  assert.match(shorter.reason.message, /booking has changed/i);
  assert.equal((await book(bandmate, terms)).event.id, held.id);
  const saved = await client.bandEvent.findUniqueOrThrow({ where: { id: held.id } });
  assert.equal(saved.productionNotes, `House PA\n${terms.notes}`);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "booking.booked" } }), 1);
});

test("shows, other holds and time off stop a hold until a person says hold anyway; nothing changes before that", async () => {
  const ctx = await band("c");
  const artistId = ctx.artist.id;
  await client.bandEvent.create({ data: { artistId, type: "gig", status: "confirmed", title: "Another show", startsAt: new Date(`${day(20)}T20:00:00.000Z`) } });
  const row = await booking(ctx, "Example Club show");

  await assert.rejects(holds.place(artistId, row.id, { date: day(20), expiresOn: day(5) }, ctx.actor), (error) => error.status === 409 && /^Conflicts on that date: Another show\./.test(error.message));
  const untouched = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: row.id } });
  assert.equal(untouched.stage, "conversation");
  assert.equal(untouched.holdExpiresOn, null);
  assert.equal((await holdTasks(artistId, row.id)).length, 0);

  const placed = await holds.place(artistId, row.id, { date: day(20), expiresOn: day(5), acknowledgeConflicts: true }, ctx.actor);
  assert.deepEqual(placed.conflicts.map((item) => item.kind), ["show"]);
  const audit = await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: row.id, action: "booking.hold_placed" } });
  assert.deepEqual(audit.metadata.acknowledgedConflicts, ["show"]);

  const member = await client.bandMember.create({ data: { artistId, name: "Example Drummer" } });
  await client.memberUnavailability.create({ data: { artistId, bandMemberId: member.id, startsOn: new Date(`${day(25)}T00:00:00.000Z`), endsOn: new Date(`${day(26)}T00:00:00.000Z`) } });
  const away = await booking(ctx, "Example Room show");
  await assert.rejects(holds.place(artistId, away.id, { date: day(25), expiresOn: day(5) }, ctx.actor), /Example Drummer away/);

  const offerSameDay = await booking(ctx, "Example Bar show", "offer");
  await client.bookingOpportunity.update({ where: { id: offerSameDay.id }, data: { targetDate: new Date(`${day(40)}T12:00:00.000Z`) } });
  const free = await booking(ctx, "Example Lounge show");
  const ok = await holds.place(artistId, free.id, { date: day(40), expiresOn: day(10) }, ctx.actor);
  assert.deepEqual(ok.conflicts.map((item) => item.kind), ["offer"], "another offer that day is shown, not blocking");

  const second = await booking(ctx, "Example Annex show");
  await assert.rejects(holds.place(artistId, second.id, { date: day(40), expiresOn: day(10) }, ctx.actor), /Example Lounge show \(On hold\)/, "two holds on one day need a person");
});

test("moving a hold replaces its task; bad last days, past dates and confirmed bookings are refused", async () => {
  const ctx = await band("d");
  const artistId = ctx.artist.id;
  const row = await booking(ctx, "Example Theater show");
  await holds.place(artistId, row.id, { date: day(30), expiresOn: day(7) }, ctx.actor);
  await holds.place(artistId, row.id, { date: day(31), expiresOn: day(14) }, ctx.actor);
  assert.deepEqual((await holdTasks(artistId, row.id)).map((task) => [task.sourceKey.split(":").pop(), task.status]), [[day(7), "done"], [day(14), "todo"]]);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: row.id, action: "booking.hold_updated" } }), 1);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: row.id, action: "booking.stage_changed" } }), 1, "moving a hold is not a stage change");

  await assert.rejects(holds.place(artistId, row.id, { date: day(30), expiresOn: day(-1) }, ctx.actor), /today or later/);
  await assert.rejects(holds.place(artistId, row.id, { date: day(90), expiresOn: day(61) }, ctx.actor), /at most 60 days/);
  await assert.rejects(holds.place(artistId, row.id, { date: day(-2), expiresOn: day(-2) }, ctx.actor), /today or later|already passed/);
  const confirmed = await booking(ctx, "Example Patio show", "confirmed");
  await assert.rejects(holds.place(artistId, confirmed.id, { date: day(30), expiresOn: day(7) }, ctx.actor), /already confirmed/);
  const closed = await booking(ctx, "Example Cellar show", "closed");
  await assert.rejects(holds.place(artistId, closed.id, { date: day(30), expiresOn: day(7) }, ctx.actor), /closed/);
});

test("expired and expiring holds come first; release and Booked it both end a hold", async () => {
  const ctx = await band("e");
  const artistId = ctx.artist.id;
  const soon = await booking(ctx, "Soon show");
  const later = await booking(ctx, "Later show");
  const gone = await booking(ctx, "Gone show");
  await holds.place(artistId, later.id, { date: day(50), expiresOn: day(20) }, ctx.actor);
  await holds.place(artistId, soon.id, { date: day(45), expiresOn: day(2) }, ctx.actor);
  await holds.place(artistId, gone.id, { date: day(44), expiresOn: day(1) }, ctx.actor);
  // Read the list two days later: "gone" has run out, "soon" ends today.
  const list = await holds.list(artistId, new Date(Date.now() + 2 * 86_400_000));
  assert.deepEqual(list.holds.map((hold) => [hold.title, hold.state]), [["Gone show", "expired"], ["Soon show", "expiring"], ["Later show", "active"]]);
  assert.match(list.holds[0].nextStep, /run out/);

  await holds.release(artistId, gone.id, ctx.actor);
  const released = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: gone.id } });
  assert.equal(released.stage, "offer");
  assert.equal(released.holdExpiresOn, null);
  assert.deepEqual((await holdTasks(artistId, gone.id)).map((task) => task.status), ["done"]);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: gone.id, action: "booking.hold_released" } }), 1);
  await assert.rejects(holds.release(artistId, gone.id, ctx.actor), /not on hold/);

  await opportunities.booked(artistId, soon.id, { date: day(45) }, ctx.actor.actorLabel, ctx.actor.actorOperatorId);
  const booked = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: soon.id } });
  assert.equal(booked.stage, "confirmed");
  assert.equal(booked.holdExpiresOn, null, "Booked it ends the hold");
  assert.deepEqual((await holdTasks(artistId, soon.id)).map((task) => task.status), ["done"]);
  assert.deepEqual((await holds.list(artistId)).holds.map((hold) => hold.title), ["Later show"]);
});

test("a hold stops blocking its night at midnight after its last day in the band's zone", async () => {
  const ctx = await band("expiry");
  const artistId = ctx.artist.id;
  const old = await booking(ctx, "Earlier hold");
  const next = await booking(ctx, "New hold");
  const nearby = await booking(ctx, "Adjacent hold");
  await client.artistBookingProfile.create({ data: { artistId, homeCity: "Home City" } });
  await client.venue.update({ where: { id: old.venueId }, data: { city: "Far City" } });
  const beforeMidnight = new Date("2026-11-02T05:59:59.999Z");
  const midnight = new Date("2026-11-02T06:00:00.000Z");
  const date = "2026-11-14";
  const nextHold = { date, expiresOn: "2026-11-07" };
  const adjacentHold = { ...nextHold, date: "2026-11-13" };

  await holds.place(artistId, old.id, { date, expiresOn: "2026-11-01" }, ctx.actor, beforeMidnight);
  await assert.rejects(holds.place(artistId, next.id, nextHold, ctx.actor, beforeMidnight), (error) => error.status === 409);
  await assert.rejects(holds.place(artistId, nearby.id, adjacentHold, ctx.actor, beforeMidnight), /Travel day/);

  const placed = await holds.place(artistId, next.id, nextHold, ctx.actor, midnight);
  assert.deepEqual(placed.conflicts, []);
  assert.deepEqual((await holds.place(artistId, nearby.id, adjacentHold, ctx.actor, midnight)).conflicts, []);
  const listed = (await holds.list(artistId, midnight)).holds;
  assert.equal(listed.find((hold) => hold.id === old.id).state, "expired");
  assert.deepEqual(listed.find((hold) => hold.id === next.id).conflicts, []);
});
