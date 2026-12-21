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
const [
  { createPrismaClient }, { AuditService }, { ApprovalsService }, { BookingOpportunitiesService }, { DealFlowService },
  { BookingHoldsService }, { BookingRepliesService }, { SimulatedMailbox }, { mockAdapters },
  { BookingOpportunitiesController }, { BookingHoldsController }, { BookingRepliesController }, { DealFlowController }
] = await Promise.all([
  load("lib/prisma.js"), load("audit/audit.service.js"), load("approvals/approvals.service.js"),
  load("booking/booking-opportunities.service.js"), load("booking/deal-flow.service.js"),
  load("booking/booking-holds.service.js"), load("booking/booking-replies.service.js"),
  load("booking-agent/simulated-mailbox.js"), load("integrations/adapters/mock/mock-adapters.js"),
  load("booking/booking-opportunities.controller.js"), load("booking/booking-holds.controller.js"),
  load("booking/booking-replies.controller.js"), load("booking/deal-flow.controller.js")
]);

const client = createPrismaClient();
const prisma = { client };
const created = { artists: [], operators: [] };
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const dayISO = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test("real services report a hold or booking only when the state changes", async () => {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Transition Band", slug: `example-transition-${suffix}` } });
  const artistId = artist.id;
  created.artists.push(artistId);
  const operator = await client.operator.create({ data: { email: `owner-${suffix}@example.com` } });
  created.operators.push(operator.id);
  await client.artistMembership.create({ data: { artistId, operatorId: operator.id, role: "owner" } });
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "Example run", status: "active", subjectTemplate: "Booking", bodyTemplate: "Hi" }
  });

  const audit = new AuditService(prisma);
  const mailbox = new SimulatedMailbox();
  const registry = { resolveForArtist: async () => ({ ...mockAdapters, gmail: mailbox }), artistHasGoogleConnection: async () => false };
  const approvals = new ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const opportunities = new BookingOpportunitiesService(prisma, audit);
  const deals = new DealFlowService(prisma, approvals, opportunities);
  const holds = new BookingHoldsService(prisma);
  const replies = new BookingRepliesService(prisma, { get: () => undefined }, registry, audit, approvals, holds, deals);

  const events = [];
  const analytics = { captureFor: (actor, band, name, props) => events.push(`${name}:${props.source}`) };
  const membership = { resolveArtistId: async () => artistId };
  const roles = { assertCanMutateWorkflow: async () => {} };
  const controllers = {
    opportunities: new BookingOpportunitiesController(opportunities, membership, roles, analytics),
    holds: new BookingHoldsController(holds, membership, roles, analytics),
    replies: new BookingRepliesController(replies, membership, roles, analytics),
    deals: new DealFlowController(deals, membership, roles, analytics)
  };
  const actor = { id: operator.id, email: operator.email };
  const req = { storyboardSession: null };
  const emitted = () => events.splice(0);

  let night = 40;
  /** A pitched venue whose stored reply offers one night. */
  async function offer(name) {
    const date = dayISO(night += 7);
    const venue = await client.venue.create({ data: { artistId, name, city: "Example City" } });
    const opportunity = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: `${name} show`, stage: "outreach" } });
    const contact = await client.contact.create({ data: { artistId, fullName: `${name} Booker`, email: `${name.replace(/\W+/g, "-")}-${suffix}@example.com` } });
    const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id, venueId: venue.id } });
    const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id, contactId: contact.id, status: "replied", opportunityId: opportunity.id } });
    const reply = await client.bookingReply.create({ data: {
      artistId, recipientId: recipient.id, providerMessageId: `example-${randomUUID()}`, providerThreadId: `example-thread-${recipient.id}`,
      fromEmail: contact.email, subject: "Re: Booking", snippet: `We can offer $400 on ${date}`, receivedAt: new Date(),
      intent: "offer", processingStatus: "unread", analyzedAt: new Date(),
      proposedFeeMinor: 40_000, proposedCurrency: "usd", proposedDate: new Date(`${date}T12:00:00.000Z`), opportunityId: opportunity.id
    } });
    return { opportunity, reply, date };
  }
  const current = (id) => client.bookingOpportunity.findUniqueOrThrow({ where: { id } });
  const confirm = async (id) => controllers.opportunities.stage(
    id, { stage: "confirmed", expectedUpdatedAt: (await current(id)).updatedAt.toISOString() }, actor, req
  );

  // Manual hold, then an extension of the same hold.
  const held = await offer("Example Heron Room");
  await controllers.holds.place(held.opportunity.id, { date: held.date, expiresOn: dayISO(5) }, actor, req);
  assert.deepEqual(emitted(), ["hold_confirmed:manual"]);
  await controllers.holds.place(held.opportunity.id, { date: held.date, expiresOn: dayISO(6) }, actor, req);
  assert.deepEqual(emitted(), []);
  // The same night held from the reply is already held.
  await controllers.replies.placeHold(held.reply.id, { date: held.date, expiresOn: dayISO(6) }, actor, req);
  assert.deepEqual(emitted(), []);

  // Stage change, its repeat, then "Booked it" on the already confirmed booking.
  await confirm(held.opportunity.id);
  assert.deepEqual(emitted(), ["booking_confirmed:stage"]);
  await confirm(held.opportunity.id);
  await controllers.opportunities.booked(held.opportunity.id, { date: held.date }, actor, req);
  await controllers.opportunities.booked(held.opportunity.id, { date: held.date }, actor, req);
  assert.deepEqual(emitted(), []);

  // Hold from a reply.
  const fromReply = await offer("Example Wren Hall");
  const hold = { date: fromReply.date, expiresOn: dayISO(5) };
  await controllers.replies.placeHold(fromReply.reply.id, hold, actor, req);
  await controllers.replies.placeHold(fromReply.reply.id, hold, actor, req);
  assert.deepEqual(emitted(), ["hold_confirmed:reply"]);

  // "Booked it" first, then again.
  const booked = await offer("Example Finch Bar");
  await controllers.opportunities.booked(booked.opportunity.id, { date: booked.date }, actor, req);
  await controllers.opportunities.booked(booked.opportunity.id, { date: booked.date }, actor, req);
  assert.deepEqual(emitted(), ["booking_confirmed:booked"]);

  // Accepting a deal books it. A second accept is refused.
  const dealt = await offer("Example Sparrow Room");
  const { deal } = await deals.start(artistId, { replyId: dealt.reply.id }, { actorLabel: operator.email, actorOperatorId: operator.id });
  const terms = { basis: "their_offer", expectedUpdatedAt: new Date(deal.updatedAt).toISOString() };
  await controllers.deals.accept(deal.id, terms, actor, req);
  assert.deepEqual(emitted(), ["booking_confirmed:deal"]);
  await assert.rejects(controllers.deals.accept(deal.id, terms, actor, req), /already accepted/);
  assert.deepEqual(emitted(), []);

  // A deal accepted for a booking that was already confirmed is not a new booking.
  const already = await offer("Example Lark Loft");
  const { deal: late } = await deals.start(artistId, { replyId: already.reply.id }, { actorLabel: operator.email, actorOperatorId: operator.id });
  await controllers.opportunities.booked(already.opportunity.id, { date: already.date, feeMinor: 40_000 }, actor, req);
  assert.deepEqual(emitted(), ["booking_confirmed:booked"]);
  const fresh = await client.dealOffer.findUniqueOrThrow({ where: { id: late.id } });
  await controllers.deals.accept(late.id, { basis: "their_offer", expectedUpdatedAt: fresh.updatedAt.toISOString() }, actor, req);
  assert.deepEqual(emitted(), []);
});
