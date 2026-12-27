import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import approvalsMod from "../../dist/approvals/approvals.service.js";
import campaignsMod from "../../dist/booking/booking-campaigns.service.js";
import controllerMod from "../../dist/booking/booking-campaigns.controller.js";
import opportunitiesMod from "../../dist/booking/booking-opportunities.service.js";
import membershipMod from "../../dist/auth/membership.service.js";
import rolesMod from "../../dist/auth/role-policy.service.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();

async function setup(t) {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID();
  const { id: artistId } = await client.artist.create({ data: { name: "Example Trio", slug: `yes-${suffix}` } });
  const member = await client.operator.create({ data: { email: `manager-${suffix}@example.test` } });
  const viewer = await client.operator.create({ data: { email: `viewer-${suffix}@example.test` } });
  t.after(async () => {
    await client.bookingCampaign.deleteMany({ where: { artistId } });
    await client.auditEvent.deleteMany({ where: { artistId } });
    await client.artist.delete({ where: { id: artistId } });
    await client.operator.deleteMany({ where: { id: { in: [member.id, viewer.id] } } });
    await client.$disconnect();
  });
  await client.artistMembership.createMany({ data: [
    { artistId, operatorId: member.id, role: "member" }, { artistId, operatorId: viewer.id, role: "viewer" }
  ] });
  const audit = new auditMod.AuditService(prisma);
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, {
    resolveForArtist() { assert.fail("must not resolve providers"); }
  }, { enqueueApprovalNotify() { assert.fail("nothing should go out"); } });
  const campaigns = new campaignsMod.BookingCampaignsService(prisma, audit, null, approvals);
  const opportunities = new opportunitiesMod.BookingOpportunitiesService(prisma, audit, approvals);
  const controller = new controllerMod.BookingCampaignsController(
    campaigns, null, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma),
    opportunities
  );
  const campaign = await client.bookingCampaign.create({ data: {
    artistId, name: "Summer", subjectTemplate: "Shows", bodyTemplate: "Any dates?", status: "active"
  } });
  const venue = await client.venue.create({ data: { artistId, name: "River Room", city: "Portland" } });
  const createPitch = async (details) => client.bookingCampaignRecipient.create({ data: {
    campaign: { connect: { id: campaign.id } }, status: "replied", followUpDueAt: new Date(),
    prospect: { create: { artistId, status: "qualified", ...details } }
  } });
  const pitch = await createPitch({ kind: "venue", name: venue.name, city: venue.city, venueId: venue.id });
  const show = { date: "2041-06-21", time: "21:30", timezone: "America/Los_Angeles",
    title: "River Room Summer Night", feeMinor: 35000, currency: "USD", notes: "Bring stands" };
  const yes = (details, id = pitch.id, who = member) => controller.patchRecipient(
    campaign.id, id, { status: "booked", ...(details && { show: details }) }, who, {}, artistId
  );

  return { client, artistId, member, viewer, opportunities, campaigns, controller, campaign, venue, createPitch, pitch, show, yes, suffix };
}

