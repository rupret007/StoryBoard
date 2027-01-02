import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bookingCopyLintViolations, holdTaskKey, readCampaignReply } from "@storyboard/shared";
import { bookingRace } from "../helpers/booking-race.mjs";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, approvalsMod, opportunitiesMod, dealFlowMod, holdsMod, repliesMod, mailboxMod, mockMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/booking-opportunities.service.js"),
  load("booking/deal-flow.service.js"),
  load("booking/booking-holds.service.js"),
  load("booking/booking-replies.service.js"),
  load("booking-agent/simulated-mailbox.js"),
  load("integrations/adapters/mock/mock-adapters.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const holds = new holdsMod.BookingHoldsService(prisma);
const created = { artists: [], operators: [] };
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

async function band(label, { calendar = false } = {}) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Stalemate", slug: `example-deal-${label}-${suffix}` } });
  created.artists.push(artist.id);
  const operator = await client.operator.create({ data: { email: `owner-${suffix}@example.com` } });
  created.operators.push(operator.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  // The simulated mailbox stands in for Gmail: it records drafts and rejects any real provider call.
  const mailbox = new mailboxMod.SimulatedMailbox();
  const registry = { resolveForArtist: async () => ({ ...mockMod.mockAdapters, gmailSimulation: true, gmail: mailbox }), artistHasGoogleConnection: async () => false };
  const notifications = [];
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, {
    async enqueueApprovalNotify({ approvalId }) { notifications.push(approvalId); }
  });
  const opportunities = new opportunitiesMod.BookingOpportunitiesService(prisma, audit, calendar ? approvals : undefined);
  const deals = new dealFlowMod.DealFlowService(prisma, approvals, opportunities);
  const campaign = await client.bookingCampaign.create({
    data: { artistId: artist.id, name: "Example spring run", status: "active", subjectTemplate: "Booking — {{artistName}}", bodyTemplate: "Hi" }
  });
  const actor = { actorLabel: operator.email, actorOperatorId: operator.id };
  return { artist, operator, mailbox, approvals, deals, opportunities, campaign, actor, notifications };
}

/** A pitched venue with a booking, and its offer reply stored the way reply sync and analysis store it. */
async function offerReply(ctx, name, { feeMinor = 40000, date = "2027-03-13", linked = true, stage = "outreach", conditions = "Two sets, house backline" } = {}) {
  const artistId = ctx.artist.id;
  const venue = await client.venue.create({ data: { artistId, name, city: "Example City" } });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: `${name} show`, stage } });
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  const contact = await client.contact.create({ data: { artistId, fullName: `${name} Booker`, email: `${slug}@example.com` } });
  const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id, venueId: venue.id } });
  const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: ctx.campaign.id, prospectId: prospect.id, contactId: contact.id, status: "replied", opportunityId: opportunity.id } });
  const reply = await client.bookingReply.create({
    data: {
      artistId, recipientId: recipient.id, providerMessageId: `example-${randomUUID()}`, providerThreadId: `example-thread-${recipient.id}`,
      fromEmail: contact.email, subject: "Re: Booking — Stalemate", snippet: `${name} made an offer`, receivedAt: new Date(),
      intent: "offer", processingStatus: "unread", analyzedAt: new Date(),
      proposedFeeMinor: feeMinor, proposedCurrency: "usd", proposedDate: date ? new Date(`${date}T12:00:00.000Z`) : null, materialConditions: conditions,
      opportunityId: linked ? opportunity.id : null
    }
  });
  return { venue, opportunity, contact, reply };
}

const dealTasks = (artistId, dealId) => client.task.findMany({ where: { artistId, sourceKey: { startsWith: `deal-flow:${dealId}:` } }, orderBy: { sourceKey: "asc" } });

function captureTrackedOffer(ctx, reply, body) {
  const read = readCampaignReply({ fromEmail: reply.fromEmail, subject: reply.subject, body, receivedAt: reply.receivedAt });
  return client.$transaction((tx) => ctx.deals.captureTrackedOffer(tx, ctx.artist.id, reply, read, ctx.actor));
}

test("tracked offers update one deal, protect second hold, and book reviewed revised terms", async () => {
  const ctx = await band("campaign");
  const artistId = ctx.artist.id;
  const { opportunity, contact, reply: original } = await offerReply(ctx, "Example Sparrow Room");
  await client.bookingReply.delete({ where: { id: original.id } });
  await client.bookingCampaignRecipient.update({ where: { id: original.recipientId }, data: { status: "sent" } });
  await client.bookingOpportunity.update({ where: { id: opportunity.id }, data: { proposedFeeMinor: 40_000 } });
  const pitch = await client.approvalRequest.create({ data: {
    artistId, title: "Example pitch", status: "executed", actionType: "outbound_email_send_batch", payload: {}
  } });
  await client.bookingCampaignDelivery.create({ data: {
    artistId, approvalId: pitch.id, recipientId: original.recipientId, status: "sent",
    providerMessageId: "example-pitch", providerThreadId: original.providerThreadId, sentAt: new Date()
  } });
  await client.integrationConnection.create({ data: {
    artistId, provider: "google", status: "active", accountLabel: "band@example.test",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"]
  } });
  const messages = [];
  const showDay = new Date(Date.now() + 45 * 86_400_000).toISOString().slice(0, 10);
  const addReply = (bodyText) => messages.push({
    messageId: `example-reply-${messages.length}`, threadId: original.providerThreadId,
    fromEmail: contact.email, subject: "Re: Booking", bodyText,
    receivedAt: new Date(Date.now() + messages.length * 1000).toISOString(), isFromUser: false
  });
  const replies = new repliesMod.BookingRepliesService(prisma, { get: (key) => key === "GMAIL_REPLY_SYNC_ENABLED" }, {
    artistHasGoogleConnection: async (id) => id === artistId,
    resolveForArtist: async () => ({ gmail: { mode: "real", getTrackedThread: async () => messages } })
  }, audit, ctx.approvals, holds, ctx.deals);

  addReply(`You have 2nd hold on ${showDay}. We can pay $500.`);
  assert.equal((await replies.sync(artistId)).created, 1);
  const [offer] = await ctx.deals.list(artistId);
  assert.equal(offer.offer.feeMinor, 50_000);
  assert.equal(offer.offer.date, showDay);
  assert.equal(offer.status, "proposed");
  assert.equal(offer.opportunity.stage, "offer");
  const taskKeys = () => dealTasks(artistId, offer.id).then((tasks) => tasks.map((task) => task.sourceKey.split(":").at(-1)));
  assert.deepEqual(await taskKeys(), ["advance_details", "agreement", "confirm_date", "decide", "deposit_terms", "review", "w9"]);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1, "review tasks do not send or prepare an acceptance");
  const expiresOn = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  await holds.place(artistId, opportunity.id, { date: showDay, expiresOn }, ctx.actor);

  addReply(`You have 2nd hold on ${showDay}. New deal is 80/20 after costs.`);
  assert.equal((await replies.sync(artistId)).created, 1);
  assert.equal((await replies.sync(artistId)).created, 0);
  const [revised] = await ctx.deals.list(artistId);
  assert.equal(revised.id, offer.id);
  assert.notEqual(revised.updatedAt, offer.updatedAt);
  assert.equal(revised.offer.feeMinor, null);
  assert.equal(revised.terms, null, "door wording is not promoted into contract terms");
  assert.equal(revised.materialConditions, "80/20 after costs");
  assert.equal((await taskKeys()).length, 7);
  assert.equal(await client.dealMemo.count({ where: { dealOfferId: offer.id } }), 2);
  await assert.rejects(ctx.deals.accept(artistId, offer.id, { basis: "their_offer", expectedUpdatedAt: offer.updatedAt }, ctx.actor), /offer changed/i);
  const reviewed = { basis: "their_offer", expectedUpdatedAt: revised.updatedAt };
  await assert.rejects(ctx.deals.accept(artistId, offer.id, reviewed, ctx.actor), /second hold/);
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);

  addReply(`You're confirmed for ${showDay}.`);
  assert.equal((await replies.sync(artistId)).created, 1);
  addReply(`${showDay} is already booked.`);
  assert.equal((await replies.sync(artistId)).created, 1);
  await assert.rejects(ctx.deals.accept(artistId, offer.id, reviewed, ctx.actor), /venue says this date is unavailable/i);
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
  addReply(`You're confirmed for ${showDay}.`);
  assert.equal((await replies.sync(artistId)).created, 1);
  await assert.rejects(ctx.deals.accept(artistId, offer.id, reviewed, ctx.actor), /conversation changed/i);
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
  const [current] = await replies.list(artistId);
  assert.equal(current.providerMessageId, messages.at(-1).messageId);
  const booked = await ctx.deals.accept(artistId, offer.id, { ...reviewed, reviewedReplyId: current.id }, ctx.actor);
  assert.equal(booked.approval.payload.bookingReplyId, current.id);
  assert.equal(booked.opportunity.stage, "confirmed");
  assert.equal(booked.opportunity.holdExpiresOn, null);
  assert.equal(booked.event.guaranteeMinor, null);
  assert.equal(booked.deal.terms, null, "accepting does not turn venue wording into contract terms");
  assert.equal(booked.deal.eventId, booked.event.id);
  assert.equal(booked.approval.actionType, "outbound_email_batch");
  assert.equal(booked.approval.status, "pending");
  const checklist = await dealTasks(artistId, offer.id);
  assert.ok(checklist.every((task) => task.eventId === booked.event.id));
  assert.equal(checklist.find((task) => task.sourceKey.endsWith(":confirm_date")).status, "done");
  assert.equal(checklist.find((task) => task.sourceKey.endsWith(":w9")).status, "todo");
  assert.deepEqual(ctx.mailbox.messagesFor(contact.email), []);
});

