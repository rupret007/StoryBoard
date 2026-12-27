import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { readCampaignReply } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const load = async (file) => {
  const module = await import(`../../dist/${file}.js`);
  return module.default ?? module;
};
const [{ createPrismaClient }, { AuditService }, { ApprovalsService }, { OfferCoachService }, { DealFlowService }, { BookingOpportunitiesService }] =
  await Promise.all([
    load("lib/prisma"), load("audit/audit.service"), load("approvals/approvals.service"),
    load("booking/offer-coach.service"), load("booking/deal-flow.service"), load("booking/booking-opportunities.service")
  ]);
const client = createPrismaClient();
const prisma = { client };
const audit = new AuditService(prisma);
const providerWork = [];
const approvals = new ApprovalsService(prisma, audit, {
  resolveForArtist: async () => {
    providerWork.push("adapter");
    throw new Error("Preparing a draft cannot access providers");
  }
}, { enqueueApprovalNotify: async () => providerWork.push("notification") });
const coach = new OfferCoachService(prisma, approvals);
const deals = new DealFlowService(prisma, approvals, new BookingOpportunitiesService(prisma, audit));
const testBands = [];
const testOperators = [];
const now = new Date("2027-02-01T18:00:00Z");
const day = new Date("2027-03-13T12:00:00Z");

after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: testBands } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: testBands } } });
  await client.artist.deleteMany({ where: { id: { in: testBands } } });
  await client.operator.deleteMany({ where: { id: { in: testOperators } } });
  await client.$disconnect();
});

