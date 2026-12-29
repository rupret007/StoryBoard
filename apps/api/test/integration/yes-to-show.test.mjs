import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import approvalsMod from "../../dist/approvals/approvals.service.js";
import campaignsMod from "../../dist/booking/booking-campaigns.service.js";
import replayMod from "../../dist/lib/aborted-serialization.js";
import serviceMod from "../../dist/booking/booking-opportunities.service.js";
import controllerMod from "../../dist/booking/booking-opportunities.controller.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

async function setup(t) {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID();
  const { id: artistId } = await client.artist.create({ data: { name: "Example Band", slug: "yes-" + suffix } });
  const actor = await client.operator.create({ data: { email: suffix + "@example.test" } });
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId } });
    await client.bookingCampaign.deleteMany({ where: { artistId } });
    await client.artist.delete({ where: { id: artistId } });
    await client.operator.delete({ where: { id: actor.id } });
    await client.$disconnect();
  });
  await client.artistMembership.create({ data: { artistId, operatorId: actor.id, role: "owner" } });
  const audit = new auditMod.AuditService(prisma);
  const outbound = [];
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, {
    resolveForArtist() { outbound.push("provider"); }
  }, { enqueueApprovalNotify() { outbound.push("notification"); } });
  const service = new serviceMod.BookingOpportunitiesService(prisma, audit, approvals);
  const controller = new controllerMod.BookingOpportunitiesController(service,
    { resolveArtistId: () => artistId }, { assertCanMutateWorkflow: (id, band) => assert.deepEqual([id, band], [actor.id, artistId]) });
  const campaign = await client.bookingCampaign.create({ data: {
    artistId, name: "Spring", subjectTemplate: "Open dates", bodyTemplate: "Any June dates?"
  } });
  const prospect = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", status: "qualified", name: "June Hall", city: "Chicago"
  } });
  const pitch = await client.bookingCampaignRecipient.create({ data: {
    campaignId: campaign.id, prospectId: prospect.id, status: "replied", followUpDueAt: new Date()
  } });
  const yesTo = (pitchId, body) => controller.confirmPitch(campaign.id, pitchId, body, actor, {});
  const yes = (body) => yesTo(pitch.id, body);
  const details = { localStart: "2041-06-15T21:30", timezone: "America/Chicago" };
  return { client, artistId, campaign, prospect, pitch, yes, yesTo, details, prisma, audit, approvals, outbound, service, actor };
}

test("a venue yes confirms one local show and one draft kit even when tapped twice", async (t) => {
  const { client, artistId, campaign, prospect, pitch, yes, details, prisma, audit, approvals, outbound } = await setup(t);
  await assert.rejects(yes({ timezone: details.timezone }), /date and time/i);
  await assert.rejects(yes({ localStart: details.localStart }), /time zone/i);
  await assert.rejects(yes({ ...details, localStart: "2041-03-10T02:30" }), { status: 400 });
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
  assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: pitch.id } })).status, "replied");

  await client.bookingProspect.update({ where: { id: prospect.id }, data: { name: "" } });
  await assert.rejects(yes(details), /venue name and city/i);
  await client.bookingProspect.update({ where: { id: prospect.id }, data: { name: prospect.name } });
  assert.equal(await client.venue.count({ where: { artistId } }), 0);
  const [first, simultaneous] = await Promise.all([yes(details), yes(details)]);
  assert.deepEqual(simultaneous, first);
  const auditCount = await client.auditEvent.count({ where: { artistId } });
  assert.deepEqual(await yes(details), first);
  assert.equal(await client.auditEvent.count({ where: { artistId } }), auditCount);
  const shows = await client.bandEvent.findMany({ where: { artistId }, include: { venue: true } });
  assert.equal(shows.length, 1);
  const [show] = shows;
  assert.equal(first.eventId, show.id);
  const campaigns = new campaignsMod.BookingCampaignsService(prisma, audit, {}, approvals);
  const [row] = (await campaigns.get(artistId, campaign.id)).recipients;
  assert.equal(row.opportunity.event.id, show.id);
  assert.equal(row.opportunity.targetDate.toISOString().slice(0, 10), "2041-06-15");
  assert.equal(await client.venue.count({ where: { artistId } }), 1);
  assert.equal(show.status, "confirmed");
  assert.equal(show.venue.name, prospect.name);
  assert.equal(show.venue.city, prospect.city);
  assert.equal(show.startsAt.toISOString(), "2041-06-16T02:30:00.000Z");
  assert.equal(show.timezone, details.timezone);
  assert.equal(show.endsAt, null);
  const saved = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: pitch.id } });
  assert.equal(saved.status, "booked");
  assert.equal(saved.followUpDueAt, null);
  assert.equal(saved.opportunityId, show.opportunityId);
  const reviews = await client.approvalRequest.findMany({ where: { artistId, actionType: "show_promotion_review" } });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].eventId, show.id);
  assert.equal(reviews[0].status, "pending");
  assert.equal(reviews[0].payload.kit.showOn, "2041-06-15");
  assert.equal(reviews[0].payload.kit.steps.length, 4);
  assert.equal(await client.task.count({ where: { artistId, eventId: show.id, ownerLabel: "Promotion" } }), 4);
  const history = await client.auditEvent.findMany({ where: { artistId } });
  const transition = history.find(row => row.aggregateId === pitch.id && row.action === "booking_campaign_recipient.booked");
  assert.equal(transition.metadata.from, "replied");
  assert.equal(transition.metadata.to, "booked");
  assert.equal(transition.metadata.eventId, show.id);
  assert.ok(history.some(row => row.action === "promotion.draft_prepared" && row.aggregateId === show.id));
  assert.deepEqual(outbound, []);
});