test("tracked offer titles fall back to the local booking when a legacy link points to a foreign venue", async () => {
  const ctx = await band("legacy-local");
  const other = await band("legacy-foreign");
  const { opportunity, reply } = await offerReply(ctx, "Example Local Hall");
  const venue = await client.venue.create({ data: { artistId: other.artist.id, name: "Example Foreign Hall", city: "Example City" } });
  await client.bookingOpportunity.update({ where: { id: opportunity.id }, data: { venueId: venue.id } });

  const { deal } = await captureTrackedOffer(ctx, reply, "We can pay $500.");
  assert.equal(deal.title, `${opportunity.title} offer`);
  const tasks = await dealTasks(ctx.artist.id, deal.id);
  assert.equal(tasks.length, 7);
  assert.ok(tasks.every(({ title }) => title.endsWith(`: ${opportunity.title}`)));
});

for (const amount of ["-300 bucks", "$21,474,836.48"]) {
  test(`tracked offer capture saves ${amount} for review without a numeric fee`, async () => {
    const ctx = await band("fee-review");
    const { opportunity, reply } = await offerReply(ctx, "Example Fee Hall");
    await client.bookingOpportunity.update({ where: { id: opportunity.id }, data: { proposedFeeMinor: 40_000 } });

    const { deal } = await captureTrackedOffer(ctx, reply, `We can pay ${amount}.`);
    assert.equal(deal.status, "proposed");
    assert.equal(deal.offerAmountMinor, null);
    assert.equal(deal.terms, null);
    const [listed] = await ctx.deals.list(ctx.artist.id);
    assert.ok(listed.materialConditions?.includes(amount));
    assert.equal((await dealTasks(ctx.artist.id, deal.id)).length, 7);
    assert.equal(await client.approvalRequest.count({ where: { artistId: ctx.artist.id } }), 0);
  });
}

