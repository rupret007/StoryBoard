import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import bookingMod from "../../dist/booking/booking-opportunities.service.js";
import operationsMod from "../../dist/operations/operations.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const BANDS = 5;
const ROUNDS = 30;
const start = "2031-05-10T01:00:00.000Z";

async function setup(t, count) {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const actor = await client.operator.create({ data: { email: `show-save-other-band-${suffix}@example.test` } });
  const artistIds = [];
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: { in: artistIds } } });
    await client.artist.deleteMany({ where: { id: { in: artistIds } } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  for (let band = 0; band < count; band++) {
    const artist = await client.artist.create({ data: { name: `Band ${band}`, slug: `show-save-other-band-${suffix}-${band}` } });
    artistIds.push(artist.id);
    await client.artistMembership.create({ data: { artistId: artist.id, operatorId: actor.id, role: "owner" } });
  }
  const audit = new auditMod.AuditService(prisma);
  const operations = new operationsMod.OperationsService(prisma, audit);
  return { client, actor, artistIds, operations, audit };
}

test("five bands saving their own shows at the same moment never refuse a save", async (t) => {
  const { client, actor, artistIds, operations } = await setup(t, BANDS);
  const shows = [];
  for (const [band, artistId] of artistIds.entries()) {
    const show = await operations.createEvent(artistId, {
      type: "gig", status: "hold", title: `Show ${band}`, startsAt: start, timezone: "America/Chicago", currency: "USD"
    }, actor.email, actor.id);
    shows.push({ artistId, id: show.id });
  }

  let saves = 0;
  const refusals = [];
  for (let round = 0; round < ROUNDS; round++) {
    // Every save moves the show between hold and confirmed on the same date, the
    // save that runs the date review.
    const status = round % 2 === 0 ? "confirmed" : "hold";
    const results = await Promise.allSettled(shows.map(({ artistId, id }) =>
      operations.patchEvent(artistId, id, { title: `Show renamed ${round}`, status }, actor.email, actor.id)));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") refusals.push(`round ${round} band ${index}: ${result.reason?.message}`);
      else saves++;
    }
  }

  assert.deepEqual(refusals, [], "a show save was refused because of another band's save");
  assert.equal(saves, BANDS * ROUNDS);
  // Every save is on the record once, and nothing but these saves was written.
  const history = await client.auditEvent.count({
    where: { artistId: { in: artistIds }, aggregateType: "BandEvent", action: "event.updated" }
  });
  assert.equal(history, saves);
  for (const { artistId, id } of shows) {
    const row = await client.bandEvent.findUniqueOrThrow({ where: { id } });
    assert.equal(row.title, `Show renamed ${ROUNDS - 1}`);
    assert.equal(row.artistId, artistId);
  }
});

const gig = { type: "gig", status: "confirmed", startsAt: start, timezone: "UTC", currency: "USD" };

// Commit a competing confirmation after the manual save checks the date, before its INSERT.
// Use a separate transaction and real PostgreSQL isolation, without relying on a timer.
async function raceManualSave({ client, actor, artistIds, audit }, confirm, conflict) {
  let confirmed = false;
  const manual = client.$extends({ query: { bandEvent: {
    async create({ args, query }) {
      if (!confirmed) {
        await confirm();
        confirmed = true;
      }
      return query(args);
    }
  } } });
  const service = new operationsMod.OperationsService({ client: manual }, audit);
  await assert.rejects(
    service.createEvent(artistIds[0], { ...gig, title: "Manual" }, actor.email, actor.id),
    (error) => error.getStatus?.() === 409 && error.message.includes(conflict)
  );
  assert.equal(confirmed, true);
  const where = { artistId: { in: artistIds } };
  assert.equal(await client.bandEvent.count({ where }), 1);
  assert.equal(await client.auditEvent.count({ where: { ...where, aggregateType: "BandEvent" } }), 1);
}

test("a manual save rechecks the date when Booking confirms the same night", async (t) => {
  const ctx = await setup(t, 1);
  const { client, actor, artistIds: [artistId], audit } = ctx;
  const booking = new bookingMod.BookingOpportunitiesService({ client }, audit);
  const opportunity = await client.bookingOpportunity.create({
    data: { artistId, stage: "target", title: "From Booking", targetDate: new Date(start) }
  });
  await raceManualSave(ctx, () => booking.updateStage(artistId, opportunity.id, {
    stage: "confirmed", expectedUpdatedAt: opportunity.updatedAt.toISOString()
  }, actor.email, actor.id), opportunity.title);
});