const location = { region: "IL", country: "US" };

for (const [description, variation, savedPlace = location] of [
  ["by name and city", {}],
  ["despite case and surrounding spaces", { name: "june hall ", city: " CHICAGO" }],
  // The Venues page asks only for a name and city, so this is the usual saved room.
  ["when Venues saved only its name and city", {}, {}],
  ["when the saved state is blank text", {}, { region: " ", country: "" }],
  ["when the saved room has no state", {}, { country: "US" }],
  ["when the pitch has no country", { country: null }],
  ["when neither has more than a city", { region: null, country: null }, {}],
  ["when the state and country are written out", {}, { region: "Illinois", country: "USA" }]
]) {
  test(`confirming an unlinked pitch reuses the band's saved venue ${description}`, async (t) => {
    const { client, artistId, prospect, yes, details } = await setup(t);
    const other = await setup(t);
    const room = { name: prospect.name, city: prospect.city, ...savedPlace };
    await client.bookingProspect.update({ where: { id: prospect.id }, data: { ...location, ...variation } });
    await client.venue.create({ data: { artistId: other.artistId, ...room } });
    const venue = await client.venue.create({ data: { artistId, ...room } });

    const { eventId } = await yes(details);

    assert.equal(await client.venue.count({ where: { artistId } }), 1);
    const show = await client.bandEvent.findUniqueOrThrow({ where: { id: eventId } });
    assert.equal(show.venueId, venue.id);
    assert.equal(show.status, "confirmed");
  });
}

test("two pitches confirmed together for different nights share one venue and keep separate bookings", async (t) => {
  const { client, artistId, campaign, prospect, yes, yesTo, details } = await setup(t);
  await client.bookingProspect.update({ where: { id: prospect.id }, data: location });
  const second = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", status: "qualified", name: prospect.name, city: prospect.city, ...location
  } });
  const pitch = await client.bookingCampaignRecipient.create({ data: {
    campaignId: campaign.id, prospectId: second.id, status: "replied"
  } });

  const [firstShow, secondShow] = await Promise.all([
    yes(details),
    yesTo(pitch.id, { ...details, localStart: "2041-06-22T21:30" })
  ]);

  const venues = await client.venue.findMany({ where: { artistId } });
  assert.equal(venues.length, 1);
  assert.notEqual(firstShow.eventId, secondShow.eventId);
  for (const [id, show] of [[prospect.id, firstShow], [second.id, secondShow]]) {
    const linked = await client.bookingProspect.findUniqueOrThrow({
      where: { id }, include: { opportunity: { include: { event: true } } }
    });
    assert.equal(linked.venueId, venues[0].id);
    assert.equal(linked.opportunity.venueId, venues[0].id);
    assert.equal(linked.opportunity.event.id, show.eventId);
    assert.equal(linked.opportunity.event.venueId, venues[0].id);
    assert.equal(linked.opportunity.event.status, "confirmed");
  }
});