test("an offer reply becomes one deal with review tasks and moves the booking to offer", async () => {
  const ctx = await band("a");
  const other = await band("b");
  const { opportunity, reply } = await offerReply(ctx, "Example Hall");
  const artistId = ctx.artist.id;

  const started = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);
  assert.equal(started.reused, false);
  const deal = await client.dealOffer.findUniqueOrThrow({ where: { id: started.deal.id } });
  assert.equal(deal.status, "proposed");
  assert.equal(deal.opportunityId, opportunity.id);
  assert.equal(deal.offerAmountMinor, 40000);
  assert.equal(deal.currency, "USD");
  assert.equal(deal.performanceDate.toISOString(), "2027-03-13T12:00:00.000Z");
  assert.equal(deal.terms, null, "reply conditions stay off the contract terms");
  assert.equal(deal.buyerEmail, "example-hall@example.com");
  assert.equal(deal.title, "Example Hall offer");
  assert.equal(await client.dealMemo.count({ where: { dealOfferId: deal.id } }), 1);
  assert.deepEqual((await dealTasks(artistId, deal.id)).map((task) => [task.sourceKey.split(":").pop(), task.status, task.opportunityId]), [
    ["decide", "todo", opportunity.id], ["review", "todo", opportunity.id]
  ]);
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } })).stage, "offer", "a recorded offer moves the booking forward");
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: deal.id, action: "deal.started" } }), 1);

  const again = await ctx.deals.start(artistId, { opportunityId: opportunity.id }, ctx.actor);
  assert.equal(again.reused, true);
  assert.equal(again.deal.id, deal.id);
  assert.equal(await client.dealOffer.count({ where: { artistId } }), 1, "one open deal per booking");
  assert.equal((await dealTasks(artistId, deal.id)).length, 2, "no duplicate tasks");

  await assert.rejects(other.deals.start(other.artist.id, { replyId: reply.id }, other.actor), (error) => error.status === 404);
  await assert.rejects(other.deals.start(other.artist.id, { opportunityId: opportunity.id }, other.actor), (error) => error.status === 404);
  assert.deepEqual(await other.deals.list(other.artist.id), []);
  const listed = await ctx.deals.list(artistId);
  assert.deepEqual(listed.map((row) => [row.id, row.status, row.hasBuyerEmail, row.replyId]), [[deal.id, "proposed", true, reply.id]]);
  assert.deepEqual(listed[0].offer, { feeMinor: 40000, currency: "USD", date: "2027-03-13" });
  assert.equal(listed[0].materialConditions, "Two sets, house backline");

  const unlinked = await offerReply(ctx, "Example Room", { linked: false });
  await assert.rejects(ctx.deals.start(artistId, { replyId: unlinked.reply.id }, ctx.actor), /Link this reply to a booking first/);
  const closed = await offerReply(ctx, "Example Annex", { stage: "closed" });
  await assert.rejects(ctx.deals.start(artistId, { replyId: closed.reply.id }, ctx.actor), /closed/);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("a counter is one pending Gmail-draft approval in the thread; accepting it books the show", async () => {
  const ctx = await band("c");
  const other = await band("d");
  const { opportunity, reply } = await offerReply(ctx, "Example Club");
  const artistId = ctx.artist.id;
  const { deal } = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);

  await assert.rejects(other.deals.prepareCounter(other.artist.id, deal.id, { feeMinor: 50000 }, other.actor), (error) => error.status === 404);
  const countered = await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000, date: "2027-03-20" }, ctx.actor);
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: countered.approval.id } });
  assert.equal(approval.status, "pending", "a person still approves it");
  assert.equal(approval.actionType, "outbound_email_batch", "counters are Gmail drafts, never direct sends");
  assert.equal(approval.executionAttemptedAt, null);
  assert.equal(approval.opportunityId, opportunity.id);
  assert.equal(approval.payload.bookingReplyId, reply.id, "the reply queue shows it as waiting");
  const message = approval.payload.drafts[0].message;
  assert.equal(message.to, "example-club@example.com");
  assert.equal(message.threadId, reply.providerThreadId);
  assert.equal(message.subject, "Re: Booking — Stalemate");
  assert.match(message.body, /Could we settle on \$500\.00 rather than \$400\.00\?/);
  assert.deepEqual(bookingCopyLintViolations(message.body), []);
  assert.deepEqual(ctx.mailbox.messagesFor("example-club@example.com"), [], "preparing never touches the mailbox");
  assert.equal((await client.dealOffer.findUniqueOrThrow({ where: { id: deal.id } })).status, "negotiating");
  assert.equal((await ctx.deals.list(artistId))[0].counterWaiting, true);

  await assert.rejects(ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 45000 }, ctx.actor), /already waiting in Approvals/);
  await assert.rejects(ctx.deals.accept(artistId, deal.id, { basis: "our_counter" }, ctx.actor), /has not gone out yet/);
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } })).stage, "offer", "nothing booked yet");

  // A person approved and ran the counter; the venue said yes.
  await client.approvalRequest.update({ where: { id: approval.id }, data: { status: "executed", executionAttemptedAt: new Date() } });
  assert.equal((await ctx.deals.list(artistId))[0].counterWaiting, false);
  await assert.rejects(other.deals.accept(other.artist.id, deal.id, { basis: "our_counter" }, other.actor), (error) => error.status === 404);
  const scheduled = await client.bandEvent.create({ data: {
    artistId, opportunityId: opportunity.id, type: "gig", status: "hold", title: opportunity.title,
    startsAt: new Date("2027-03-20T12:00:00.000Z"), endsAt: new Date("2027-03-20T14:00:00.000Z"), timezone: "UTC"
  } });
  const accepted = await ctx.deals.accept(artistId, deal.id, { basis: "our_counter" }, ctx.actor);

  const booked = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } });
  assert.equal(booked.stage, "confirmed");
  assert.equal(booked.proposedFeeMinor, 50000);
  const event = await client.bandEvent.findUniqueOrThrow({ where: { opportunityId: opportunity.id } });
  assert.equal(event.id, scheduled.id);
  assert.equal(event.status, "confirmed");
  assert.equal(event.startsAt.toISOString(), "2027-03-20T12:00:00.000Z", "the counter's date");
  assert.deepEqual(event.endsAt, scheduled.endsAt);
  assert.equal(event.guaranteeMinor, 50000, "the counter's fee");
  const row = await client.dealOffer.findUniqueOrThrow({ where: { id: deal.id } });
  assert.equal(row.status, "accepted");
  assert.ok(row.acceptedAt);
  assert.equal(row.eventId, event.id);
  assert.equal(row.offerAmountMinor, 50000);
  const tasks = await dealTasks(artistId, deal.id);
  assert.deepEqual(tasks.map((task) => [task.sourceKey.split(":").pop(), task.status]), [["agreement", "todo"], ["decide", "done"], ["review", "done"]]);
  assert.ok(await client.task.count({ where: { artistId, sourceKey: { startsWith: `booked-checklist:${opportunity.id}:` } } }) >= 5, "the show checklist from Booked it");
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: opportunity.id, action: "booking.booked" } }), 1);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: deal.id, action: "deal.accepted" } }), 1);

  const acceptance = await client.approvalRequest.findUniqueOrThrow({ where: { id: accepted.approval.id } });
  assert.equal(acceptance.status, "pending");
  assert.equal(acceptance.actionType, "outbound_email_batch");
  assert.match(acceptance.payload.drafts[0].message.body, /glad to confirm the show for Saturday, March 20, 2027 at \$500\.00/);
  assert.deepEqual(bookingCopyLintViolations(acceptance.payload.drafts[0].message.body), []);
  assert.deepEqual(ctx.mailbox.messagesFor("example-club@example.com"), []);

  await assert.rejects(ctx.deals.accept(artistId, deal.id, { basis: "their_offer" }, ctx.actor), /already accepted/);
  await assert.rejects(ctx.deals.pass(artistId, deal.id, ctx.actor), /already accepted/);
  await assert.rejects(ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 1 }, ctx.actor), /already accepted/);
  await assert.rejects(ctx.deals.start(artistId, { opportunityId: opportunity.id }, ctx.actor), /already has an accepted deal/);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 2, "one counter and one acceptance, nothing else");
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("accepting is refused cleanly without a date or on a day already booked, and changes nothing", async () => {
  const ctx = await band("e");
  const artistId = ctx.artist.id;
  const undated = await offerReply(ctx, "Example Bar", { date: null });
  const { deal: undatedDeal } = await ctx.deals.start(artistId, { replyId: undated.reply.id }, ctx.actor);
  await assert.rejects(ctx.deals.accept(artistId, undatedDeal.id, { basis: "their_offer" }, ctx.actor), /Add the show date/);
  await assert.rejects(ctx.deals.accept(artistId, undatedDeal.id, { basis: "our_counter" }, ctx.actor), /no counter/);

  await client.bandEvent.create({ data: { artistId, type: "gig", status: "confirmed", title: "Another show", startsAt: new Date("2027-04-10T20:00:00.000Z") } });
  const clash = await offerReply(ctx, "Example Lounge", { date: "2027-04-10" });
  const { deal } = await ctx.deals.start(artistId, { replyId: clash.reply.id }, ctx.actor);
  await assert.rejects(ctx.deals.accept(artistId, deal.id, { basis: "their_offer" }, ctx.actor), /Another show is already booked that day/);
  assert.equal((await client.dealOffer.findUniqueOrThrow({ where: { id: deal.id } })).status, "proposed");
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: clash.opportunity.id } })).stage, "offer");
  assert.equal(await client.bandEvent.count({ where: { opportunityId: clash.opportunity.id } }), 0);
  assert.deepEqual((await dealTasks(artistId, deal.id)).map((task) => task.status), ["todo", "todo"]);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "a refused accept prepares nothing");
});

test("a date-only confirmed booking can accept a deal on its recorded day", async () => {
  const ctx = await band("date-only");
  const artistId = ctx.artist.id;
  const date = "2027-04-10";
  const { opportunity, reply } = await offerReply(ctx, "Example Hall", { date });
  const { deal } = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);
  const booked = await ctx.opportunities.booked(artistId, opportunity.id, { date }, ctx.actor.actorLabel, ctx.actor.actorOperatorId);
  assert.equal(booked.event.startsAt, null);

  await client.dealOffer.update({ where: { id: deal.id }, data: { performanceDate: new Date("2027-04-11T12:00:00Z") } });
  await assert.rejects(ctx.deals.accept(artistId, deal.id, { basis: "their_offer" }, ctx.actor), /already confirmed for a different date/);
  await client.dealOffer.update({ where: { id: deal.id }, data: { performanceDate: booked.opportunity.targetDate } });

  const accepted = await ctx.deals.accept(artistId, deal.id, { basis: "their_offer" }, ctx.actor);
  assert.equal(accepted.deal.eventId, booked.event.id);
  assert.equal(accepted.event.startsAt, null);
  assert.equal(accepted.approval.status, "pending");
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("passing closes the deal without sending, and a booking-only deal never drafts to nobody", async () => {
  const ctx = await band("f");
  const artistId = ctx.artist.id;
  const { opportunity, reply } = await offerReply(ctx, "Example Theater");
  const { deal } = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);
  await ctx.deals.pass(artistId, deal.id, ctx.actor);
  assert.equal((await client.dealOffer.findUniqueOrThrow({ where: { id: deal.id } })).status, "declined");
  assert.deepEqual((await dealTasks(artistId, deal.id)).map((task) => task.status), ["done", "done"]);
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } })).stage, "offer", "closing the booking stays a person's call");
  await assert.rejects(ctx.deals.pass(artistId, deal.id, ctx.actor), /already declined/);
  assert.deepEqual(await ctx.deals.list(artistId), []);

  const venue = await client.venue.create({ data: { artistId, name: "Example Patio", city: "Example City" } });
  const handOffer = await client.bookingOpportunity.create({
    data: { artistId, venueId: venue.id, title: "Example Patio show", stage: "conversation", proposedFeeMinor: 30000, proposedCurrency: "USD", targetDate: new Date("2027-05-01T12:00:00.000Z") }
  });
  const { deal: handDeal } = await ctx.deals.start(artistId, { opportunityId: handOffer.id }, ctx.actor);
  assert.equal(handDeal.buyerEmail, null);
  await assert.rejects(ctx.deals.prepareCounter(artistId, handDeal.id, { feeMinor: 35000 }, ctx.actor), /Add the venue's email/);
  const accepted = await ctx.deals.accept(artistId, handDeal.id, { basis: "their_offer" }, ctx.actor);
  assert.equal(accepted.approval, null, "no email on file: nothing to draft");
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: handOffer.id } })).stage, "confirmed");
  assert.equal((await client.bandEvent.findUniqueOrThrow({ where: { opportunityId: handOffer.id } })).guaranteeMinor, 30000);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);
});