test("a venue yes on a pitch confirms one local show and prepares one draft kit, even on simultaneous taps", async (t) => {
  const { client, artistId, member, viewer, campaigns, controller, campaign, venue, createPitch, pitch, show, yes, suffix } = await setup(t);
  const sibling = await createPitch({ kind: "venue", name: venue.name, city: venue.city, venueId: venue.id });
  await assert.rejects(yes(show, pitch.id, viewer), { status: 403 });
  await assert.rejects(yes(undefined), { status: 400 });
  for (const field of ["time", "date", "timezone", "title"]) {
    await assert.rejects(yes({ ...show, [field]: "" }), { status: 400 });
  }
  await assert.rejects(yes({ ...show, date: "2041-03-10", time: "02:30" }), { status: 400 });
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
  assert.equal(await client.bookingCampaignRecipient.count({ where: { campaignId: campaign.id, status: "replied" } }), 2);

  await Promise.all([yes(show), yes(show)]);
  const audits = () => client.auditEvent.findMany({ where: { artistId } });
  const beforeRetry = await audits();
  await yes(show);
  assert.equal((await audits()).length, beforeRetry.length);
  const [event, ...others] = await client.bandEvent.findMany({ where: { artistId } });
  assert.equal(others.length, 0);
  assert.equal(event.status, "confirmed");
  assert.equal(event.type, "gig");
  assert.equal(event.venueId, venue.id);
  assert.equal(event.locationName, venue.name);
  assert.equal(event.title, show.title);
  assert.equal(event.startsAt.toISOString(), "2041-06-22T04:30:00.000Z");
  assert.equal(event.timezone, show.timezone);
  assert.equal(event.endsAt, null);
  assert.equal(event.guaranteeMinor, show.feeMinor);
  assert.equal(event.productionNotes, show.notes);
  const rows = (await campaigns.get(artistId, campaign.id)).recipients;
  const saved = rows.find(({ id }) => id === pitch.id);
  assert.equal(saved.status, "booked");
  assert.equal(saved.followUpDueAt, null);
  assert.equal(saved.opportunity.id, event.opportunityId);
  assert.equal(saved.opportunity.stage, "confirmed");
  assert.equal(saved.opportunity.targetDate.toISOString().slice(0, 10), show.date);
  assert.equal(saved.opportunity.event.id, event.id);
  assert.equal(rows.find(({ id }) => id === sibling.id).status, "replied");
  const reviews = await client.approvalRequest.findMany({ where: { artistId } });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].actionType, "show_promotion_review");
  assert.equal(reviews[0].eventId, event.id);
  assert.equal(reviews[0].status, "pending");
  assert.equal(reviews[0].payload.kit.showOn, show.date);
  assert.deepEqual(reviews[0].payload.kit.steps.map(step => step.key), ["announce", "remind", "day-of", "thank"]);
  assert.equal(await client.task.count({ where: { artistId, eventId: event.id, ownerLabel: "Promotion" } }), 4);
  const recorded = beforeRetry.find(row => row.aggregateId === pitch.id && row.action === "booking_campaign.recipient_updated");
  assert.equal(recorded.actorOperatorId, member.id);
  assert.equal(recorded.metadata.from, "replied");
  assert.equal(recorded.metadata.status, "booked");
  assert.equal(recorded.metadata.eventId, event.id);
  for (const action of ["booking.stage_changed", "booking.booked", "event.confirmed_from_opportunity", "promotion.draft_prepared"]) {
    assert.equal(beforeRetry.filter(row => row.action === action && row.actorOperatorId === member.id).length, 1, action);
  }

  await assert.rejects(yes({ ...show, date: "2041-06-23" }), { status: 409 });
  await assert.rejects(controller.patchRecipient(campaign.id, pitch.id, { status: "declined" }, member, {}, artistId), { status: 409 });
  assert.equal((await audits()).length, beforeRetry.length);

  const festival = await createPitch({ kind: "festival", name: "Summer Sounds", city: "Tulsa" });
  const second = { ...show, date: "2041-07-04", title: "Summer Sounds", timezone: "America/Chicago" };
  await assert.rejects(yes(second, festival.id), { status: 400 });
  assert.equal(await client.bookingOpportunity.count({ where: { artistId } }), 1);
  await yes({ ...second, venueName: "Festival Hall", city: "Tulsa" }, festival.id);
  const hall = await client.venue.findFirstOrThrow({ where: { artistId, name: "Festival Hall" } });
  assert.equal(await client.bandEvent.count({ where: { artistId, venueId: hall.id, status: "confirmed" } }), 1);

  const held = await client.bookingOpportunity.create({ data: {
    artistId, venueId: venue.id, title: "Return visit", stage: "hold", targetDate: new Date("2041-09-15T12:00Z")
  } });
  const placeholder = await client.bandEvent.create({ data: {
    artistId, opportunityId: held.id, title: held.title, type: "gig", status: "hold", venueId: venue.id
  } });
  await client.bookingCampaignRecipient.update({ where: { id: sibling.id }, data: { opportunityId: held.id } });
  const reply = await client.bookingReply.create({ data: {
    artistId, recipientId: sibling.id, providerMessageId: suffix, providerThreadId: suffix,
    receivedAt: new Date(), fromEmail: "booker@example.test", evidence: [{ unavailableVenueDates: ["2041-09-15"] }]
  } });
  await assert.rejects(yes({ ...show, date: "2041-09-15" }, sibling.id), /unavailable/);
  assert.equal((await client.bookingReply.findUniqueOrThrow({ where: { id: reply.id } })).opportunityId, null);
  const booked = await yes({ ...show, date: "2041-09-16", title: held.title }, sibling.id);
  assert.equal(booked.eventId, placeholder.id);
  const confirmed = await client.bandEvent.findUniqueOrThrow({ where: { id: placeholder.id } });
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.startsAt.toISOString(), "2041-09-17T04:30:00.000Z");
  assert.equal(await client.approvalRequest.count({ where: {
    artistId, eventId: placeholder.id, actionType: "show_promotion_review", status: "pending"
  } }), 1);
  assert.equal((await audits()).filter(row =>
    row.action === "event.confirmed_from_opportunity" && row.aggregateId === placeholder.id).length, 1);
});