for (const [description, pitched, saved] of [
  ["in another state", location, [{ ...location, region: "MO" }]],
  ["in another country", location, [{ ...location, country: "CA" }]],
  ["in another state with no country", { region: "IL" }, [{ region: "MO" }]],
  ["with multiple exact matches", location, [location, location]],
  ["with multiple possible matches", location, [{}, { country: "US" }]]
]) {
  test(`a same-name venue ${description} is not reused`, async (t) => {
    const { client, artistId, prospect, yes, details } = await setup(t);
    await client.bookingProspect.update({ where: { id: prospect.id }, data: pitched });
    const room = { artistId, name: prospect.name, city: prospect.city };
    const existing = await client.venue.createManyAndReturn({ data: saved.map(place => ({ ...room, ...place })) });

    const { eventId } = await yes(details);

    assert.equal(await client.venue.count({ where: { artistId } }), saved.length + 1);
    const show = await client.bandEvent.findUniqueOrThrow({ where: { id: eventId }, include: { venue: true } });
    assert.ok(existing.every(venue => venue.id !== show.venueId));
    assert.equal(show.venue.region, pitched.region ?? null);
    assert.equal(show.venue.country, pitched.country ?? null);
    const linked = await client.bookingProspect.findUniqueOrThrow({ where: { id: prospect.id }, include: { opportunity: true } });
    assert.equal(linked.venueId, show.venueId);
    assert.equal(linked.opportunity.venueId, show.venueId);
  });
}

test("a saved room with no state is not reused for a pitch in a second state", async (t) => {
  const { client, artistId, campaign, prospect, yes, yesTo, details } = await setup(t);
  await client.bookingProspect.update({ where: { id: prospect.id }, data: location });
  const venue = await client.venue.create({ data: { artistId, name: prospect.name, city: prospect.city } });
  const second = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", status: "qualified", name: prospect.name, city: prospect.city, region: "MO", country: "US"
  } });
  const pitch = await client.bookingCampaignRecipient.create({ data: {
    campaignId: campaign.id, prospectId: second.id, status: "replied"
  } });

  await yes(details);
  await yesTo(pitch.id, { ...details, localStart: "2041-06-22T21:30" });

  const [first, other] = await Promise.all([prospect.id, second.id].map(id =>
    client.bookingProspect.findUniqueOrThrow({ where: { id }, include: { venue: true } })));
  assert.equal(first.venueId, venue.id);
  assert.notEqual(other.venueId, venue.id);
  assert.equal(other.venue.region, "MO");
});

test("a room saved with its full address is chosen over one that only shares the name and city", async (t) => {
  const { client, artistId, prospect, yes, details } = await setup(t);
  await client.bookingProspect.update({ where: { id: prospect.id }, data: location });
  const room = { artistId, name: prospect.name, city: prospect.city };
  await client.venue.create({ data: room });
  const full = await client.venue.create({ data: { ...room, ...location } });

  const { eventId } = await yes(details);

  assert.equal(await client.venue.count({ where: { artistId } }), 2);
  assert.equal((await client.bandEvent.findUniqueOrThrow({ where: { id: eventId } })).venueId, full.id);
});

test("confirming a linked pitch keeps the venue and hold without guessing a guarantee", async (t) => {
  const { client, artistId, pitch, yes, details } = await setup(t);
  const venue = await client.venue.create({ data: { artistId, name: "June Hall", city: "Chicago" } });
  const opportunity = await client.bookingOpportunity.create({ data: {
    artistId, venueId: venue.id, title: "June Hall", stage: "hold", proposedFeeMinor: 50000
  } });
  const hold = await client.bandEvent.create({ data: {
    artistId, opportunityId: opportunity.id, title: opportunity.title, type: "gig", status: "hold", venueId: venue.id
  } });
  await client.bookingCampaignRecipient.update({ where: { id: pitch.id }, data: { opportunityId: opportunity.id } });
  const { eventId } = await yes(details);
  assert.equal(eventId, hold.id);
  const show = await client.bandEvent.findUniqueOrThrow({ where: { id: eventId } });
  assert.equal(show.venueId, venue.id);
  assert.equal(show.guaranteeMinor, null);
  assert.equal(show.status, "confirmed");
  await assert.rejects(yes({ ...details, localStart: "2041-06-16T21:30" }), { status: 409 });
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 1);
});