test("passing on a held offer releases the night for another booking by the same band", async () => {
  const ctx = await band("pass-hold");
  const artistId = ctx.artist.id;
  const day = (ahead) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
  const date = day(21);
  const expiresOn = day(7);
  const first = await offerReply(ctx, "Example First Room", { date });
  const second = await offerReply(ctx, "Example Second Room", { date });
  const replies = new repliesMod.BookingRepliesService(prisma, null, null, audit, ctx.approvals, holds);
  const placeHold = (reply) => replies.placeHold(artistId, reply.id, { date, expiresOn }, ctx.actor.actorLabel, ctx.actor.actorOperatorId);
  await placeHold(first.reply);
  const { deal } = await ctx.deals.start(artistId, { replyId: first.reply.id }, ctx.actor);
  await assert.rejects(placeHold(second.reply), /Example First Room show \(On hold\)/);

  const passed = await ctx.deals.pass(artistId, deal.id, ctx.actor);
  assert.equal(passed.deal.status, "declined");
  const next = await placeHold(second.reply);
  assert.equal(next.opportunity.stage, "hold");
  const released = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: first.opportunity.id } });
  assert.equal(released.stage, "offer");
  assert.equal(released.holdExpiresOn, null);
  const task = await client.task.findFirstOrThrow({ where: { artistId, sourceKey: holdTaskKey(first.opportunity.id, expiresOn) } });
  assert.equal(task.status, "done");
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: first.opportunity.id, action: "booking.hold_released" } }), 1);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("open offers carry a rules check and a same-night comparison; other bands' rules never apply", async () => {
  const ctx = await band("check");
  const other = await band("check-other");
  const artistId = ctx.artist.id;
  await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 45000, preferredNights: [6] } });
  await client.bandBookingRules.create({ data: { artistId: other.artist.id, feeFloorMinor: 10, approvedAt: new Date() } });
  const low = await offerReply(ctx, "Example Low Hall", { feeMinor: 30000 });
  const high = await offerReply(ctx, "Example High Hall", { feeMinor: 50000 });
  const lowDeal = await ctx.deals.start(artistId, { replyId: low.reply.id }, ctx.actor);
  const highDeal = await ctx.deals.start(artistId, { replyId: high.reply.id }, ctx.actor);

  const listed = await ctx.deals.list(artistId);
  const byId = Object.fromEntries(listed.map((row) => [row.id, row.check]));
  const lowCheck = byId[lowDeal.deal.id];
  assert.equal(lowCheck.needsPerson, true);
  assert.equal(lowCheck.rulesUnapproved, true, "rules exist but no owner approved them");
  assert.equal(lowCheck.checks.find((check) => check.rule === "fee_floor").status, "warn");
  assert.equal(lowCheck.checks.find((check) => check.rule === "night").status, "ok");
  assert.deepEqual(lowCheck.sameNight.map((row) => row.title), ["Example High Hall offer"]);
  assert.equal(lowCheck.highestForNight, false);
  assert.deepEqual([lowCheck.counter.reason, lowCheck.counter.feeMinor], ["same_night", 50000]);
  assert.equal(byId[highDeal.deal.id].highestForNight, true);
  assert.equal(byId[highDeal.deal.id].counter, null, "above the floor and highest for the night");

  await ctx.deals.pass(artistId, highDeal.deal.id, ctx.actor);
  const afterPass = Object.fromEntries((await ctx.deals.list(artistId)).map((row) => [row.id, row.check]));
  assert.deepEqual([afterPass[lowDeal.deal.id].counter.reason, afterPass[lowDeal.deal.id].counter.feeMinor], ["fee_floor", 45000], "a passed offer is no longer compared");
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "checking never prepares anything");
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});