for (const [status, sharedHold] of [["confirmed", false], ["cancelled", false], ["completed", false], ["confirmed", true]]) {
  test(`two campaigns sharing one prospect${sharedHold ? " and hold" : ""} get separate shows when the first is ${status}`, async (t) => {
    const { client, artistId, campaigns, controller, member, venue, pitch, show, yes } = await setup(t);
    const fall = await client.bookingCampaign.create({ data: {
      artistId, name: "Fall", subjectTemplate: "Shows", bodyTemplate: "Any dates?", status: "active"
    } });
    const second = await client.bookingCampaignRecipient.create({ data: {
      campaignId: fall.id, prospectId: pitch.prospectId, status: "replied", followUpDueAt: new Date()
    } });
    if (sharedHold) {
      const hold = await client.bookingOpportunity.create({ data: {
        artistId, stage: "hold", venueId: venue.id, title: show.title
      } });
      await client.bookingProspect.update({ where: { id: pitch.prospectId }, data: { opportunityId: hold.id } });
      // Adding a prospect to a campaign copies its current opportunity onto the recipient.
      await client.bookingCampaignRecipient.updateMany({ where: { prospectId: pitch.prospectId }, data: { opportunityId: hold.id } });
    }
    const first = await yes(show);
    if (status !== "confirmed") await client.bandEvent.update({ where: { id: first.eventId }, data: { status } });
    const [open] = (await campaigns.get(artistId, fall.id)).recipients;
    assert.equal(open.status, "replied");
    assert.equal(open.opportunity, null);
    assert.ok(open.followUpDueAt);
    const october = () => controller.patchRecipient(fall.id, second.id, {
      status: "booked", show: { ...show, date: "2041-10-03", title: "Fall show" }
    }, member, {}, artistId);
    const result = await october();
    assert.notEqual(result.eventId, first.eventId);
    assert.equal((await october()).eventId, result.eventId);
    const events = await client.bandEvent.findMany({ where: { artistId }, orderBy: { startsAt: "asc" } });
    assert.deepEqual(events.map(row => [row.id, row.status, row.venueId, row.startsAt.toISOString()]), [
      [first.eventId, status, venue.id, "2041-06-22T04:30:00.000Z"],
      [result.eventId, "confirmed", venue.id, "2041-10-04T04:30:00.000Z"]
    ]);
    for (const [index, recipient] of [pitch, second].entries()) {
      const saved = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: recipient.id } });
      assert.equal(saved.status, "booked");
      assert.equal(saved.followUpDueAt, null);
      assert.equal(saved.opportunityId, events[index].opportunityId);
      assert.equal(await client.approvalRequest.count({ where: {
        artistId, eventId: events[index].id, actionType: "show_promotion_review"
      } }), 1);
      assert.equal(await client.auditEvent.count({ where: {
        artistId, aggregateId: recipient.id, action: "booking_campaign.recipient_updated"
      } }), 1);
    }
  });
}