// Bands that share nothing still meet on PostgreSQL's page-level predicate locks. A refusal then
// tells the manager that the booking changed when nobody touched it, and saves nothing.
const BANDS = 5;
const ROUNDS = 12;
const localStart = (round) => `2041-07-${String(round + 1).padStart(2, "0")}T21:30`;

async function refusedAcrossBands(bands, prepare, confirm) {
  const refusals = [];
  for (let round = 0; round < ROUNDS; round++) {
    const ready = await Promise.all(bands.map((band) => prepare(band, round)));
    const results = await Promise.allSettled(bands.map((band, index) => confirm(band, ready[index], round)));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") refusals.push(`round ${round} band ${index}: ${result.reason?.message}`);
    }
  }
  return refusals;
}

async function assertOneShowAndKitEach({ client, artistId }) {
  assert.equal(await client.bandEvent.count({ where: { artistId, status: "confirmed" } }), ROUNDS);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "booking.booked" } }), ROUNDS);
  assert.equal(await client.approvalRequest.count({ where: { artistId, actionType: "show_promotion_review" } }), ROUNDS);
}

test("a venue yes is never refused because other bands save at the same moment", async (t) => {
  const bands = [];
  for (let i = 0; i < BANDS; i++) bands.push(await setup(t));
  const refusals = await refusedAcrossBands(bands, async ({ client, artistId, campaign }, round) => {
    const prospect = await client.bookingProspect.create({ data: {
      artistId, kind: "venue", status: "qualified", name: `Room ${round}`, city: "Chicago"
    } });
    return client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id, status: "replied" } });
  }, ({ yesTo }, pitch, round) => yesTo(pitch.id, { localStart: localStart(round), timezone: "America/Chicago" }));
  assert.deepEqual(refusals, []);
  for (const band of bands) {
    await assertOneShowAndKitEach(band);
    assert.equal(await band.client.bookingCampaignRecipient.count({ where: { campaignId: band.campaign.id, status: "booked" } }), ROUNDS);
  }
});

test("Booked in the pipeline is never refused because other bands save at the same moment", async (t) => {
  const bands = [];
  for (let i = 0; i < BANDS; i++) bands.push(await setup(t));
  const refusals = await refusedAcrossBands(bands, async ({ client, artistId }, round) => {
    const venue = await client.venue.create({ data: { artistId, name: `Room ${round}`, city: "Chicago" } });
    return client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: venue.name, stage: "hold" } });
  }, ({ service, artistId, actor }, { id }, round) =>
    service.booked(artistId, id, { date: `${localStart(round)}:00.000Z` }, actor.email, actor.id));
  assert.deepEqual(refusals, []);
  for (const band of bands) await assertOneShowAndKitEach(band);
});

test("a save that PostgreSQL picks to end a deadlock runs again instead of failing", async (t) => {
  const [a, b] = [await setup(t), await setup(t)];
  const bothWrote = Promise.withResolvers();
  let first = 0;
  const cross = (own, other, name) => {
    let attempts = 0;
    return replayMod.saveShowOnce(own.client, own.artistId, async (tx) => {
      const rename = (artistId) => tx.artist.update({ where: { id: artistId }, data: { name } });
      attempts++;
      await rename(own.artistId);
      if (attempts === 1) {
        if (++first === 2) bothWrote.resolve();
        await bothWrote.promise;
      }
      await rename(other.artistId);
      return attempts;
    });
  };
  const attempts = await Promise.all([cross(a, b, "First"), cross(b, a, "Second")]);
  assert.ok(Math.max(...attempts) > 1, "one save lost the deadlock and ran again");
});

test("a deadlock at the show table lock replays the queued save", async (t) => {
  const { client, artistId } = await setup(t);
  const bothLocked = Promise.withResolvers();
  let attempts = 0;
  const writers = {
    $transaction: (work, options) => client.$transaction(async (tx) => {
      // Both writers can hold ROW EXCLUSIVE, but neither can upgrade while the
      // other holds it. PostgreSQL must abort one at queueBehindShowWriters.
      await tx.$executeRaw`LOCK TABLE "BandEvent" IN ROW EXCLUSIVE MODE`;
      if (++attempts === 2) bothLocked.resolve();
      await bothLocked.promise;
      return work(tx);
    }, options)
  };
  const save = () => replayMod.saveShowOnce(writers, artistId, async () => "saved", { queueFrom: 1 });
  assert.deepEqual(await Promise.all([save(), save()]), ["saved", "saved"]);
  assert.equal(attempts, 3);
});