test("open offers carry net math: past travel here beats the drive estimate, members split the rest, and a short net suggests a counter", async () => {
  const ctx = await band("net");
  const artistId = ctx.artist.id;
  await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 40000 } });
  await client.bandMember.createMany({ data: [
    { artistId, name: "Example Drummer" }, { artistId, name: "Example Singer" }, { artistId, name: "Example Former", active: false }
  ] });
  const played = await offerReply(ctx, "Example Played Hall", { feeMinor: 45000 });
  await client.venue.update({ where: { id: played.venue.id }, data: { driveMinutesFromBase: 200 } });
  const show = await client.bandEvent.create({
    data: { artistId, type: "gig", title: "Example past show", status: "completed", venueId: played.venue.id, startsAt: new Date("2026-09-12T02:00:00.000Z") }
  });
  await client.expense.createMany({ data: [
    { artistId, eventId: show.id, category: "Travel", description: "Gas", amountMinor: 6000, incurredAt: new Date("2026-09-12T00:00:00.000Z") },
    { artistId, eventId: show.id, category: "tolls", description: "Tolls", amountMinor: 2000, incurredAt: new Date("2026-09-12T00:00:00.000Z") },
    { artistId, eventId: show.id, category: "Food", description: "Dinner", amountMinor: 5000, incurredAt: new Date("2026-09-12T00:00:00.000Z") }
  ] });
  const drive = await offerReply(ctx, "Example Drive Hall", { feeMinor: 80000, date: "2027-03-20" });
  await client.venue.update({ where: { id: drive.venue.id }, data: { driveMinutesFromBase: 60 } });
  const playedDeal = await ctx.deals.start(artistId, { replyId: played.reply.id }, ctx.actor);
  const driveDeal = await ctx.deals.start(artistId, { replyId: drive.reply.id }, ctx.actor);

  const byId = Object.fromEntries((await ctx.deals.list(artistId)).map((row) => [row.id, row.net]));
  const short = byId[playedDeal.deal.id];
  assert.equal(short.travelSource, "past_show");
  assert.equal(short.travelMinor, 8000, "travel and tolls count; dinner does not");
  assert.equal(short.netMinor, 37000);
  assert.deepEqual(short.members.map((row) => [row.name, row.amountMinor]), [["Example Drummer", 18500], ["Example Singer", 18500]], "inactive members get no share");
  assert.equal(short.status, "below_floor");
  assert.equal(short.counterFeeMinor, 50000);
  assert.match(short.counterReason, /your floor of \$400\.00 plus \$80\.00 travel/);
  const ok = byId[driveDeal.deal.id];
  assert.equal(ok.travelSource, "drive_estimate");
  assert.equal(ok.travelMinor, 8400);
  assert.equal(ok.status, "above_floor");
  assert.equal(ok.counterFeeMinor, null);
  assert.deepEqual(bookingCopyLintViolations([short.summary, short.travelReason, short.counterReason, ok.summary].join(" ")), []);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "net math never prepares anything");
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("a newer offer withdraws a waiting counter and leaves a sent counter recorded", async () => {
  const ctx = await band("supersede");
  const artistId = ctx.artist.id;
  const { reply } = await offerReply(ctx, "Example Newer Hall");
  const { deal } = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);
  const countered = await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, ctx.actor);
  assert.equal((await ctx.deals.list(artistId))[0].counterWaiting, true);

  const newerReply = async (body, feeMinor) => {
    const row = await client.bookingReply.create({
      data: {
        artistId, recipientId: reply.recipientId, opportunityId: reply.opportunityId,
        providerMessageId: `example-${randomUUID()}`, providerThreadId: reply.providerThreadId,
        fromEmail: reply.fromEmail, fromName: "Example Booker", subject: reply.subject, snippet: body,
        receivedAt: new Date(Date.now() + 60_000), intent: "offer", processingStatus: "unread",
        proposedFeeMinor: feeMinor, proposedCurrency: "USD"
      }
    });
    await captureTrackedOffer(ctx, row, body);
    return row;
  };
  await newerReply("We can pay $700.", 70000);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: countered.approval.id } })).status, "expired");
  const withdrawn = await client.auditEvent.findFirstOrThrow({
    where: { artistId, aggregateId: deal.id, action: "deal.offer_updated" }, orderBy: { createdAt: "asc" }
  });
  assert.equal(withdrawn.metadata.withdrewCounter, true);
  assert.deepEqual(withdrawn.metadata.expiredApprovalIds, [countered.approval.id]);
  const [revised] = await ctx.deals.list(artistId);
  assert.equal(revised.status, "proposed");
  assert.equal(revised.counter, null);
  assert.equal(revised.counterWaiting, false);
  assert.equal(revised.offer.feeMinor, 70000);
  assert.equal(revised.terms, null);
  const replacement = await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 75000 }, ctx.actor);
  assert.notEqual(replacement.approval.id, countered.approval.id);
  assert.equal(replacement.approval.status, "pending");

  await client.approvalRequest.update({ where: { id: replacement.approval.id }, data: { status: "executed", executionAttemptedAt: new Date() } });
  const sentAt = new Date(Date.now() + 120_000);
  const followUp = await client.bookingReply.create({
    data: {
      artistId, recipientId: reply.recipientId, opportunityId: reply.opportunityId,
      providerMessageId: `example-${randomUUID()}`, providerThreadId: reply.providerThreadId,
      fromEmail: reply.fromEmail, subject: reply.subject, snippet: "We can pay $800.",
      receivedAt: sentAt, intent: "offer", processingStatus: "unread", proposedFeeMinor: 80000, proposedCurrency: "USD"
    }
  });
  await captureTrackedOffer(ctx, followUp, "We can pay $800.");
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: replacement.approval.id } })).status, "executed");
  const [afterSend] = await ctx.deals.list(artistId);
  assert.equal(afterSend.status, "negotiating");
  assert.equal(afterSend.counter.feeMinor, 75000);
  assert.equal(afterSend.counterWaiting, false);
  assert.equal(afterSend.offer.feeMinor, 80000);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("a newer offer leaves an approved in-flight counter for reconciliation and still expires a waiting draft", async () => {
  const ctx = await band("inflight");
  const artistId = ctx.artist.id;
  const { reply, opportunity } = await offerReply(ctx, "Example In Flight Hall");
  const { deal } = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);
  const countered = await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, ctx.actor);
  const attemptedAt = new Date();
  await client.approvalRequest.update({
    where: { id: countered.approval.id },
    data: { status: "approved", executionAttemptedAt: attemptedAt }
  });
  const waiting = await client.approvalRequest.create({
    data: {
      artistId, opportunityId: opportunity.id, title: "Waiting offer check", status: "pending",
      actionType: "outbound_email_batch",
      payload: { offerCoachKey: `campaign:${reply.id}`, bookingReplyId: reply.id, drafts: [] }
    }
  });
  const newer = await client.bookingReply.create({
    data: {
      artistId, recipientId: reply.recipientId, opportunityId: reply.opportunityId,
      providerMessageId: `example-${randomUUID()}`, providerThreadId: reply.providerThreadId,
      fromEmail: reply.fromEmail, subject: reply.subject, snippet: "We can pay $700.",
      receivedAt: new Date(Date.now() + 60_000), intent: "offer", processingStatus: "unread",
      proposedFeeMinor: 70000, proposedCurrency: "USD"
    }
  });
  await captureTrackedOffer(ctx, newer, "We can pay $700.");
  const inflight = await client.approvalRequest.findUniqueOrThrow({ where: { id: countered.approval.id } });
  assert.equal(inflight.status, "approved");
  assert.ok(inflight.executionAttemptedAt);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: waiting.id } })).status, "expired");
  const updated = await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: deal.id, action: "deal.offer_updated" } });
  assert.equal(updated.metadata.withdrewCounter, false);
  assert.deepEqual(updated.metadata.expiredApprovalIds, [waiting.id], "the audit names drafts expired without a counter");
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("deciding an offer withdraws drafts still waiting to answer it, and the audit names them", async () => {
  const ctx = await band("decide");
  const artistId = ctx.artist.id;
  const draft = (opportunity, reply, payload) => client.approvalRequest.create({
    data: {
      artistId, opportunityId: opportunity.id, title: "Example draft", status: "pending", actionType: "outbound_email_batch",
      payload: { bookingReplyId: reply.id, drafts: [], ...payload }
    }
  });
  const status = async (id) => (await client.approvalRequest.findUniqueOrThrow({ where: { id } })).status;
  const audited = async (dealId, action) => (await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: dealId, action } })).metadata;

  const passing = await offerReply(ctx, "Example Pass Hall", { date: "2027-04-03" });
  const { deal: passed } = await ctx.deals.start(artistId, { replyId: passing.reply.id }, ctx.actor);
  const counter = await ctx.deals.prepareCounter(artistId, passed.id, { feeMinor: 50000 }, ctx.actor);
  const offerCheck = await draft(passing.opportunity, passing.reply, { offerCoachKey: `campaign:${passing.reply.id}` });
  const confirmation = await draft(passing.opportunity, passing.reply, {});
  await ctx.deals.pass(artistId, passed.id, ctx.actor);
  assert.equal(await status(counter.approval.id), "expired", "a counter cannot go out after the band passed");
  assert.equal(await status(offerCheck.id), "expired");
  assert.equal(await status(confirmation.id), "pending", "drafts that do not answer this offer stay for a person to decide");
  assert.deepEqual((await audited(passed.id, "deal.passed")).expiredApprovalIds.toSorted(), [counter.approval.id, offerCheck.id].toSorted());

  const accepting = await offerReply(ctx, "Example Accept Hall", { date: "2027-04-10" });
  const { deal: accepted } = await ctx.deals.start(artistId, { replyId: accepting.reply.id }, ctx.actor);
  const staleCounter = await ctx.deals.prepareCounter(artistId, accepted.id, { feeMinor: 60000 }, ctx.actor);
  const booked = await ctx.deals.accept(artistId, accepted.id, { basis: "their_offer" }, ctx.actor);
  assert.equal(await status(staleCounter.approval.id), "expired", "a counter cannot go out after the band took their offer");
  assert.equal(await status(booked.approval.id), "pending", "the acceptance draft still waits for a person");
  assert.deepEqual((await audited(accepted.id, "deal.accepted")).expiredApprovalIds, [staleCounter.approval.id]);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("reply claim: a logged phone offer can become a fresh counter draft without a Gmail thread", async () => {
  const { reviewed } = await import("../helpers/approval-review.mjs");
  const ctx = await band("phone");
  const artistId = ctx.artist.id;
  const { reply, contact } = await offerReply(ctx, "Sample Room");
  await client.bookingReply.update({ where: { id: reply.id }, data: {
    providerThreadId: "logged:" + randomUUID(), analysisMode: "logged", evidence: { channel: "phone" }
  } });
  const { deal } = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);
  const { approval } = await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, ctx.actor);
  const actor = ctx.actor;
  await reviewed(ctx.approvals).approve(artistId, approval.id, actor.actorLabel, actor.actorOperatorId);
  await reviewed(ctx.approvals).executeApproved(artistId, approval.id, actor.actorLabel, { actorOperatorId: actor.actorOperatorId });
  const messages = ctx.mailbox.messagesFor(contact.email);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].kind, "draft");
  const row = await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
  assert.equal(row.payload.drafts[0].message.threadId, undefined);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