test("a prior booking audit cannot turn a cancelled show into another successful yes", async (t) => {
  const { client, artistId, pitch, show, yes } = await setup(t);
  const first = await yes(show);
  await client.bandEvent.update({ where: { id: first.eventId }, data: { status: "cancelled" } });
  await assert.rejects(yes(show), { status: 409 });
  assert.equal(await client.auditEvent.count({ where: {
    artistId, aggregateId: pitch.id, action: "booking_campaign.recipient_updated"
  } }), 1);
});

test("a pitch linked to a show confirmed in the pipeline can close without rebooking", async (t) => {
  const { client, artistId, pitch, venue, show, yes, member, opportunities } = await setup(t);
  const booking = await client.bookingOpportunity.create({ data: {
    artistId, venueId: venue.id, title: show.title, stage: "hold"
  } });
  await client.bookingCampaignRecipient.update({ where: { id: pitch.id }, data: { opportunityId: booking.id } });
  const event = await client.bandEvent.create({ data: {
    artistId, opportunityId: booking.id, title: show.title, type: "gig", status: "hold", venueId: venue.id,
    startsAt: new Date("2041-06-22T04:30:00Z"), timezone: show.timezone
  } });
  await opportunities.updateStage(artistId, booking.id, {
    stage: "confirmed", expectedUpdatedAt: booking.updatedAt.toISOString()
  }, member.email, member.id);
  await assert.rejects(yes({ ...show, time: "20:00" }), { status: 409 });
  assert.equal((await yes(show)).eventId, event.id);
  assert.equal((await yes(show)).eventId, event.id);
  const confirmed = await client.bandEvent.findUniqueOrThrow({ where: { id: event.id }, include: { opportunity: true } });
  assert.equal(confirmed.guaranteeMinor, show.feeMinor);
  assert.equal(confirmed.currency, show.currency);
  assert.equal(confirmed.productionNotes, show.notes);
  assert.equal(confirmed.opportunity.proposedFeeMinor, show.feeMinor);
  assert.equal(confirmed.opportunity.proposedCurrency, show.currency);
  await assert.rejects(yes({ ...show, feeMinor: 0 }), { status: 409 });
  await assert.rejects(yes({ ...show, notes: "Different notes" }), { status: 409 });
  const saved = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: pitch.id } });
  assert.equal(saved.status, "booked");
  assert.equal(saved.followUpDueAt, null);
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 1);
  assert.equal(await client.approvalRequest.count({ where: { artistId, actionType: "show_promotion_review" } }), 1);
  assert.equal(await client.auditEvent.count({ where: {
    artistId, aggregateId: pitch.id, action: "booking_campaign.recipient_updated"
  } }), 1);
});

test("a pitch cannot overwrite a confirmed fee or silently change the linked show", async (t) => {
  const { client, artistId, pitch, venue, show, yes } = await setup(t);
  const booking = await client.bookingOpportunity.create({ data: {
    artistId, venueId: venue.id, title: show.title, stage: "confirmed"
  } });
  await client.bookingCampaignRecipient.update({ where: { id: pitch.id }, data: { opportunityId: booking.id } });
  const event = await client.bandEvent.create({ data: {
    artistId, opportunityId: booking.id, title: show.title, type: "gig", status: "confirmed", venueId: venue.id,
    startsAt: new Date("2041-06-22T04:30:00Z"), timezone: show.timezone,
    guaranteeMinor: show.feeMinor, currency: show.currency, productionNotes: "Keep the backline"
  } });
  for (const change of [{ feeMinor: 0 }, { currency: "CAD" }, { title: "Another concert" }]) {
    await assert.rejects(yes({ ...show, ...change }), { status: 409 });
  }
  assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: pitch.id } })).status, "replied");
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);
  assert.deepEqual(await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } }), event);
  await yes(show);
  await yes(show);
  const saved = await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } });
  assert.equal(saved.productionNotes, `Keep the backline\n${show.notes}`);
});

