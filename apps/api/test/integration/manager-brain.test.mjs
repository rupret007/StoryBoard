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
const [prismaMod, coachMod, nextMod, boardMod, repitchMod, learningMod] = await Promise.all([
  load("lib/prisma.js"),
  load("booking/offer-coach.service.js"),
  load("booking/booking-next-actions.service.js"),
  load("booking/weekend-board.service.js"),
  load("booking/repitch.js"),
  load("booking/outcome-learning.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const offers = new coachMod.OfferCoachService(prisma, {});
const nextActions = new nextMod.BookingNextActionsService(prisma, offers);
const weekends = new boardMod.WeekendBoardService(prisma, offers);
const created = { artists: [] };
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.bookingProspect.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.$disconnect();
});

// Sunday Dec 13, 2026, noon in Chicago.
const now = new Date("2026-12-13T18:00:00.000Z");
const actor = { actorLabel: "Example operator", actorOperatorId: null };

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-brain-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  await client.bandBookingRules.create({ data: { artistId: artist.id, feeFloorMinor: 40000 } });
  return artist.id;
}

test("one offer gets one next move in Offer Check, Next on each booking and the weekend board; other bands never see it", async () => {
  const artistId = await band("main");
  const other = await band("other");
  const venue = await client.venue.create({ data: { artistId, name: "Example Amp", city: "Example City", region: "OK" } });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: "Example Amp show", stage: "offer", targetDate: new Date("2026-12-18T00:00:00Z") } });
  const deal = await client.dealOffer.create({ data: {
    artistId, opportunityId: opportunity.id, status: "proposed", title: "Example Amp offer", currency: "USD", offerAmountMinor: 60000,
    performanceDate: new Date("2026-12-18T12:00:00Z")
  } });

  const views = await offers.list(artistId, now);
  const view = views.find((row) => row.source === "deal" && row.id === deal.id);
  assert.ok(view?.move, "Offer Check carries the shared move");
  assert.equal(view.move.policy, "next_move_v1");
  assert.notEqual(view.move.action, "counter", "an offer above the floor is never told to counter");

  const list = await nextActions.list(artistId, now);
  const item = list.items.find((row) => row.id === opportunity.id);
  assert.ok(item, JSON.stringify(list.items.map((row) => row.id)));
  assert.equal(item.action, view.move.action, "Next on each booking agrees with Offer Check");
  assert.equal(item.label, view.move.label);
  assert.equal(list.timeZone, "America/Chicago");
  assert.equal(list.today, "2026-12-13");

  const board = await weekends.board(artistId, 2, now);
  const friday = board.weekends.flatMap((weekend) => weekend.nights).find((night) => night.date === "2026-12-18");
  assert.equal(friday.state, "offer_pending", "a night with a live offer is not Open");
  assert.equal(friday.offers[0].dealId, deal.id);
  assert.equal(friday.offers[0].move.action, view.move.action, "the weekend board agrees too");
  assert.equal(board.counts.offer_pending, 1);

  assert.deepEqual((await offers.list(other, now)).filter((row) => row.id === deal.id), [], "another band never sees this offer");
  assert.equal((await nextActions.list(other, now)).items.length, 0);
  assert.equal((await weekends.board(other, 2, now)).counts.offer_pending, 0);
});

test("a later reply moves the booking to nurture with a re-pitch date; a do-not-contact venue is left alone", async () => {
  const artistId = await band("nurture");
  const venue = await client.venue.create({ data: { artistId, name: "Example Room", city: "Example City" } });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: "Example Room show", stage: "outreach" } });
  const repitch = { phrase: "in the spring", repitchOn: "2027-03-01" };
  await client.$transaction((tx) => repitchMod.scheduleRepitch(tx, artistId, { opportunityId: opportunity.id, venueId: venue.id, repitch, bookingReplyId: null }, actor));
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } })).stage, "nurture");
  const saved = await client.venue.findUniqueOrThrow({ where: { id: venue.id } });
  assert.equal(saved.nextContactAt?.toISOString().slice(0, 10), "2027-03-01");

  const list = await nextActions.list(artistId, now);
  const item = list.items.find((row) => row.id === opportunity.id);
  assert.equal(item?.action, "nurture", "a nurtured booking waits for its re-pitch date instead of being dropped");

  const blocked = await client.venue.create({ data: { artistId, name: "Example Closed Room", city: "Example City", doNotContact: true } });
  const held = await client.bookingOpportunity.create({ data: { artistId, venueId: blocked.id, title: "Closed room show", stage: "outreach" } });
  await client.$transaction((tx) => repitchMod.scheduleRepitch(tx, artistId, { opportunityId: held.id, venueId: blocked.id, repitch, bookingReplyId: null }, actor));
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: blocked.id } })).nextContactAt, null, "do not contact is never scheduled");
});