for (const reason of ["newer", "archived", "legacy phone"]) {
  test(`booking draft recovery: ${reason} requires fresh review without booking twice`, async () => {
    const { reviewed, boundFixture } = await import("../helpers/approval-review.mjs");
    const ctx = await band("recheck");
    const artistId = ctx.artist.id;
    const { reply, contact, opportunity } = await offerReply(ctx, "Example South");
    const phone = reason === "legacy phone";
    const logged = "logged:" + randomUUID();
    if (phone) await client.bookingReply.update({ where: { id: reply.id }, data: { providerThreadId: logged, analysisMode: "logged" } });
    const { deal } = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);
    const { approval } = phone ? await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, ctx.actor)
      : await ctx.deals.accept(artistId, deal.id, { basis: "their_offer" }, ctx.actor);
    const review = reviewed(ctx.approvals, ctx.operator.id);
    const email = ctx.operator.email;
    if (phone) {
      const payload = structuredClone(approval.payload);
      payload.drafts[0].message.threadId = logged;
      payload.drafts[0].message.body = "a".repeat(20000);
      const old = boundFixture({ ...approval, payload, status: "approved" });
      await client.approvalRequest.update({ where: { id: approval.id }, data: {
        payload, status: "approved", contentHash: old.contentHash, approvedSnapshot: old.approvedSnapshot, executionState: "pending"
      } });
    } else await review.approve(artistId, approval.id, email);
    const inbox = new repliesMod.BookingRepliesService(prisma, {}, {}, audit, ctx.approvals, holds, ctx.deals);
    let target = reply;
    if (reason === "newer") target = await client.bookingReply.create({ data: {
      artistId, opportunityId: opportunity.id, recipientId: reply.recipientId, providerThreadId: reply.providerThreadId,
      providerMessageId: randomUUID(), receivedAt: new Date(reply.receivedAt.getTime() + 1), fromEmail: contact.email, intent: "needs_info"
    } });
    if (reason === "archived") await inbox.patch(artistId, reply.id, { processingStatus: "archived" }, email, ctx.operator.id);
    await assert.rejects(review.executeApproved(artistId, approval.id, email), /conversation changed|Check this email/);
    assert.equal(ctx.mailbox.outbound.size, 0);
    const saved = await ctx.approvals.get(artistId, approval.id);
    const returnDraft = input => ctx.approvals.decisions.returnToReview(artistId, approval.id, ctx.operator, input);
    const key = { expectedRevision: 1, contentHash: saved.contentHash, idempotencyKey: randomUUID() };
    assert.equal((await returnDraft({ ...key, contentHash: "b".repeat(64), idempotencyKey: randomUUID() })).outcome, "content_mismatch");
    const reset = await returnDraft(key);
    assert.equal((await returnDraft(key)).outcome, "duplicate");
    assert.deepEqual(reset.approval.payload.drafts, saved.payload.drafts);
    assert.equal(reset.outcome, "applied");
    assert.equal(reset.approval.status, "pending");
    assert.equal(reset.approval.revision, 2);
    assert.equal(reset.approval.approvedSnapshot, null);
    await review.reject(artistId, approval.id, email, "Review latest reply");
    if (reason === "archived") await inbox.patch(artistId, reply.id, { processingStatus: "unread" }, email, ctx.operator.id);
    const fresh = phone ? await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, ctx.actor)
      : await inbox.prepareApproval(artistId, target.id, {
        subject: "Re: Saturday", body: "Hi, can we check the load-in time for Saturday?"
      }, email, ctx.operator.id);
    await review.approve(artistId, fresh.approval.id, email);
    await review.executeApproved(artistId, fresh.approval.id, email);
    assert.deepEqual(ctx.mailbox.messagesFor(contact.email).map(item => item.kind), ["draft"]);
    assert.equal(await client.bandEvent.count({ where: { artistId, opportunityId: opportunity.id } }), phone ? 0 : 1);
    assert.equal(ctx.mailbox.realProviderCalls, 0);
  });
}

for (const action of ["accept", "counter", "different sender", "late", "wrong thread"]) {
  test(`deal conversation: review a newer venue reply before ${action}`, async () => {
    const { reviewed } = await import("../helpers/approval-review.mjs");
    const ctx = await band("latest");
    const artistId = ctx.artist.id;
    const { reply, contact, opportunity } = await offerReply(ctx, "Example South");
    const { deal } = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);
    const review = reviewed(ctx.approvals, ctx.operator.id);
    const execute = async approval => {
      await review.approve(artistId, approval.id, ctx.operator.email);
      await review.executeApproved(artistId, approval.id, ctx.operator.email, { dryRun: true });
      await review.executeApproved(artistId, approval.id, ctx.operator.email);
    };
    const counter = await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, ctx.actor);
    await execute(counter.approval);
    const later = await client.bookingReply.create({ data: {
      artistId, opportunityId: opportunity.id, recipientId: reply.recipientId, providerMessageId: randomUUID(),
      providerThreadId: action === "wrong thread" ? randomUUID() : reply.providerThreadId,
      fromEmail: action === "different sender" ? "other@example.test" : reply.fromEmail,
      subject: "Re: Saturday", snippet: action === "counter" ? "Could you do $450?" : "Yes, that works.",
      receivedAt: new Date(reply.receivedAt.getTime() + 1), intent: "interested"
    } });
    const decide = reviewedReplyId => action === "counter"
      ? ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 47500, reviewedReplyId }, ctx.actor)
      : ctx.deals.accept(artistId, deal.id, { basis: "our_counter", reviewedReplyId }, ctx.actor);
    if (action !== "counter" && action !== "accept") {
      await assert.rejects(decide(action === "late" ? undefined : later.id), e => e.getStatus() === 409);
      assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
      assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
      return;
    }
    const fresh = await decide(later.id);
    assert.equal(fresh.approval.payload.bookingReplyId, later.id);
    await execute(fresh.approval);
    assert.deepEqual(ctx.mailbox.messagesFor(contact.email).map(m => m.kind), ["draft", "draft"]);
    assert.equal(ctx.mailbox.realProviderCalls, 0);
    assert.equal(await client.bandEvent.count({ where: { artistId } }), action === "accept" ? 1 : 0);
  });
}

for (const mode of ["phone", "text", "manual", "empty sender", "alternate email", "alternate phone", "alternate stranger"]) {
  test(`reported deal reply: ${mode} ${mode.startsWith("alternate") ? "on their offer" : "after a counter"}`, async () => {
    const { reviewed } = await import("../helpers/approval-review.mjs");
    const { LoggedRepliesService } = await load("booking/logged-replies.service.js");
    const ctx = await band("mixed");
    const artistId = ctx.artist.id;
    const { reply, contact, opportunity } = await offerReply(ctx, "Example East");
    const alternate = mode.startsWith("alternate");
    const recipientId = reply.recipientId;
    const log = new LoggedRepliesService(prisma, audit);
    let source = reply;
    let deliveryId = null;
    if (mode === "manual") {
      await client.bookingReply.delete({ where: { id: reply.id } });
      source = (await log.log(artistId, { recipientId, channel: "phone", receivedOn: "2026-01-02", text: "Can pay $400.", intent: "offer",
        proposedDate: "2027-03-13", proposedFee: 400 }, ctx.actor)).reply;
    } else {
      const pitch = await client.approvalRequest.create({ data: {
        artistId, title: "Example pitch", status: "executed", actionType: "outbound_email_send_batch", payload: {}
      } });
      deliveryId = (await client.bookingCampaignDelivery.create({ data: {
        artistId, recipientId, approvalId: pitch.id, status: "sent", providerThreadId: reply.providerThreadId
      } })).id;
      await client.bookingReply.update({ where: { id: reply.id }, data: { deliveryId, ...(alternate ? { fromEmail: "Casey@example.test" } : {}) } });
    }
    const { deal } = await ctx.deals.start(artistId, { replyId: source.id }, ctx.actor);
    const review = reviewed(ctx.approvals, ctx.operator.id);
    const execute = async ({ approval }) => {
      await review.approve(artistId, approval.id, ctx.operator.email);
      await review.executeApproved(artistId, approval.id, ctx.operator.email);
    };
    if (!alternate) await execute(await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, ctx.actor));
    if (mode === "empty sender") {
      const other = await client.bookingReply.create({ data: {
        artistId, opportunityId: opportunity.id, deliveryId, recipientId, providerThreadId: reply.providerThreadId,
        providerMessageId: randomUUID(), fromEmail: "", receivedAt: new Date(), intent: "interested"
      } });
      await assert.rejects(ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 47500, reviewedReplyId: other.id }, ctx.actor),
        e => e.getStatus() === 409);
      return;
    }
    if (alternate) {
      await assert.rejects(ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, ctx.actor),
        e => e.getStatus() === 409 && /sender/i.test(e.message));
      const later = mode === "alternate phone"
        ? (await log.log(artistId, { recipientId, channel: "phone", text: "Yes, that works." }, ctx.actor)).reply
        : await client.bookingReply.create({ data: {
          artistId, opportunityId: opportunity.id, recipientId, deliveryId, providerThreadId: reply.providerThreadId,
          providerMessageId: randomUUID(), fromEmail: mode === "alternate stranger" ? "elsewhere@example.test" : "casey@example.test",
          receivedAt: new Date(), intent: "interested", snippet: "Yes, that works."
        } });
      const accept = reviewedReplyId => ctx.deals.accept(artistId, deal.id, { basis: "their_offer", reviewedReplyId }, ctx.actor);
      await assert.rejects(accept(source.id), e => e.getStatus() === 409);
      await assert.rejects(ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 48000, reviewedReplyId: later.id }, ctx.actor),
        e => e.getStatus() === 409);
      if (mode === "alternate stranger") {
        await assert.rejects(accept(later.id), e => e.getStatus() === 409);
        assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
      } else {
        const booked = await accept(later.id);
        assert.equal(booked.deal.status, "accepted");
        assert.equal(booked.approval, null);
        assert.match(booked.draftSkipped, /sender/i);
      }
      assert.deepEqual(ctx.mailbox.messagesFor(contact.email).map(m => m.kind), []);
      assert.equal(ctx.mailbox.realProviderCalls, 0);
      return;
    }
    const { reply: later } = await log.log(artistId, { recipientId, channel: mode === "phone" ? "phone" : "text",
      ...(mode === "manual" ? { receivedOn: "2026-01-02" } : {}),
      text: mode === "text" ? "Could you do $475?" : "Yes, that works." }, ctx.actor);
    const result = mode === "text"
      ? await ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 47500, reviewedReplyId: later.id }, ctx.actor)
      : await ctx.deals.accept(artistId, deal.id, { basis: "our_counter", reviewedReplyId: later.id }, ctx.actor);
    assert.equal(result.approval.payload.bookingReplyId, later.id);
    assert.equal(result.approval.payload.drafts[0].message.threadId, mode === "manual" ? undefined : reply.providerThreadId);
    await execute(result);
    assert.deepEqual(ctx.mailbox.messagesFor(contact.email).map(m => m.kind), ["draft", "draft"]);
    assert.equal(ctx.mailbox.realProviderCalls, 0);
  });
}