test("booking closes the linked pitch follow-up task", async (t) => {
  const { client, artistId, pitch, show, yes } = await setup(t);
  const task = await client.task.create({ data: { artistId, title: "Follow up with River Room", dueAt: new Date() } });
  await client.bookingCampaignRecipient.update({ where: { id: pitch.id }, data: { followUpTaskId: task.id } });
  await yes(show);
  assert.equal((await client.task.findUniqueOrThrow({ where: { id: task.id } })).status, "done");
});

test("an unlinked venue pitch reuses the band's matching room", async (t) => {
  const { client, artistId, venue, createPitch, show, yes } = await setup(t);
  const unlinked = await createPitch({ kind: "venue", name: venue.name, city: venue.city });
  const result = await yes(show, unlinked.id);
  assert.equal(await client.venue.count({ where: { artistId, name: venue.name, city: venue.city } }), 1);
  assert.equal((await client.bandEvent.findUniqueOrThrow({ where: { id: result.eventId } })).venueId, venue.id);
});

for (const source of ["opportunity", "event"]) {
  test(`the campaign exposes the saved ${source} venue for a pitch with only a prospect link`, async (t) => {
    const { client, artistId, venue, campaigns, campaign, createPitch, show, yes } = await setup(t);
    const booking = await client.bookingOpportunity.create({ data: {
      artistId, title: show.title, stage: "hold", venueId: source === "opportunity" ? venue.id : null
    } });
    if (source === "event") await client.bandEvent.create({ data: {
      artistId, opportunityId: booking.id, title: show.title, type: "gig", status: "hold", venueId: venue.id
    } });
    const unlinked = await createPitch({
      kind: "venue", name: "The River Room", city: venue.city, opportunityId: booking.id
    });
    const row = (await campaigns.get(artistId, campaign.id)).recipients.find(r => r.id === unlinked.id);
    const room = row.opportunity?.venue ?? row.prospect.venue;
    assert.equal(room?.name, venue.name);
    const result = await yes({ ...show, venueName: room.name, city: room.city }, unlinked.id);
    const saved = await client.bandEvent.findUniqueOrThrow({ where: { id: result.eventId } });
    assert.equal(saved.opportunityId, booking.id);
    assert.equal(saved.venueId, venue.id);
  });
}

test("a pitch cannot guess between two saved rooms with the same name and city", async (t) => {
  const { client, artistId, venue, createPitch, show, yes } = await setup(t);
  await client.venue.create({ data: { artistId, name: venue.name, city: venue.city, region: "ME" } });
  const unlinked = await createPitch({ kind: "venue", name: venue.name, city: venue.city });
  await assert.rejects(yes(show, unlinked.id), { status: 409 });
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
  assert.equal(await client.venue.count({ where: { artistId } }), 2);
});

test("an empty saved city needs an answer before the show or drafts are recorded", async (t) => {
  const { client, artistId, venue, show, yes } = await setup(t);
  await client.venue.update({ where: { id: venue.id }, data: { city: " " } });
  await assert.rejects(yes(show), { status: 400 });
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);
  const result = await yes({ ...show, city: "Portland" });
  await assert.rejects(yes({ ...show, city: "Salem" }), { status: 409 });
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: venue.id } })).city, "Portland");
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: result.eventId } }), 1);
});

test("a pitch uses the hold's recorded guarantee and rejects a conflicting amount or currency", async (t) => {
  const { client, artistId, campaigns, campaign, pitch, venue, show, yes } = await setup(t);
  const booking = await client.bookingOpportunity.create({ data: {
    artistId, venueId: venue.id, title: show.title, stage: "hold",
    proposedFeeMinor: show.feeMinor, proposedCurrency: show.currency
  } });
  await client.bookingCampaignRecipient.update({ where: { id: pitch.id }, data: { opportunityId: booking.id } });
  const event = await client.bandEvent.create({ data: {
    artistId, opportunityId: booking.id, title: show.title, type: "gig", status: "hold", venueId: venue.id,
    guaranteeMinor: 52550, currency: "CAD"
  } });
  for (const change of [{ feeMinor: show.feeMinor, currency: "CAD" }, { feeMinor: 52550, currency: "USD" }]) {
    await assert.rejects(yes({ ...show, ...change }), { status: 409 });
  }
  const [row] = (await campaigns.get(artistId, campaign.id)).recipients;
  assert.equal(row.status, "replied");
  assert.equal(row.opportunity.event.guaranteeMinor, event.guaranteeMinor);
  assert.equal(row.opportunity.event.currency, event.currency);
  assert.deepEqual(await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } }), event);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);

  const terms = { ...show, feeMinor: event.guaranteeMinor, currency: event.currency };
  assert.equal((await yes(terms)).eventId, event.id);
  assert.equal((await yes(terms)).eventId, event.id);
  const saved = await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } });
  assert.equal(saved.status, "confirmed");
  assert.equal(saved.guaranteeMinor, event.guaranteeMinor);
  assert.equal(saved.currency, event.currency);
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: event.id } }), 1);
});