async function band() {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-coach-${suffix}` } });
  testBands.push(artist.id);
  const operator = await client.operator.create({ data: { email: `owner-${suffix}@example.test` } });
  testOperators.push(operator.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  return { artistId: artist.id, actor: { actorLabel: operator.email, actorOperatorId: operator.id } };
}

async function offer(artistId, { name, stage = "offer", feeMinor, snippet, date = day, condition = null }) {
  const venue = await client.venue.create({ data: { artistId, name, city: "Example City", region: "Example Region", capacity: 100, driveMinutesFromBase: 0 } });
  const opportunity = await client.bookingOpportunity.create({
    data: { artistId, venueId: venue.id, title: `${name} show`, stage, targetDate: date }
  });
  const contact = await client.contact.create({
    data: { artistId, venueId: venue.id, fullName: "Example Booker", email: `booker-${venue.id}@example.test` }
  });
  const prospect = await client.bookingProspect.create({
    data: { artistId, name, city: "Example City", venueId: venue.id, contactId: contact.id, kind: "venue", opportunityId: opportunity.id }
  });
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "Example booking", subjectTemplate: "Booking", bodyTemplate: "Hello" }
  });
  const recipient = await client.bookingCampaignRecipient.create({
    data: { campaignId: campaign.id, prospectId: prospect.id, contactId: contact.id, opportunityId: opportunity.id }
  });
  const reply = await client.bookingReply.create({
    data: {
      artistId, recipientId: recipient.id, opportunityId: opportunity.id, providerMessageId: `example-${randomUUID()}`,
      providerThreadId: `example-${recipient.id}`, subject: "An offer", fromEmail: contact.email, intent: "offer",
      snippet, proposedFeeMinor: feeMinor, proposedCurrency: feeMinor === null ? null : "USD",
      receivedAt: now, proposedDate: date, materialConditions: condition
    }
  });
  return { venue, opportunity, contact, reply };
}

test("offer checks and approvals use the selected band's records, serialize retries, and make zero sends", async () => {
  const { artistId, actor } = await band();
  const other = await band();
  await client.bandBookingRules.createMany({ data: [
    { artistId, feeFloorMinor: 42737, approvedAt: now },
    { artistId: other.artistId, feeFloorMinor: 100, approvedAt: now }
  ] });
  await client.bandMember.createMany({ data: [
    { artistId, name: "Example Member", defaultSplitBasisPoints: 10000 },
    { artistId: other.artistId, name: "Example Outside Member", defaultSplitBasisPoints: 10000 }
  ] });
  await client.artistBookingProfile.create({ data: { artistId, typicalDraw: 80 } });
  const flat = await offer(artistId, { name: "Example Room", feeMinor: 30000, snippet: "We can do $300 flat." });
  const otherOffer = await offer(other.artistId, { name: "Example Room", feeMinor: 100, snippet: "We can do $1 flat." });
  const door = await offer(artistId, {
    name: "Example Door Room", feeMinor: null, date: null,
    snippet: "You get 75% of the door after costs. Tickets are $10.",
    condition: "75% of the door after costs"
  });
  const past = await client.bandEvent.create({
    data: { artistId, venueId: flat.venue.id, type: "gig", status: "completed", title: "Example past show", startsAt: new Date("2026-11-06T03:00:00Z"), attendance: 70 }
  });
  await client.settlement.create({
    data: { artistId, eventId: past.id, status: "finalized", grossMinor: 56000, merchAppliedMinor: 6000, netMinor: 56000, finalizedAt: now }
  });

  const listed = await coach.list(artistId, now);
  assert.equal(listed.length, 2);
  const flatCheck = listed.find((card) => card.id === flat.reply.id);
  const doorCheck = listed.find((card) => card.id === door.reply.id);
  assert.equal(flatCheck.evaluation.verdict, "below_floor");
  assert.deepEqual(flatCheck.evaluation.nextStep, { kind: "counter", amountMinor: 42737 });
  assert.deepEqual(flatCheck.evaluation.members.map(({ name }) => name), ["Example Member"]);
  assert.deepEqual(flatCheck.evaluation.history, { scope: "venue", source: "settlements", count: 1, medianMinor: 50000, position: "below" });
  assert.equal(doorCheck.evaluation.verdict, "unclear");
  assert.equal(doorCheck.evaluation.nextStep.question, "door_costs");
  assert.equal(doorCheck.evaluation.history.scope, "region");
  assert.deepEqual((await coach.list(other.artistId, now)).map(({ id }) => id), [otherOffer.reply.id]);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);

  await assert.rejects(coach.prepare(other.artistId, "campaign", flat.reply.id, flatCheck.version, other.actor, now), (e) => e.status === 404);
  await client.bandBookingRules.update({ where: { artistId }, data: { feeFloorMinor: 43000 } });
  await assert.rejects(coach.prepare(artistId, "campaign", flat.reply.id, flatCheck.version, actor, now), (e) => e.status === 409);
  await client.bandBookingRules.update({ where: { artistId }, data: { feeFloorMinor: 42737 } });
  await client.venue.update({ where: { id: flat.venue.id }, data: { doNotContact: true } });
  await assert.rejects(coach.prepare(artistId, "campaign", flat.reply.id, flatCheck.version, actor, now), /do not contact/i);
  await client.venue.update({ where: { id: flat.venue.id }, data: { doNotContact: false } });
  const counter = await Promise.all([
    coach.prepare(artistId, "campaign", flat.reply.id, flatCheck.version, actor, now),
    coach.prepare(artistId, "campaign", flat.reply.id, flatCheck.version, actor, now)
  ]);
  assert.equal(counter[0].approvalId, counter[1].approvalId);
  assert.deepEqual(counter.map(({ reused }) => reused).sort(), [false, true]);
  await assert.rejects(afterReview(approvals).approve(artistId, counter[0].approvalId, actor.actorLabel, actor.actorOperatorId, { send: true }),
    /Only a pending campaign pitch/);

  const started = await deals.start(artistId, { replyId: door.reply.id }, actor, now);
  const dealCheck = (await coach.list(artistId, now)).find(({ source }) => source === "deal");
  assert.equal(dealCheck.id, started.deal.id);
  assert.equal(dealCheck.evaluation.nextStep.question, "door_costs");
  const question = await coach.prepare(artistId, "deal", dealCheck.id, dealCheck.version, actor, now);
  const rows = await client.approvalRequest.findMany({ where: { artistId }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(rows.map(({ id, status, actionType, executionAttemptedAt }) => [id, status, actionType, executionAttemptedAt]), [
    [counter[0].approvalId, "pending", "outbound_email_batch", null],
    [question.approvalId, "pending", "outbound_email_batch", null]
  ]);
  assert.equal(rows[0].payload.drafts[0].message.to, flat.contact.email);
  assert.equal(rows[0].payload.drafts[0].message.threadId, flat.reply.providerThreadId);
  assert.match(rows[0].payload.drafts[0].message.body, /\$427\.37 guarantee/);
  assert.equal(rows[1].payload.bookingReplyId, door.reply.id);
  assert.match(rows[1].payload.drafts[0].message.body, /What would come out of ticket sales before the split\?/);
  assert.ok(rows.every(({ payload, title }) => payload.moneyTermsReview === true && title.includes("Review pay and contract terms")));
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "approval.created", aggregateId: { in: rows.map(({ id }) => id) } } }), 2);
  assert.equal(await client.dealOffer.count({ where: { artistId, status: "accepted" } }), 0);
  assert.deepEqual(providerWork, []);
});

test("Booking Agent money escalations use a review-only draft and dedupe replies also tracked by a campaign", async () => {
  const { artistId, actor } = await band();
  const other = await band();
  await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 40000, approvedAt: now } });
  const seeded = await offer(artistId, { name: "Example Agent Room", feeMinor: 10000, snippet: "We can do $100 flat." });
  const recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: seeded.reply.recipientId } });
  const action = await client.bookingAgentAction.create({
    data: {
      artistId, recipientId: recipient.id, prospectId: recipient.prospectId, targetEmail: seeded.contact.email,
      venueKey: seeded.venue.id, status: "sent", kind: "first_pitch", decision: "request_approval", reasons: [],
      subject: "Booking availability", body: "Hello", providerThreadId: "example-agent-thread",
      idempotencyKey: `example-${randomUUID()}`
    }
  });
  const source = await client.bookingAgentReply.create({
    data: {
      artistId, actionId: action.id, providerMessageId: `example-${randomUUID()}`,
      threadId: action.providerThreadId, fromEmail: seeded.contact.email,
      subject: "Re: Booking availability", snippet: "We can do $200 flat.",
      receivedAt: now, createdAt: now, classification: "counter_offer", confidence: 0.98,
      extractedDates: ["2027-03-13"], escalated: true, escalationReason: "money_or_contract", status: "escalated"
    }
  });
  const match = (await coach.list(artistId, now)).find(({ id }) => id === source.id);
  assert.ok(match, "an escalated offer has a check even without a synced campaign reply");
  assert.equal(match.source, "agent");
  assert.equal(match.evaluation.verdict, "below_floor");
  assert.equal(match.evaluation.nextStep.amountMinor, 40000);
  assert.deepEqual(await coach.list(other.artistId, now), []);
  await assert.rejects(coach.prepare(other.artistId, "agent", source.id, match.version, other.actor, now), (e) => e.status === 404);

  const receipt = await coach.prepare(artistId, "agent", source.id, match.version, actor, now);
  const repeat = await coach.prepare(artistId, "agent", source.id, match.version, actor, now);
  assert.deepEqual(repeat, { approvalId: receipt.approvalId, reused: true });
  const review = await client.approvalRequest.findUniqueOrThrow({ where: { id: receipt.approvalId } });
  assert.equal(review.actionType, "booking_agent_reply_review");
  assert.equal(review.status, "pending");
  assert.equal(review.payload.moneyTermsReview, true);
  assert.equal(review.payload.replyId, source.id);
  assert.equal(review.payload.drafts[0].message.to, seeded.contact.email);
  assert.match(review.payload.drafts[0].message.body, /\$400\.00 guarantee/);
  await assert.rejects(afterReview(approvals).approve(artistId, review.id, actor.actorLabel, actor.actorOperatorId, { send: true }), /Only a pending campaign pitch/);
  await client.approvalRequest.update({ where: { id: review.id }, data: { status: "approved" } });
  await assert.rejects(afterReview(approvals).executeApproved(artistId, review.id, actor.actorLabel, { actorOperatorId: actor.actorOperatorId }), /Execution not enabled/);

  const tracked = await client.bookingReply.create({
    data: {
      artistId, recipientId: recipient.id, opportunityId: seeded.opportunity.id, providerMessageId: source.providerMessageId,
      providerThreadId: source.threadId, subject: source.subject, snippet: source.snippet, fromEmail: source.fromEmail,
      receivedAt: now, proposedDate: day, proposedFeeMinor: 20000, proposedCurrency: "USD", intent: "offer"
    }
  });
  const updated = await coach.list(artistId, now);
  assert.ok(!updated.some(({ source: kind, id }) => kind === "agent" && id === source.id));
  const trackedCheck = updated.find(({ id }) => id === tracked.id);
  assert.equal(trackedCheck.draftWaiting, true, "a synced copy shares the waiting review");
  await assert.rejects(coach.prepare(artistId, "campaign", tracked.id, trackedCheck.version, actor, now), /already waiting/);
  await assert.rejects(coach.prepare(artistId, "agent", source.id, match.version, actor, now), /Tracked replies/);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
  assert.deepEqual(providerWork, []);
});

test("offer checks show travel warnings only for venues owned by the band", async () => {
  const { artistId } = await band();
  const foreign = await band();
  await client.artistBookingProfile.create({ data: { artistId, homeCity: "Example Home City" } });
  const { reply } = await offer(artistId, { name: "Example Offer Room", feeMinor: 30000, snippet: "We can do $300 flat." });
  const foreignVenue = await client.venue.create({
    data: { artistId: foreign.artistId, name: "Example Foreign Venue", city: "Example Private City" }
  });
  const ownVenue = await client.venue.create({
    data: { artistId, name: "Example Local Venue", city: "Example Touring City" }
  });
  await client.bandEvent.createMany({ data: [
    {
      artistId, venueId: foreignVenue.id, type: "gig", status: "confirmed", title: "Example Legacy Show",
      startsAt: new Date("2027-03-12T18:00:00Z"), timezone: "America/Chicago"
    },
    {
      artistId, venueId: ownVenue.id, type: "gig", status: "confirmed", title: "Example Tour Show",
      startsAt: new Date("2027-03-14T18:00:00Z"), timezone: "America/Chicago"
    }
  ] });
  await client.bookingOpportunity.create({
    data: {
      artistId, venueId: foreignVenue.id, title: "Example Legacy Booking", stage: "confirmed",
      targetDate: new Date("2027-03-14T12:00:00Z")
    }
  });

  const check = (await coach.list(artistId, now)).find(({ id }) => id === reply.id);
  assert.ok(check);
  assert.deepEqual(check.evaluation.risks, ["Calendar: Travel day: show in Example Touring City the night after."]);
});

test("a missing timezone does not call a late show a Chicago weeknight or a passed date", async () => {
  const { artistId } = await band();
  const boundary = new Date("2027-03-12T04:30:00.000Z");
  const clock = await offer(artistId, {
    name: "Example Clock Room", feeMinor: 50000, snippet: "We can do $500 flat.",
    date: new Date("2027-03-12T04:30:00.000Z")
  });
  await client.venue.update({ where: { id: clock.venue.id }, data: { driveMinutesFromBase: 100 } });
  const dated = await offer(artistId, {
    name: "Example Dated Room", feeMinor: 50000, snippet: "We can do $500 flat.",
    date: new Date("2027-03-11T12:00:00.000Z")
  });

  const open = await coach.list(artistId, boundary);
  const clockCheck = open.find(({ id }) => id === clock.reply.id);
  const dateCheck = open.find(({ id }) => id === dated.reply.id);
  assert.equal(clockCheck.evaluation.date, "2027-03-12");
  assert.doesNotMatch(clockCheck.evaluation.risks.join(" "), /weeknight/);
  assert.match(clockCheck.evaluation.assumptions.join(" "), /no timezone/);
  assert.equal(dateCheck.draftBlocked, null);
  assert.match(dateCheck.evaluation.assumptions.join(" "), /wasn't marked past or current/);
  assert.doesNotMatch(dateCheck.evaluation.risks.join(" "), /passed/);

  await client.managerSettings.create({ data: { artistId, timezone: "America/Chicago" } });
  const chicago = await coach.list(artistId, boundary);
  const chicagoClock = chicago.find(({ id }) => id === clock.reply.id);
  const chicagoDate = chicago.find(({ id }) => id === dated.reply.id);
  assert.equal(chicagoClock.evaluation.date, "2027-03-11");
  assert.match(chicagoClock.evaluation.risks.join(" "), /100 minutes each way on a weeknight/);
  assert.equal(chicagoDate.draftBlocked, null, "March 11 is still today in Chicago at this instant");

  await client.managerSettings.update({ where: { artistId }, data: { timezone: "UTC" } });
  const utc = (await coach.list(artistId, boundary)).find(({ id }) => id === dated.reply.id);
  assert.match(utc.draftBlocked, /passed/);
});

test("a tracked offer is one check on its deal, drafts in the venue's thread, and waits on one draft at a time", async () => {
  const { artistId, actor } = await band();
  await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 50000, approvedAt: now } });
  const body = "We can do $300 flat. March 13 works for us.";
  const seeded = await offer(artistId, { name: "Example Tracked Room", feeMinor: 30000, snippet: body });
  const track = (reply, text, at) => client.$transaction((tx) => deals.captureTrackedOffer(tx, artistId, reply,
    readCampaignReply({ fromEmail: reply.fromEmail, subject: reply.subject, body: text, receivedAt: reply.receivedAt }), actor, at));
  await track(seeded.reply, body, now);
  const deal = await client.dealOffer.findFirstOrThrow({ where: { artistId, opportunityId: seeded.opportunity.id } });
  const checks = async (at) => (await coach.list(artistId, at)).map(({ source, id, draftBlocked, draftWaiting, evaluation, version }) =>
    ({ key: [source, id], draftBlocked, draftWaiting, evaluation, version }));

  let listed = await checks(now);
  assert.deepEqual(listed.map(({ key }) => key), [["deal", deal.id]], "the reply and its tracked deal are one offer check");
  assert.equal(listed[0].draftBlocked, null);
  assert.deepEqual(listed[0].evaluation.nextStep, { kind: "counter", amountMinor: 50000 });
  const draft = await coach.prepare(artistId, "deal", deal.id, listed[0].version, actor, now);
  const review = await client.approvalRequest.findUniqueOrThrow({ where: { id: draft.approvalId } });
  assert.equal(review.payload.bookingReplyId, seeded.reply.id);
  assert.equal(review.payload.drafts[0].message.threadId, seeded.reply.providerThreadId, "the draft answers in the venue's thread");
  assert.equal((await checks(now))[0].draftWaiting, true);
  await assert.rejects(deals.prepareCounter(artistId, deal.id, { feeMinor: 60000 }, actor, now),
    (error) => error.status === 409 && /already waiting/.test(error.message));

  const later = new Date(now.getTime() + 60_000);
  const newerBody = "We can pay $400. March 13 still works.";
  const newer = await client.bookingReply.create({
    data: {
      artistId, recipientId: seeded.reply.recipientId, opportunityId: seeded.opportunity.id, providerMessageId: `example-${randomUUID()}`,
      providerThreadId: seeded.reply.providerThreadId, fromEmail: seeded.contact.email, subject: "Re: An offer", snippet: newerBody,
      receivedAt: later, proposedDate: day, proposedFeeMinor: 40000, proposedCurrency: "USD", intent: "offer"
    }
  });
  await track(newer, newerBody, later);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: draft.approvalId } })).status, "expired");
  listed = await checks(later);
  assert.deepEqual(listed.map(({ key, draftBlocked }) => [key, draftBlocked]), [[["deal", deal.id], null]], "the deal follows the newest offer in its thread");
  assert.equal(listed[0].evaluation.payout.lowMinor, 40000);

  await client.bookingReply.update({ where: { id: newer.id }, data: { processingStatus: "archived" } });
  listed = await checks(later);
  assert.deepEqual(listed.map(({ key, draftBlocked }) => [key, draftBlocked]), [[["deal", deal.id], null]], "archiving the reply keeps the deal's offer usable");
  assert.equal(listed[0].evaluation.payout.lowMinor, 40000);
  await coach.prepare(artistId, "deal", deal.id, listed[0].version, actor, later);
  await assert.rejects(deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, actor, later),
    (error) => error.status === 409 && /already waiting/.test(error.message));

  const latest = new Date(later.getTime() + 60_000);
  await client.bookingReply.create({
    data: {
      artistId, recipientId: seeded.reply.recipientId, opportunityId: seeded.opportunity.id, providerMessageId: `example-${randomUUID()}`,
      providerThreadId: seeded.reply.providerThreadId, fromEmail: seeded.contact.email, subject: "Re: An offer",
      snippet: "Can you send your stage plot?", receivedAt: latest, intent: "needs_info"
    }
  });
  const stale = (await checks(latest)).find(({ key }) => key[0] === "deal");
  assert.match(stale.draftBlocked, /Open the latest venue reply/, "a newer message in the thread still needs review first");
  assert.equal(await client.approvalRequest.count({ where: { artistId, status: { in: ["pending", "approved"] } } }), 1);
  assert.equal(await client.dealOffer.count({ where: { artistId, status: "accepted" } }), 0);
  assert.deepEqual(providerWork, []);
});

test("a counter on a booking-only deal is the waiting draft for that offer's check", async () => {
  const { artistId, actor } = await band();
  await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 50000, approvedAt: now } });
  const venue = await client.venue.create({
    data: { artistId, name: "Example Phone Room", city: "Example City", region: "Example Region", capacity: 100, driveMinutesFromBase: 0 }
  });
  const opportunity = await client.bookingOpportunity.create({
    data: { artistId, venueId: venue.id, title: "Example Phone Room show", stage: "offer", targetDate: day, proposedFeeMinor: 30000, proposedCurrency: "USD" }
  });
  const { deal } = await deals.start(artistId, { opportunityId: opportunity.id }, actor, now);
  await client.dealOffer.update({ where: { id: deal.id }, data: { buyerEmail: "booker-phone@example.test" } });
  assert.equal((await coach.list(artistId, now)).find(({ id }) => id === deal.id).draftWaiting, false);

  const counter = await deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, actor, now);
  const waiting = (await coach.list(artistId, now)).find(({ id }) => id === deal.id);
  assert.equal(waiting.draftWaiting, true, "the counter is this offer's waiting draft");
  await assert.rejects(coach.prepare(artistId, "deal", deal.id, waiting.version, actor, now),
    (error) => error.status === 409 && /already waiting/.test(error.message));
  assert.deepEqual((await client.approvalRequest.findMany({ where: { artistId }, select: { id: true } })).map(({ id }) => id), [counter.approval.id]);
  assert.deepEqual(providerWork.splice(0), ["notification"], "only the in-app approval notice; no provider was touched");
});

test("a newer offer expires a waiting counter draft for that booking", async () => {
  const { artistId, actor } = await band();
  await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 50000, approvedAt: now } });
  const seeded = await offer(artistId, { name: "Example Draft Room", feeMinor: 30000, snippet: "We can do $300 flat." });
  const check = (await coach.list(artistId, now)).find(({ id }) => id === seeded.reply.id);
  const draft = await coach.prepare(artistId, "campaign", seeded.reply.id, check.version, actor, now);
  await deals.start(artistId, { replyId: seeded.reply.id }, actor, now);
  const body = "We can pay $800.";
  const newer = await client.bookingReply.create({
    data: {
      artistId, recipientId: seeded.reply.recipientId, opportunityId: seeded.opportunity.id,
      providerMessageId: `example-${randomUUID()}`, providerThreadId: seeded.reply.providerThreadId,
      fromEmail: seeded.contact.email, subject: "A newer offer", snippet: body,
      receivedAt: new Date(now.getTime() + 60_000), proposedDate: day, proposedFeeMinor: 80000, proposedCurrency: "USD", intent: "offer"
    }
  });
  const read = readCampaignReply({ fromEmail: newer.fromEmail, subject: newer.subject, body, receivedAt: newer.receivedAt });
  await client.$transaction((tx) => deals.captureTrackedOffer(tx, artistId, newer, read, actor, new Date(now.getTime() + 60_000)));
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: draft.approvalId } })).status, "expired");
  assert.equal(await client.dealOffer.count({ where: { artistId, status: "accepted" } }), 0);
  assert.deepEqual(providerWork, []);
});

test("a chosen counter tier is recomputed on the server, stays at or above the approved floor, and waits as one draft", async () => {
  const { artistId, actor } = await band();
  const other = await band();
  await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 50000, approvedAt: now } });
  await client.bandMember.createMany({ data: [
    { artistId, name: "Example Singer", defaultSplitBasisPoints: 6000 },
    { artistId, name: "Example Drummer", defaultSplitBasisPoints: 4000 }
  ] });
  const flat = await offer(artistId, { name: "Example Counter Room", feeMinor: 30000, snippet: "We can do $300 flat." });

  const [check] = await coach.list(artistId, now);
  assert.equal(check.counters.status, "ready");
  assert.deepEqual(check.counters.options.map(({ tier, amountMinor, takeHomeMinor }) => [tier, amountMinor, takeHomeMinor]), [
    ["safe", 50000, 50000], ["target", 57500, 57500], ["stretch", 67500, 67500]
  ]);
  assert.deepEqual(check.counters.options[2].members, [{ name: "Example Singer", amountMinor: 40500 }, { name: "Example Drummer", amountMinor: 27000 }]);

  await assert.rejects(coach.prepareCounter(other.artistId, "campaign", flat.reply.id, check.version, "stretch", other.actor, now), (e) => e.status === 404);
  await client.bandBookingRules.update({ where: { artistId }, data: { approvedAt: null } });
  await assert.rejects(coach.prepareCounter(artistId, "campaign", flat.reply.id, check.version, "stretch", actor, now), (e) => e.status === 409);
  const [unapproved] = await coach.list(artistId, now);
  assert.match(unapproved.counters.reason, /owner to approve the fee floor/);
  await assert.rejects(coach.prepareCounter(artistId, "campaign", flat.reply.id, unapproved.version, "stretch", actor, now), /owner to approve/);
  await client.bandBookingRules.update({ where: { artistId }, data: { approvedAt: now } });
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);

  const prepared = await Promise.all([
    coach.prepareCounter(artistId, "campaign", flat.reply.id, check.version, "stretch", actor, now),
    coach.prepareCounter(artistId, "campaign", flat.reply.id, check.version, "stretch", actor, now)
  ]);
  assert.equal(prepared[0].approvalId, prepared[1].approvalId);
  assert.deepEqual(prepared.map(({ reused }) => reused).sort(), [false, true]);
  await assert.rejects(coach.prepareCounter(artistId, "campaign", flat.reply.id, check.version, "safe", actor, now), /already waiting/);
  await assert.rejects(coach.prepare(artistId, "campaign", flat.reply.id, check.version, actor, now), /already waiting/);

  const rows = await client.approvalRequest.findMany({ where: { artistId } });
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.deepEqual([row.status, row.actionType, row.executionAttemptedAt], ["pending", "outbound_email_batch", null]);
  assert.equal(row.title, "Review pay and contract terms · Stretch counter · Example Counter Room");
  assert.equal(row.payload.counterTier, "stretch");
  assert.equal(row.payload.counterAmountMinor, 67500);
  assert.equal(row.payload.campaign, undefined);
  const { message } = row.payload.drafts[0];
  assert.equal(message.to, flat.contact.email);
  assert.equal(message.threadId, flat.reply.providerThreadId);
  assert.equal(message.body, "Hi,\n\nThanks for the offer. Would you be open to a $675.00 guarantee for the band?");
  for (const internal of ["Example Singer", "$405.00", "$270.00", "Stretch", "floor", "forecast"]) assert.equal(`${message.subject}\n${message.body}`.includes(internal), false, internal);

  assert.equal((await coach.list(artistId, now))[0].draftWaiting, true);
  await assert.rejects(afterReview(approvals).approve(artistId, row.id, actor.actorLabel, actor.actorOperatorId, { send: true }), /Only a pending campaign pitch/);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "approval.created", aggregateId: row.id } }), 1);
  assert.deepEqual(providerWork, []);
});

for (const link of ["reply", "recipient", "prospect", "changed"]) {
  test(`reply claim: a mixed-case coach draft uses the current booking via ${link}`, async () => {
    const { artistId, actor } = await band();
    const { SimulatedMailbox } = await load("booking-agent/simulated-mailbox");
    const { mockAdapters } = await load("integrations/adapters/mock/mock-adapters");
    const gmail = new SimulatedMailbox();
    const executor = new ApprovalsService(prisma, audit, {
      resolveForArtist: async () => ({ ...mockAdapters, gmailSimulation: true, gmail }), artistHasGoogleConnection: async () => false
    }, { enqueueApprovalNotify: async () => undefined });
    await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 42737, approvedAt: now } });
    const flat = await offer(artistId, { name: "Example Room", feeMinor: 30000, snippet: "We can do $300 flat." });
    await client.contact.update({ where: { id: flat.contact.id }, data: { email: flat.contact.email.toUpperCase() } });
    if (link !== "reply") await client.bookingReply.update({ where: { id: flat.reply.id }, data: { opportunityId: null } });
    if (link === "prospect") await client.bookingCampaignRecipient.update({ where: { id: flat.reply.recipientId }, data: { opportunityId: null } });
    const [check] = await coach.list(artistId, now);
    const { approvalId } = await coach.prepare(artistId, "campaign", flat.reply.id, check.version, actor, now);
    await afterReview(executor).approve(artistId, approvalId, actor.actorLabel, actor.actorOperatorId);
    if (link === "changed") {
      const other = await client.bookingOpportunity.create({ data: { artistId, title: "Separate booking", stage: "offer" } });
      await client.bookingCampaignRecipient.update({ where: { id: flat.reply.recipientId }, data: { opportunityId: other.id } });
      await assert.rejects(afterReview(executor).executeApproved(artistId, approvalId, actor.actorLabel, { actorOperatorId: actor.actorOperatorId }), /conversation changed/i);
      assert.equal(gmail.outbound.size, 0);
      return;
    }
    await afterReview(executor).executeApproved(artistId, approvalId, actor.actorLabel, { actorOperatorId: actor.actorOperatorId });
    assert.deepEqual(gmail.messagesFor(flat.contact.email).map(row => [row.kind, row.threadId]), [["draft", flat.reply.providerThreadId]]);
    assert.equal(gmail.realProviderCalls, 0);
  });
}