for (const mode of ["automatic reply", "contact changed"]) {
  test(`record without email: ${mode} never replaces the reviewed offer`, async () => {
    const ctx = await band("bookonly");
    const artistId = ctx.artist.id;
    const { reply, opportunity, contact } = await offerReply(ctx, "Example Hall");
    const { deal } = await ctx.deals.start(artistId, { replyId: reply.id }, ctx.actor);
    const inbound = (intent, offset) => client.bookingReply.create({ data: {
      artistId, opportunityId: opportunity.id, recipientId: reply.recipientId, providerMessageId: randomUUID(),
      providerThreadId: reply.providerThreadId, fromEmail: reply.fromEmail,
      receivedAt: new Date(reply.receivedAt.getTime() + offset), intent
    } });
    const accept = reviewedReplyId => ctx.deals.accept(artistId, deal.id,
      { basis: "their_offer", reviewedReplyId }, ctx.actor);
    if (mode === "automatic reply") {
      const notice = await inbound("out_of_office", 2);
      await assert.rejects(accept(notice.id), e => [400, 409].includes(e.getStatus()));
    } else {
      await client.contact.update({ where: { id: contact.id }, data: { email: "new@example.test" } });
    }
    await assert.rejects(ctx.deals.prepareCounter(artistId, deal.id, { feeMinor: 50000 }, ctx.actor), e => e.getStatus() === 409);
    const later = await inbound("interested", 1);
    await assert.rejects(accept(reply.id), e => e.getStatus() === 409);
    assert.equal(await client.bandEvent.count({ where: { artistId } }), 0);
    const result = await accept(later.id);
    assert.equal(result.deal.status, "accepted");
    assert.equal(result.approval, null);
    assert.equal(result.preview, null);
    assert.match(result.draftSkipped, mode === "automatic reply" ? /automatic reply/i : /contact/i);
    assert.equal(await client.bandEvent.count({ where: { artistId } }), 1);
    assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);
    assert.equal(ctx.mailbox.realProviderCalls, 0);
  });
}

const ROUNDS = 12;

async function confirmAcrossBands(prepare, confirm) {
  const bands = await Promise.all(Array.from({ length: 5 }, (_, index) => band(`concurrent-${index}`, { calendar: true })));
  const refusals = [];
  for (let round = 0; round < ROUNDS; round++) {
    const targetDate = new Date(Date.UTC(2041, 6, round + 1, 12));
    const ready = await Promise.all(bands.map(async ({ artist: { id: artistId } }) => {
      const opportunity = await client.bookingOpportunity.create({ data: {
        artistId, title: `Room ${round}`, stage: "offer", targetDate, proposedFeeMinor: 40000
      } });
      return prepare(opportunity);
    }));
    const results = await Promise.allSettled(bands.map((ctx, index) => confirm(ctx, ready[index])));
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") refusals.push(`round ${round} band ${index}: ${result.reason.message}`);
    }
  }
  assert.equal(refusals.length, 0, refusals.join("\n"));
  for (const { artist: { id: artistId } } of bands) {
    assert.equal(await client.bookingOpportunity.count({ where: { artistId, stage: "confirmed" } }), ROUNDS);
    assert.equal(await client.bandEvent.count({ where: { artistId, status: "confirmed" } }), ROUNDS);
    assert.equal(await client.auditEvent.count({ where: { artistId, action: "booking.stage_changed" } }), ROUNDS);
  }
  return bands;
}

function moveToConfirmed({ opportunities, actor }, opportunity) {
  return opportunities.updateStage(opportunity.artistId, opportunity.id, {
    stage: "confirmed", expectedUpdatedAt: opportunity.updatedAt.toISOString()
  }, actor.actorLabel, actor.actorOperatorId);
}

test("five bands moving bookings to Confirmed at once have no refusals", async () => {
  await confirmAcrossBands(opportunity => opportunity, moveToConfirmed);
});

test("five bands confirming scheduled holds leave one pending Calendar approval per show", async () => {
  const bands = await confirmAcrossBands(async opportunity => {
    await client.bandEvent.create({ data: {
      artistId: opportunity.artistId, opportunityId: opportunity.id, title: opportunity.title, type: "gig", status: "hold",
      startsAt: opportunity.targetDate, endsAt: new Date(+opportunity.targetDate + 7200000), timezone: "UTC"
    } });
    return opportunity;
  }, moveToConfirmed);
  for (const { artist: { id: artistId }, notifications } of bands) {
    const shows = await client.bandEvent.findMany({ where: { artistId }, select: { id: true } });
    const approvals = await client.approvalRequest.findMany({ where: { artistId, actionType: "calendar_hold_batch" } });
    assert.deepEqual(approvals.map(row => row.eventId).sort(), shows.map(show => show.id).sort());
    assert.ok(approvals.every(row => row.status === "pending"));
    assert.ok(notifications.every(id => approvals.some(row => row.id === id)));
  }
});

// Throw after all writes, while PostgreSQL can still roll back the show, audits and approvals.
function abortBeforeCommit(errors, inspect, afterRollback) {
  return { client: {
    bandEvent: client.bandEvent,
    async $transaction(work, options) {
      const code = errors.shift();
      if (!code) return client.$transaction(work, options);
      const abort = Object.assign(new Error("aborted"), { code });
      try {
        return await client.$transaction(async tx => {
          await work(tx);
          await inspect(tx);
          throw abort;
        }, options);
      } catch (error) {
        if (error === abort) await afterRollback?.(code);
        throw error;
      }
    }
  } };
}

test("retrying Confirmed rolls back the first Calendar approval and reports only the committed move", async () => {
  const { artist: { id: artistId }, approvals, actor, notifications } = await band("calendar-retry");
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, title: "Room", stage: "offer" } });
  const event = await client.bandEvent.create({ data: {
    artistId, opportunityId: opportunity.id, title: opportunity.title, type: "gig", status: "hold",
    startsAt: new Date("2041-07-01T18:00Z"), endsAt: new Date("2041-07-01T20:00Z"), timezone: "UTC"
  } });
  const where = { artistId, eventId: event.id, actionType: "calendar_hold_batch" };
  const confirmed = [];
  let rolledBack;
  const db = abortBeforeCommit(["P2034"], async tx => {
    rolledBack = await tx.approvalRequest.findFirstOrThrow({ where });
    assert.deepEqual(confirmed, []);
    assert.deepEqual(notifications, []);
  });
  const opportunities = new opportunitiesMod.BookingOpportunitiesService(db, audit, approvals);
  await opportunities.updateStage(artistId, opportunity.id, {
    stage: "confirmed", expectedUpdatedAt: opportunity.updatedAt.toISOString()
  }, actor.actorLabel, actor.actorOperatorId, value => confirmed.push(value));
  const saved = await client.approvalRequest.findMany({ where });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].status, "pending");
  assert.notEqual(saved[0].id, rolledBack.id);
  assert.ok(notifications.every(id => id === saved[0].id));
  assert.deepEqual(confirmed, [true]);
});

