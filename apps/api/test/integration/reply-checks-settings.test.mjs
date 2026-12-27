import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const load = async (path) => {
  const module = await import(`../../dist/${path}.js`);
  return module.default ?? module;
};
const [{ createPrismaClient }, { BookingRepliesService }, { BookingRepliesController },
  { MembershipService }, { RolePolicyService }, { GMAIL_READONLY_SCOPE }, { ApprovalsService }, { BandRulesService },
  { DealFlowService }, { BookingOpportunitiesService }] = await Promise.all([
  load("lib/prisma"), load("booking/booking-replies.service"), load("booking/booking-replies.controller"),
  load("auth/membership.service"), load("auth/role-policy.service"), load("integrations/google-oauth.constants"),
  load("approvals/approvals.service"), load("booking/band-rules.service"),
  load("booking/deal-flow.service"), load("booking/booking-opportunities.service")
]);
const client = createPrismaClient();
const prisma = { client };
const artists = [];
const operators = [];
const request = { storyboardSession: null };
const audit = { log: async (event) => client.auditEvent.create({ data: event }) };
const service = new BookingRepliesService(
  prisma,
  { get: (key) => key === "GMAIL_REPLY_SYNC_ENABLED" },
  { resolveForArtist: () => assert.fail("Activating reply checks should not open Gmail") },
  audit,
  null
);
const controller = new BookingRepliesController(service, new MembershipService(prisma), new RolePolicyService(prisma));

after(async () => {
  try {
    await client.bookingCampaign.deleteMany({ where: { artistId: { in: artists } } });
    await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
    await client.artist.deleteMany({ where: { id: { in: artists } } });
    await client.operator.deleteMany({ where: { id: { in: operators } } });
  } finally {
    await client.$disconnect();
  }
});

async function band() {
  const artist = await client.artist.create({ data: { slug: `reply-checks-${randomUUID()}`, name: "Example Band" } });
  artists.push(artist.id);
  return artist.id;
}

async function operator(artistId, role) {
  const person = await client.operator.create({ data: { email: `${role}-${randomUUID()}@example.test` } });
  operators.push(person.id);
  await client.artistMembership.create({ data: { artistId, operatorId: person.id, role } });
  return person;
}

test("this band's first recorded pitch enables the prompt; only its owner can opt in", async () => {
  const artistId = await band();
  const siblingId = await band();
  const owner = await operator(artistId, "owner");
  const member = await operator(artistId, "member");
  await client.artistMembership.create({ data: { artistId: siblingId, operatorId: owner.id, role: "owner" } });

  const rules = new BandRulesService(prisma);
  const actor = { actorLabel: owner.email, actorOperatorId: owner.id };
  const proposedRules = await rules.update(artistId, { preferredNights: [5, 6] }, actor);
  assert.equal((await rules.approve(artistId, proposedRules.updatedAt, actor)).approved, true);

  const prospect = await client.bookingProspect.create({
    data: { artistId, kind: "venue", name: "Example Hall", city: "Oklahoma City" }
  });
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "January test", subjectTemplate: "January availability", bodyTemplate: "Is there an open date?" }
  });
  const recipient = await client.bookingCampaignRecipient.create({
    data: { campaignId: campaign.id, prospectId: prospect.id, status: "approval_requested" }
  });
  const approval = await client.approvalRequest.create({
    data: {
      artistId, title: "January pitch", actionType: "outbound_email_send_batch", status: "pending",
      payload: {
        drafts: [{ message: { to: "booker@example.test", subject: "January availability", body: "Is there an open date?" } }],
        campaign: { campaignId: campaign.id, recipients: [{ recipientId: recipient.id, followUpDueAt: "2027-01-10T12:00:00Z" }] }
      }
    }
  });
  await client.bookingCampaignDelivery.create({ data: { artistId, approvalId: approval.id, recipientId: recipient.id } });
  assert.equal((await controller.settings(owner, request, artistId, "1")).hasSentPitch, false);

  let messagesSent = 0;
  const approvals = new ApprovalsService(prisma, audit, { resolveForArtist: async () => ({
    gmailSimulation: true,
    gmail: {
      mode: "mock",
      sendMessage: async (message) => {
        assert.equal(message.to, "booker@example.test");
        messagesSent++;
        return { messageId: "example-message", threadId: "example-thread", preview: "" };
      }
    }
  }) }, { enqueueApprovalNotify: async () => {} });
  await afterReview(approvals).approve(artistId, approval.id, owner.email, owner.id);
  assert.equal(messagesSent, 0);
  assert.equal((await controller.settings(owner, request, artistId, "1")).hasSentPitch, false);
  assert.equal((await afterReview(approvals).executeApproved(artistId, approval.id, owner.email, { actorOperatorId: owner.id })).status, "executed");
  assert.equal(messagesSent, 1);
  assert.equal((await controller.settings(owner, request, siblingId, "1")).hasSentPitch, false);
  let view = await controller.settings(owner, request, artistId, "1");
  assert.equal(view.hasSentPitch, true);
  assert.equal(view.syncEnabled, false);
  assert.equal(view.scopeReady, false);
  assert.equal((await controller.settings(owner, request, artistId)).hasSentPitch, undefined);
  await assert.rejects(controller.updateSettings({ syncEnabled: true }, owner, request, artistId), /grant Gmail read access/);
  await client.integrationConnection.create({
    data: { artistId, provider: "google", status: "active", scopes: [GMAIL_READONLY_SCOPE] }
  });

  await assert.rejects(controller.updateSettings({ syncEnabled: true }, member, request, artistId), /Owner only/);
  view = await controller.updateSettings({ syncEnabled: true }, owner, request, artistId);
  assert.equal(view.syncEnabled, true);
  assert.equal(view.aiAnalysisEnabled, false);
  assert.equal((await controller.settings(owner, request, siblingId, "1")).syncEnabled, false);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "booking_reply.settings_updated", actorOperatorId: owner.id } }), 1);
});