test("a below-floor offer at an opted-out or do-not-contact venue is Drop on Offer Check, Next and the weekend board", async () => {
  const artistId = await band("blocked-offer");
  const quiet = await client.venue.create({ data: { artistId, name: "Example Quiet Hall", city: "Example City", region: "OK", doNotContact: true } });
  const quietBooking = await client.bookingOpportunity.create({ data: { artistId, venueId: quiet.id, title: "Quiet Hall show", stage: "offer", targetDate: new Date("2026-12-18T00:00:00Z") } });
  const quietDeal = await client.dealOffer.create({ data: {
    artistId, opportunityId: quietBooking.id, status: "proposed", title: "Quiet Hall offer", currency: "USD", offerAmountMinor: 20000,
    performanceDate: new Date("2026-12-18T12:00:00Z")
  } });
  const opted = await client.venue.create({ data: { artistId, name: "Example Opted Hall", city: "Example City", region: "OK" } });
  await client.contact.create({ data: { artistId, venueId: opted.id, fullName: "Example Booker", email: "booker@optout.example" } });
  await client.bookingOptOut.create({ data: { artistId, kind: "domain", value: "optout.example", source: "manual" } });
  const optedBooking = await client.bookingOpportunity.create({ data: { artistId, venueId: opted.id, title: "Opted Hall show", stage: "offer", targetDate: new Date("2026-12-18T00:00:00Z") } });
  const optedDeal = await client.dealOffer.create({ data: {
    artistId, opportunityId: optedBooking.id, status: "proposed", title: "Opted Hall offer", currency: "USD", offerAmountMinor: 20000,
    performanceDate: new Date("2026-12-18T12:00:00Z")
  } });

  const views = await offers.list(artistId, now);
  const quietView = views.find((row) => row.id === quietDeal.id);
  const optedView = views.find((row) => row.id === optedDeal.id);
  assert.equal(quietView?.move?.action, "drop");
  assert.equal(quietView?.move?.label, "Drop");
  assert.match(quietView?.move?.reason ?? "", /do not contact/);
  assert.equal(optedView?.move?.action, "drop");
  assert.match(optedView?.move?.reason ?? "", /asked not to be pitched/);

  const items = await nextActions.list(artistId, now);
  const quietNext = items.items.find((row) => row.id === quietBooking.id);
  const optedNext = items.items.find((row) => row.id === optedBooking.id);
  assert.equal(quietNext?.action, "drop");
  assert.equal(quietNext?.label, "Drop");
  assert.equal(optedNext?.action, "drop");
  assert.equal(optedNext?.label, quietView?.move?.label);

  const board = await weekends.board(artistId, 2, now);
  const moves = Object.fromEntries(board.weekends.flatMap((weekend) => weekend.nights).flatMap((night) => night.offers).map((offer) => [offer.dealId, offer.move?.action]));
  assert.equal(moves[quietDeal.id], "drop");
  assert.equal(moves[optedDeal.id], "drop");
});

test("a domain opt-out is not moved to nurture and is not given a re-pitch date", async () => {
  const artistId = await band("optout-nurture");
  const venue = await client.venue.create({ data: { artistId, name: "Example Opted Room", city: "Example City" } });
  await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Example Booker", email: "booker@optout.example" } });
  await client.bookingOptOut.create({ data: { artistId, kind: "domain", value: "optout.example", source: "manual" } });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: "Opted room show", stage: "outreach" } });
  const repitch = { phrase: "in the spring", repitchOn: "2027-03-01" };
  await client.$transaction((tx) => repitchMod.scheduleRepitch(tx, artistId, { opportunityId: opportunity.id, venueId: venue.id, repitch, bookingReplyId: null }, actor));
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } })).stage, "outreach");
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: venue.id } })).nextContactAt, null);
  const later = new Date("2027-03-02T18:00:00Z");
  const due = (await nextActions.list(artistId, later)).items.find((row) => row.id === opportunity.id);
  assert.notEqual(due?.action, "nurture");
});

test("pitches a person sent from a draft count as sent; another band's pitches never do", async () => {
  const artistId = await band("pitches");
  const other = await band("pitches-other");
  const seed = async (id, deliveryStatus, recipientStatus) => {
    const campaign = await client.bookingCampaign.create({ data: { artistId: id, name: "Example run", status: "active", subjectTemplate: "Example Band", bodyTemplate: "Hi" } });
    const approval = await client.approvalRequest.create({ data: { artistId: id, title: "Example pitch", status: "approved", actionType: "outbound_email_batch", payload: {} } });
    const prospect = await client.bookingProspect.create({ data: { artistId: id, kind: "venue", status: "qualified", name: `Example ${randomUUID().slice(0, 6)}`, city: "Example City" } });
    const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id, status: recipientStatus } });
    await client.bookingCampaignDelivery.create({ data: { artistId: id, approvalId: approval.id, recipientId: recipient.id, status: deliveryStatus } });
  };
  await seed(artistId, "drafted", "sent");
  await seed(artistId, "drafted", "replied");
  await seed(artistId, "drafted", "drafted");
  await seed(other, "drafted", "sent");
  const snapshot = await learningMod.loadWhatsWorking(client, artistId, "America/Chicago");
  assert.equal(snapshot.pitches, 2, "two drafts were marked sent by a person; the unsent draft does not count");
});