function offerFor(opportunity) {
  return client.dealOffer.create({ data: {
    artistId: opportunity.artistId, opportunityId: opportunity.id, title: opportunity.title, status: "proposed",
    performanceDate: opportunity.targetDate, offerAmountMinor: opportunity.proposedFeeMinor, buyerEmail: "buyer@example.test"
  } });
}

for (const action of ["start", "pass"]) {
  test(`two bandmates racing to ${action} a deal get one save and one changed message`, async () => {
    const { artist: { id: artistId }, actor, approvals, opportunities } = await band(`race-${action}`);
    const { db, bandmate } = await bookingRace(client, artistId, created);
    const deals = new dealFlowMod.DealFlowService(db, approvals, opportunities);
    const opportunity = await client.bookingOpportunity.create({ data: {
      artistId, title: "Example Room", stage: action === "start" ? "conversation" : "offer"
    } });
    const offer = action === "pass" ? await offerFor(opportunity) : null;
    const save = who => offer
      ? deals.pass(artistId, offer.id, who)
      : deals.start(artistId, { opportunityId: opportunity.id }, who);
    const results = await Promise.allSettled([save(actor), save(bandmate)]);
    const rejected = results.filter(result => result.status === "rejected");
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.status, 409, rejected[0].reason.message);
    assert.equal(rejected[0].reason.message, "This deal changed while you were working on it. Reload and try again.");
    const saved = await client.dealOffer.findMany({ where: { artistId, opportunityId: opportunity.id } });
    assert.deepEqual(saved.map(deal => deal.status), [offer ? "declined" : "proposed"]);
    assert.equal(await client.auditEvent.count({ where: { artistId, action: offer ? "deal.passed" : "deal.started" } }), 1);
  });
}

test("two bandmates accepting the same deal get one booking and one already-accepted conflict", async () => {
  const { artist: { id: artistId }, actor, approvals, opportunities, notifications } = await band("same-deal");
  const { db, bandmate } = await bookingRace(client, artistId, created);
  const deal = await offerFor(await client.bookingOpportunity.create({ data: {
    artistId, title: "Room", stage: "offer", targetDate: new Date("2041-07-01T12:00Z"), proposedFeeMinor: 40000
  } }));

  const deals = new dealFlowMod.DealFlowService(db, approvals, opportunities);
  const accept = who => deals.accept(artistId, deal.id, {
    basis: "their_offer", expectedUpdatedAt: deal.updatedAt.toISOString()
  }, who);
  const results = await Promise.allSettled([
    accept(actor), accept(bandmate)
  ]);
  const rejected = results.filter(result => result.status === "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.status, 409, rejected[0].reason.message);
  assert.equal(rejected[0].reason.message, "This deal is already accepted.");
  assert.equal(await client.bandEvent.count({ where: { artistId, status: "confirmed" } }), 1);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "deal.accepted" } }), 1);
  const drafts = await client.approvalRequest.findMany({ where: { artistId, actionType: "outbound_email_batch" } });
  assert.equal(drafts.length, 1);
  assert.deepEqual(notifications, [drafts[0].id]);
});

test("passing while a bandmate accepts the deal reports a conflict and preserves the booking", async () => {
  const { artist: { id: artistId }, actor, approvals, opportunities, notifications } = await band("accept-pass");
  const deal = await offerFor(await client.bookingOpportunity.create({ data: {
    artistId, title: "Room", stage: "offer", targetDate: new Date("2041-07-01T12:00Z"), proposedFeeMinor: 40000
  } }));
  const { db, bandmate } = await bookingRace(client, artistId, created,
    tx => tx.$queryRaw`SELECT id FROM "DealOffer" WHERE id = ${deal.id} FOR UPDATE`);
  const deals = new dealFlowMod.DealFlowService(db, approvals, opportunities);
  const [accepted, passed] = await Promise.allSettled([
    deals.accept(artistId, deal.id, { basis: "their_offer", expectedUpdatedAt: deal.updatedAt.toISOString() }, actor),
    deals.pass(artistId, deal.id, bandmate)
  ]);
  assert.equal(accepted.status, "fulfilled", accepted.reason?.message);
  assert.equal(passed.status, "rejected");
  assert.equal(passed.reason.status, 409, passed.reason.message);
  assert.equal(passed.reason.message, "This deal changed while you were working on it. Reload and try again.");

  const saved = await client.dealOffer.findUniqueOrThrow({ where: { id: deal.id } });
  assert.equal(saved.status, "accepted");
  assert.equal(saved.eventId, accepted.value.event.id);
  assert.equal(await client.bandEvent.count({ where: { artistId, status: "confirmed" } }), 1);
  const decisions = await client.auditEvent.findMany({
    where: { artistId, aggregateId: deal.id, action: { in: ["deal.accepted", "deal.passed"] } },
    select: { action: true, actorOperatorId: true }
  });
  assert.deepEqual(decisions, [{ action: "deal.accepted", actorOperatorId: actor.actorOperatorId }]);
  assert.deepEqual(notifications, [accepted.value.approval.id]);
});

test("deal acceptance reuses a competing show after a serialization abort and a unique conflict", async () => {
  const { artist: { id: artistId }, opportunities, approvals, actor, notifications } = await band("deal-retry", { calendar: true });
  const opportunity = await client.bookingOpportunity.create({ data: {
    artistId, title: "Room", stage: "offer", targetDate: new Date("2041-07-01T12:00Z"), proposedFeeMinor: 40000
  } });
  const deal = await offerFor(opportunity);
  const confirmed = [];
  let linked;
  const db = abortBeforeCommit(["P2034", "P2002"], async tx => {
    assert.equal(await tx.approvalRequest.count({ where: { artistId, actionType: "outbound_email_batch" } }), 1);
    assert.deepEqual(notifications, []);
    assert.deepEqual(confirmed, []);
  }, async code => {
    if (code === "P2002") linked = await client.bandEvent.create({ data: {
      artistId, opportunityId: opportunity.id, type: "gig", status: "hold", title: "Already linked"
    } });
  });
  const deals = new dealFlowMod.DealFlowService(db, approvals, opportunities);
  const accepted = await deals.accept(artistId, deal.id, {
    basis: "their_offer", expectedUpdatedAt: deal.updatedAt.toISOString()
  }, actor, new Date(), value => confirmed.push(value));
  assert.equal(accepted.deal.eventId, linked.id);
  assert.equal(accepted.event.status, "confirmed");
  assert.equal(await client.bandEvent.count({ where: { artistId } }), 1);
  const drafts = await client.approvalRequest.findMany({ where: { artistId } });
  assert.equal(drafts.length, 1);
  assert.deepEqual(notifications, [drafts[0].id]);
  assert.deepEqual(confirmed, [true]);
});

test("five bands accepting deals at once have no refusals", async () => {
  const bands = await confirmAcrossBands(offerFor, ({ deals, actor }, deal) => deals.accept(deal.artistId, deal.id, {
    basis: "their_offer", expectedUpdatedAt: deal.updatedAt.toISOString()
  }, actor));
  for (const { artist: { id: artistId }, notifications } of bands) {
    assert.equal(await client.dealOffer.count({ where: { artistId, status: "accepted", eventId: { not: null } } }), ROUNDS);
    assert.equal(await client.auditEvent.count({ where: { artistId, action: "deal.accepted" } }), ROUNDS);
    const drafts = await client.approvalRequest.findMany({
      where: { artistId, actionType: "outbound_email_batch", status: "pending" }, select: { id: true }
    });
    assert.equal(drafts.length, ROUNDS);
    assert.deepEqual(notifications.sort(), drafts.map(draft => draft.id).sort());
  }
});