test("a confirmed show missing its venue needs the room and city before the pitch can close", async (t) => {
  const { client, artistId, createPitch, show, yes } = await setup(t);
  const booking = await client.bookingOpportunity.create({ data: {
    artistId, title: show.title, stage: "confirmed"
  } });
  const pitch = await createPitch({ kind: "festival", name: "Summer Sounds", city: "", opportunityId: booking.id });
  const event = await client.bandEvent.create({ data: {
    artistId, opportunityId: booking.id, title: show.title, type: "gig", status: "confirmed",
    startsAt: new Date("2041-06-22T04:30:00Z"), timezone: show.timezone
  } });
  const details = { ...show, venueName: "Festival Hall", city: "Salem" };
  await assert.rejects(yes(show, pitch.id), { status: 400 });
  await assert.rejects(yes({ ...show, venueName: details.venueName }, pitch.id), { status: 400 });
  await assert.rejects(yes({ ...details, time: "20:00" }, pitch.id), { status: 409 });
  assert.equal(await client.venue.count({ where: { artistId, name: details.venueName } }), 0);
  assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: pitch.id } })).status, "replied");
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);

  assert.equal((await yes(details, pitch.id)).eventId, event.id);
  assert.equal((await yes(details, pitch.id)).eventId, event.id);
  const [saved, ...others] = await client.bandEvent.findMany({ where: { artistId }, include: { venue: true, opportunity: true } });
  assert.equal(others.length, 0);
  assert.equal(saved.locationName, details.venueName);
  assert.equal(saved.venue.name, details.venueName);
  assert.equal(saved.venue.city, details.city);
  assert.equal(saved.opportunity.venueId, saved.venueId);
  const [review, ...extras] = await client.approvalRequest.findMany({ where: {
    artistId, eventId: event.id, actionType: "show_promotion_review"
  } });
  assert.equal(extras.length, 0);
  assert.equal(review.status, "pending");
  assert.equal(review.payload.kit.showOn, show.date);
  assert.equal(review.payload.kit.steps.length, 4);
  assert.match(review.payload.kit.steps[0].drafts.instagram, /Festival Hall/);
  assert.match(review.payload.kit.steps[0].drafts.instagram, /Salem/);
  const audits = await client.auditEvent.findMany({ where: { artistId, aggregateId: pitch.id, action: "booking_campaign.recipient_updated" } });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].metadata.venueId, saved.venueId);
});

test("a venue-less confirmed show can use the pitch's saved room without new fees or notes", async (t) => {
  const { client, artistId, pitch, venue, show, yes } = await setup(t);
  const booking = await client.bookingOpportunity.create({ data: { artistId, title: show.title, stage: "confirmed" } });
  await client.bookingCampaignRecipient.update({ where: { id: pitch.id }, data: { opportunityId: booking.id } });
  const event = await client.bandEvent.create({ data: {
    artistId, opportunityId: booking.id, title: show.title, type: "gig", status: "confirmed",
    startsAt: new Date("2041-06-22T04:30:00Z"), timezone: show.timezone
  } });
  const { title, date, time, timezone } = show;
  await yes({ title, date, time, timezone, venueName: venue.name, city: venue.city });
  assert.equal((await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } })).venueId, venue.id);
  assert.equal(await client.approvalRequest.count({ where: { artistId, eventId: event.id, actionType: "show_promotion_review" } }), 1);
});
