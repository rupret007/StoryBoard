import process from "node:process";
import { reviewed as afterReview } from "../helpers/approval-review.mjs";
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
const [prismaMod, auditMod, approvalsMod, campaignsMod, profilesMod, followUpsMod, venuesMod, venuesControllerMod, membershipMod, rolesMod,
  opportunitiesMod, dealFlowMod, triageMod, mailboxMod, mockMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/booking-campaigns.service.js"),
  load("booking/booking-profiles.service.js"),
  load("booking/booking-follow-ups.service.js"),
  load("venues/venues.service.js"),
  load("venues/venues.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js"),
  load("booking/booking-opportunities.service.js"),
  load("booking/deal-flow.service.js"),
  load("booking/reply-triage.service.js"),
  load("booking-agent/simulated-mailbox.js"),
  load("integrations/adapters/mock/mock-adapters.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const created = { artists: [], operators: [] };
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const DAY = 86_400_000;
const venues = new venuesMod.VenuesService(prisma, audit);
const controller = new venuesControllerMod.VenuesController(venues, null, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));

function recordingGmail() {
  const sent = [];
  return {
    sent,
    adapter: {
      id: "gmail", mode: "mock",
      async draftMessage(input) { return { draftId: "example-draft", threadId: input.threadId ?? "example-thread", preview: input.subject }; },
      async sendMessage(input) { sent.push(input); return { messageId: `example-message-${sent.length}`, threadId: input.threadId ?? `example-thread-${sent.length}`, preview: input.subject }; },
      async getTrackedThread() { return []; }
    }
  };
}

async function operator(artistId, role) {
  const suffix = randomUUID().slice(0, 8);
  const row = await client.operator.create({ data: { email: `${role}-${suffix}@example.com` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

async function band(label, mailbox = null) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-dnc-${label}-${suffix}` } });
  created.artists.push(artist.id);
  const owner = await operator(artist.id, "owner");
  await client.artistBookingProfile.create({
    data: { artistId: artist.id, homeCity: "Example City", genres: ["Example Rock"], targetCapacityMin: 100, targetCapacityMax: 300, bookingPitch: "Example pitch" }
  });
  const gmail = recordingGmail();
  const registry = { resolveForArtist: async () => ({ ...mockMod.mockAdapters, gmailSimulation: true, gmail: mailbox ?? gmail.adapter }), artistHasGoogleConnection: async () => false };
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const campaigns = new campaignsMod.BookingCampaignsService(prisma, audit, new profilesMod.BookingProfilesService(prisma, audit), approvals);
  const followUps = new followUpsMod.BookingFollowUpsService(prisma, approvals);
  const deals = new dealFlowMod.DealFlowService(prisma, approvals, new opportunitiesMod.BookingOpportunitiesService(prisma, audit));
  const triage = new triageMod.ReplyTriageService(prisma, approvals, registry);
  return { artist, owner, gmail, approvals, campaigns, followUps, deals, triage, registry };
}

/** A venue with a booking contact and a qualified prospect pointing at it. */
async function venueWithProspect(ctx, name) {
  const artistId = ctx.artist.id;
  const venue = await client.venue.create({ data: { artistId, name, city: "Example City", capacity: 200 } });
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  const contact = await client.contact.create({ data: { artistId, venueId: venue.id, fullName: `${name} Booker`, email: `${slug}@example.com` } });
  const prospect = await client.bookingProspect.create({
    data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", venueId: venue.id, contactId: contact.id }
  });
  return { venue, contact, prospect };
}

const mark = (ctx, venueId) => venues.setDoNotContact(ctx.artist.id, venueId, { doNotContact: true, reason: "Example reason" }, ctx.owner.email, ctx.owner.id);
const clear = (ctx, venueId) => venues.setDoNotContact(ctx.artist.id, venueId, { doNotContact: false, reason: null }, ctx.owner.email, ctx.owner.id);
const status = (error) => error?.getStatus?.();

test("marking needs a reason, a member may mark, only an owner may clear, and another band cannot touch it", async () => {
  const ctx = await band("roles");
  const other = await band("other");
  const artistId = ctx.artist.id;
  const member = await operator(artistId, "member");
  const viewer = await operator(artistId, "viewer");
  const past = new Date(Date.now() - DAY);
  const venue = await client.venue.create({ data: { artistId, name: "Example Hall", city: "Example City", nextContactAt: past } });
  const req = {};

  assert.equal((await venues.list(artistId)).find((row) => row.id === venue.id).contactDue, true);
  await assert.rejects(controller.setDoNotContact(venue.id, { doNotContact: true }, member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.setDoNotContact(venue.id, { doNotContact: true, reason: "   " }, member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.setDoNotContact(venue.id, { doNotContact: true, reason: "Example reason" }, viewer, req, artistId), (error) => status(error) === 403);
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: venue.id } })).doNotContact, false);

  const marked = await controller.setDoNotContact(venue.id, { doNotContact: true, reason: "Example reason" }, member, req, artistId);
  assert.equal(marked.doNotContact, true);
  assert.equal(marked.doNotContactReason, "Example reason");
  assert.ok(marked.doNotContactAt instanceof Date);
  assert.equal((await venues.list(artistId)).find((row) => row.id === venue.id).contactDue, false, "a do-not-contact venue is never due for contact");
  assert.equal(await venues.suggestContact(artistId, marked, "booker@example.com"), null, "no next-contact suggestion");
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: venue.id, action: "venue.do_not_contact_set" } }), 1);

  await assert.rejects(controller.setDoNotContact(venue.id, { doNotContact: false }, member, req, artistId), (error) => status(error) === 403);
  await assert.rejects(controller.setDoNotContact(venue.id, { doNotContact: false }, other.owner, req, other.artist.id), (error) => status(error) === 404);
  await assert.rejects(controller.setDoNotContact(venue.id, { doNotContact: true, reason: "Example reason" }, other.owner, req, other.artist.id), (error) => status(error) === 404);
  assert.equal((await client.venue.findUniqueOrThrow({ where: { id: venue.id } })).doNotContact, true, "nothing above cleared it");

  const cleared = await controller.setDoNotContact(venue.id, { doNotContact: false }, ctx.owner, req, artistId);
  assert.deepEqual([cleared.doNotContact, cleared.doNotContactReason, cleared.doNotContactAt], [false, null, null]);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: venue.id, action: "venue.do_not_contact_cleared" } }), 1);
  await assert.rejects(controller.update(venue.id, { doNotContact: true }, ctx.owner, req, artistId), (error) => status(error) === 400, "the plain venue PATCH cannot set the flag");
});

test("campaign pitches refuse a do-not-contact venue when added, prepared and executed; nothing is sent", async () => {
  const ctx = await band("campaign");
  const artistId = ctx.artist.id;
  const { venue, contact, prospect } = await venueWithProspect(ctx, "Example Hall");
  const campaign = await ctx.campaigns.create(artistId, {
    name: "Example run", subjectTemplate: "Booking — {{artistName}}", bodyTemplate: "Hi {{contactName}}, {{bookingPitch}}",
    defaultFollowUpDays: 7, deliveryMode: "send_on_execution"
  });

  await mark(ctx, venue.id);
  await assert.rejects(ctx.campaigns.addRecipient(artistId, campaign.id, { prospectId: prospect.id }),
    (error) => status(error) === 400 && /^Example Hall is marked do not contact\. Nothing was prepared\.$/.test(error.message));
  assert.equal(await client.bookingCampaignRecipient.count({ where: { campaignId: campaign.id } }), 0);

  await clear(ctx, venue.id);
  const recipient = await ctx.campaigns.addRecipient(artistId, campaign.id, { prospectId: prospect.id });
  assert.equal(recipient.status, "ready");
  await mark(ctx, venue.id);
  await assert.rejects(ctx.campaigns.prepareApproval(artistId, campaign.id, {}, ctx.owner.email, ctx.owner.id),
    (error) => status(error) === 400 && /marked do not contact\. Nothing was prepared\./.test(error.message));
  assert.equal((await client.bookingCampaign.findUniqueOrThrow({ where: { id: campaign.id } })).approvalRequestId, null);

  await clear(ctx, venue.id);
  const prepared = await ctx.campaigns.prepareApproval(artistId, campaign.id, {}, ctx.owner.email, ctx.owner.id);
  const approvalId = prepared.approval.id;
  await afterReview(ctx.approvals).approve(artistId, approvalId, ctx.owner.email, ctx.owner.id);
  await mark(ctx, venue.id);
  const execute = () => afterReview(ctx.approvals).executeApproved(artistId, approvalId, ctx.owner.email, { actorOperatorId: ctx.owner.id });
  await assert.rejects(execute(), (error) => status(error) === 400 && /Example Hall is marked do not contact\. Nothing was sent\./.test(error.message));
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).executionAttemptedAt, null, "the approval stays unclaimed");
  assert.equal(ctx.gmail.sent.length, 0);

  await clear(ctx, venue.id);
  const optOut = await client.bookingOptOut.create({ data: { artistId, kind: "email", value: contact.email, source: "manual" } });
  await assert.rejects(execute(), (error) => status(error) === 400 && /^One recipient has opted out of booking email\. Nothing was sent\.$/.test(error.message));
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).executionAttemptedAt, null);
  assert.equal(ctx.gmail.sent.length, 0);

  await client.bookingOptOut.delete({ where: { id: optOut.id } });
  assert.equal((await execute()).status, "executed", "with the flag and the opt-out gone, the same approval goes out");
  assert.equal(ctx.gmail.sent.length, 1);
});

test("follow-ups stop for a do-not-contact venue, at list, prepare and execute", async () => {
  const ctx = await band("follow-up");
  const artistId = ctx.artist.id;
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "Example run", subjectTemplate: "Booking — {{artistName}}", bodyTemplate: "Hi {{contactName}}", deliveryMode: "send_on_execution" }
  });
  const pitched = async (name) => {
    const { venue, contact, prospect } = await venueWithProspect(ctx, name);
    const sentAt = new Date(Date.now() - 8 * DAY);
    const recipient = await client.bookingCampaignRecipient.create({
      data: { campaignId: campaign.id, prospectId: prospect.id, contactId: contact.id, status: "sent", followUpDueAt: new Date(sentAt.getTime() + 7 * DAY) }
    });
    const pitch = await client.approvalRequest.create({ data: {
      artistId, title: "Example first pitch", status: "executed", actionType: "outbound_email_send_batch",
      payload: {
        executionResult: { gmailMode: "mock" },
        drafts: [{ message: { to: contact.email, subject: "Booking inquiry", body: "Hi" } }],
        campaign: { campaignId: campaign.id, deliveryMode: "send_on_execution",
          recipients: [{ recipientId: recipient.id, followUpDueAt: recipient.followUpDueAt.toISOString() }] }
      }
    } });
    await client.bookingCampaignDelivery.create({
      data: { artistId, approvalId: pitch.id, recipientId: recipient.id, status: "sent", providerThreadId: `example-pitch-thread-${recipient.id}`, sentAt }
    });
    return { venue, recipient };
  };
  const hall = await pitched("Example Hall");
  const room = await pitched("Example Room");
  await mark(ctx, room.venue.id);

  const rows = new Map((await ctx.followUps.list(artistId)).map((row) => [row.recipientId, row]));
  assert.equal(rows.get(hall.recipient.id).due, true);
  assert.deepEqual([rows.get(room.recipient.id).due, rows.get(room.recipient.id).reason], [false, "do_not_contact"]);

  const prepared = await ctx.followUps.prepare(artistId, {}, ctx.owner.email, ctx.owner.id);
  assert.equal(prepared.prepared, 1, "only the contactable venue is prepared");
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: prepared.approvals[0].approval.id } });
  assert.deepEqual(approval.payload.followUp.recipients.map((row) => row.recipientId), [hall.recipient.id]);

  await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.owner.email, ctx.owner.id);
  await mark(ctx, hall.venue.id);
  await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, approval.id, ctx.owner.email, { actorOperatorId: ctx.owner.id }),
    (error) => status(error) === 400 && /a venue is marked do not contact/.test(error.message) && /Nothing was sent\./.test(error.message));
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } })).executionAttemptedAt, null);
  assert.equal(ctx.gmail.sent.length, 0);
});

test("replies and counters refuse a do-not-contact venue; accepting books the show but drafts nothing", async () => {
  const mailbox = new mailboxMod.SimulatedMailbox();
  const ctx = await band("deal", mailbox);
  const artistId = ctx.artist.id;
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "Example run", status: "active", subjectTemplate: "Booking — {{artistName}}", bodyTemplate: "Hi" }
  });
  const offer = async (name, intent) => {
    const { venue, contact, prospect } = await venueWithProspect(ctx, name);
    const opportunity = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: `${name} show`, stage: "outreach" } });
    const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id, contactId: contact.id, status: "replied", opportunityId: opportunity.id } });
    const reply = await client.bookingReply.create({
      data: {
        artistId, recipientId: recipient.id, providerMessageId: `example-${randomUUID()}`, providerThreadId: `example-thread-${recipient.id}`,
        fromEmail: contact.email, subject: "Re: Booking — Example Band", snippet: `${name} wrote back`, receivedAt: new Date(),
        intent, processingStatus: "unread", analyzedAt: new Date(), proposedFeeMinor: 40000, proposedCurrency: "usd",
        proposedDate: new Date("2027-03-13T12:00:00.000Z"), opportunityId: opportunity.id
      }
    });
    return { venue, opportunity, reply };
  };

  const question = await offer("Example Club", "needs_info");
  await mark(ctx, question.venue.id);
  await assert.rejects(ctx.triage.prepareReply(artistId, question.reply.id, { subject: "Re: Example", body: "Example answer" }, ctx.owner.email, ctx.owner.id),
    (error) => status(error) === 400 && /^Example Club is marked do not contact\. Nothing was prepared\.$/.test(error.message));

  const hall = await offer("Example Hall", "offer");
  const actor = { actorLabel: ctx.owner.email, actorOperatorId: ctx.owner.id };
  const started = await ctx.deals.start(artistId, { replyId: hall.reply.id }, actor);
  await mark(ctx, hall.venue.id);
  await assert.rejects(ctx.deals.prepareCounter(artistId, started.deal.id, { feeMinor: 50000 }, actor),
    (error) => status(error) === 400 && /^Example Hall is marked do not contact\. Nothing was prepared\.$/.test(error.message));

  const accepted = await ctx.deals.accept(artistId, started.deal.id, { basis: "their_offer" }, actor);
  assert.equal(accepted.deal.status, "accepted");
  assert.ok(accepted.event.id, "the show is still booked");
  assert.equal(accepted.approval, null);
  assert.equal(accepted.draftSkipped, "Example Hall is marked do not contact. Nothing was prepared.");
  assert.equal(await client.approvalRequest.count({ where: { artistId, actionType: "outbound_email_batch" } }), 0, "nothing was drafted to either venue");
});

async function askDuder(ctx) {
  const { CommandsService } = await load("commands/commands.service.js");
  const commands = new CommandsService(prisma, audit, ctx.approvals, {}, ctx.registry, {});
  return (await commands.execute(ctx.artist.id, { intent: "draft_venue_outreach" }, ctx.owner.email, ctx.owner.id)).result;
}

test("Duder skips a sixth venue marked do not contact and an opted-out mailbox", async () => {
  const ctx = await band("outreach");
  const artistId = ctx.artist.id;
  await client.venue.createMany({ data: Array.from({ length: 5 }, (_, i) =>
    ({ artistId, name: `Room ${i + 1}`, city: "Austin", fitScore: 90 - i })) });
  const { venue, contact } = await venueWithProspect(ctx, "River Hall");
  await client.venue.update({ where: { id: venue.id }, data: { fitScore: 70 } });
  await mark(ctx, venue.id);
  const held = await askDuder(ctx);
  assert.equal(held.approvalId, null);
  assert.match(held.note, /River Hall.*do not contact/i);
  await clear(ctx, venue.id);
  const optOut = await client.bookingOptOut.create({ data: { artistId, kind: "email", value: contact.email, source: "manual" } });
  const optedOut = await askDuder(ctx);
  assert.equal(optedOut.approvalId, null);
  assert.match(optedOut.note, /River Hall.*opted out/i);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);

  await client.bookingOptOut.delete({ where: { id: optOut.id } });
  const { approvalId } = await askDuder(ctx);
  const review = afterReview(ctx.approvals, ctx.owner.id);
  await review.approve(artistId, approvalId, ctx.owner.email);
  await mark(ctx, venue.id);
  await assert.rejects(review.executeApproved(artistId, approvalId, ctx.owner.email), /marked do not contact/);
  assert.equal((await ctx.approvals.get(artistId, approvalId)).executionAttemptedAt, null);
});

test("Duder checks the venue email again before approval and execution", async () => {
  const ctx = await band("changed-email");
  const { artist: { id: artistId }, owner, approvals } = ctx;
  const { contact } = await venueWithProspect(ctx, "River Hall");
  const review = afterReview(approvals, owner.id);
  const first = await askDuder(ctx);
  await client.contact.update({ where: { id: contact.id }, data: { email: "new@river.test" } });
  const next = await askDuder(ctx);
  assert.match(next.draftPreviews[0].preview, /To: new@river.test/);
  assert.equal((await approvals.get(artistId, first.approvalId)).payload.drafts[0].message.to, contact.email);
  await assert.rejects(review.approve(artistId, first.approvalId, owner.email), /venue email.*changed/i);
  await review.approve(artistId, next.approvalId, owner.email);
  await client.contact.update({ where: { id: contact.id }, data: { email: null } });
  await assert.rejects(review.executeApproved(artistId, next.approvalId, owner.email), /venue email.*changed/i);
  assert.equal((await approvals.get(artistId, next.approvalId)).executionAttemptedAt, null);
});