test("Booking can retry while a manual save still holds the same band's lock", async (t) => {
  const ctx = await setup(t, 1);
  const { client, actor, artistIds: [artistId], audit } = ctx;
  let attempts = 0;
  const bookingClient = client.$extends({ query: { bandEvent: {
    async create({ args, query }) {
      if (++attempts === 1) throw Object.assign(new Error("serialization abort"), { code: "P2034" });
      return query(args);
    }
  } } });
  const booking = new bookingMod.BookingOpportunitiesService({ client: bookingClient }, audit);
  const opportunity = await client.bookingOpportunity.create({
    data: { artistId, stage: "target", title: "Retried booking", targetDate: new Date(start) }
  });
  await raceManualSave(ctx, () => booking.updateStage(artistId, opportunity.id, {
    stage: "confirmed", expectedUpdatedAt: opportunity.updatedAt.toISOString()
  }, actor.email, actor.id), opportunity.title);
  assert.equal(attempts, 2);
});

test("bands sharing a musician cannot confirm the same night without acknowledgment", async (t) => {
  const ctx = await setup(t, 2);
  const { client, actor, artistIds, operations } = ctx;
  await client.bandMember.createMany({
    data: artistIds.map((artistId) => ({ artistId, name: "Shared musician", linkedOperatorId: actor.id }))
  });
  await raceManualSave(ctx, () => operations.createEvent(artistIds[1], {
    ...gig, title: "Other band's show"
  }, actor.email, actor.id), "Busy (other band)");
});

const facts = { attendance: 84, grossRevenueMinor: 42000, postShowNotes: "Good room", relationshipOutcome: null };

// Two bands each have a gig that is over. The competing write commits after this save has read
// the show and before it writes, so PostgreSQL has to abort this save every time.
async function raceAfterShowSave(t, compete) {
  const { client, actor, artistIds, audit } = await setup(t, 2);
  const shows = [];
  for (const [band, artistId] of artistIds.entries()) {
    shows.push(await client.bandEvent.create({ data: {
      ...gig, artistId, title: `Past show ${band}`, startsAt: new Date("2026-01-10T01:00:00.000Z")
    } }));
  }
  let attempts = 0;
  const racing = client.$extends({ query: { bandEvent: {
    async updateMany({ args, query }) {
      if (++attempts === 1) await compete({ client, own: shows[0], other: shows[1] });
      return query(args);
    }
  } } });
  const service = new operationsMod.OperationsService({ client: racing }, audit);
  const save = () => service.recordAfterShow(artistIds[0], shows[0].id, {
    ...facts, expectedUpdatedAt: shows[0].updatedAt.toISOString()
  }, actor.email, actor.id);
  const stored = () => client.bandEvent.findUniqueOrThrow({ where: { id: shows[0].id } });
  const history = () => client.auditEvent.count({ where: { artistId: artistIds[0], action: "event.after_show_recorded" } });
  return { save, stored, history, attempts: () => attempts };
}

test("after-show facts are saved once when another band saves its show at the same moment", async (t) => {
  const race = await raceAfterShowSave(t, ({ client, other }) => client.$transaction(async (tx) => {
    await tx.bandEvent.findMany({ select: { id: true, attendance: true } });
    await tx.bandEvent.update({ where: { id: other.id }, data: { status: "completed" } });
  }, { isolationLevel: "Serializable" }));
  await race.save();
  assert.equal(race.attempts(), 2, "the first attempt was aborted, so this test proves the replay");
  assert.equal((await race.stored()).attendance, facts.attendance);
  assert.equal(await race.history(), 1);
});

test("after-show facts still refuse to overwrite a bandmate's change made at the same moment", async (t) => {
  const race = await raceAfterShowSave(t, ({ client, own }) => client.bandEvent.update({
    where: { id: own.id }, data: { attendance: 12 }
  }));
  await assert.rejects(race.save(), (error) =>
    error.getStatus?.() === 409 && /changed since you opened them/.test(error.message));
  assert.equal((await race.stored()).attendance, 12);
  assert.equal(await race.history(), 0);
});