test("a new tracked thread can revive an automatically closed hold as an offer", async () => {
  const artistId = await band();
  const opportunity = await client.bookingOpportunity.create({ data: {
    artistId, title: "Example Hall hold", stage: "hold", holdExpiresOn: new Date("2031-02-19")
  } });
  const prospect = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", name: "Example Hall", city: "Example City", opportunityId: opportunity.id
  } });
  const campaign = await client.bookingCampaign.create({ data: {
    artistId, name: "Example pitches", subjectTemplate: "Booking", bodyTemplate: "Hi"
  } });
  const recipient = await client.bookingCampaignRecipient.create({ data: {
    campaignId: campaign.id, prospectId: prospect.id, opportunityId: opportunity.id, status: "sent"
  } });
  for (const threadId of ["example-pitch-a", "example-pitch-b"]) {
    const approval = await client.approvalRequest.create({ data: {
      artistId, title: "Example pitch", actionType: "outbound_email_send_batch", status: "executed", payload: {}
    } });
    await client.bookingCampaignDelivery.create({ data: {
      artistId, approvalId: approval.id, recipientId: recipient.id, status: "sent",
      providerMessageId: `${threadId}-outbound`, providerThreadId: threadId, sentAt: new Date()
    } });
  }
  await client.integrationConnection.create({ data: { artistId, provider: "google", status: "active", scopes: [GMAIL_READONLY_SCOPE] } });
  const messages = new Map();
  // #323: a tracked offer reply also records the offer for Deal Flow review.
  const dealApprovals = new ApprovalsService(prisma, audit, { resolveForArtist: async () => assert.fail("Recording an offer never opens a provider") },
    { enqueueApprovalNotify: async () => undefined });
  const deals = new DealFlowService(prisma, dealApprovals, new BookingOpportunitiesService(prisma, audit));
  const sync = new BookingRepliesService(prisma, { get: (key) => key === "GMAIL_REPLY_SYNC_ENABLED" }, {
    artistHasGoogleConnection: async (id) => id === artistId,
    resolveForArtist: async () => ({ gmail: { mode: "real", getTrackedThread: async (threadId) => messages.get(threadId) ?? [] } })
  }, audit, null, undefined, deals);
  const addReply = (threadId, bodyText, receivedAt) => messages.set(threadId, [{
    messageId: `${threadId}-inbound`, threadId, fromEmail: "booker@example.test", subject: "Re: Booking",
    bodyText, receivedAt, isFromUser: false
  }]);
  const when = Date.now();
  const booking = () => client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } });
  const campaignRecipient = () => client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: recipient.id } });
  addReply("example-pitch-a", "We'll pass, thanks.", new Date(when).toISOString());
  assert.deepEqual(await sync.sync(artistId), { checkedThreads: 2, created: 1, failed: 0 });
  assert.equal((await booking()).stage, "closed");
  assert.equal((await campaignRecipient()).status, "declined");

  addReply("example-pitch-b", "We can do a $500 guarantee.", new Date(when + 1000).toISOString());
  assert.deepEqual(await sync.sync(artistId), { checkedThreads: 2, created: 1, failed: 0 });
  const reopened = await booking();
  assert.equal(reopened.stage, "offer");
  assert.equal(reopened.holdExpiresOn, null);
  assert.equal((await campaignRecipient()).status, "replied");
  const transitions = await client.auditEvent.findMany({
    where: { artistId, aggregateId: opportunity.id, action: "booking.stage_changed" }, orderBy: { createdAt: "asc" }
  });
  assert.deepEqual(transitions.map(({ metadata }) => [metadata.from, metadata.to]), [["hold", "closed"], ["closed", "offer"]]);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 2);
});
