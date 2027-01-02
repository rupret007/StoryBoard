import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { GMAIL_NOT_CONNECTED } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import { reviewed } from "../helpers/approval-review.mjs";

const require = createRequire(import.meta.url);
const { createPrismaClient } = require("../../dist/lib/prisma.js");
const { ApprovalsService } = require("../../dist/approvals/approvals.service.js");
const { AuditService } = require("../../dist/audit/audit.service.js");
const { AdapterRegistryResolver } = require("../../dist/integrations/adapter-registry.resolver.js");
const { ReplyTriageService } = require("../../dist/booking/reply-triage.service.js");
const { ReplyVoiceService } = require("../../dist/booking/reply-voice.service.js");
const { answerSelect, answerEvidence, saveReport } = require("../../dist/booking/reply-evidence.js");
const { QuietVenuesService } = require("../../dist/booking/quiet-venues.service.js");
const { AdvancePacketService } = require("../../dist/operations/advance-packet.service.js");
const { OperationsService } = require("../../dist/operations/operations.service.js");
const { NetworkingService } = require("../../dist/networking/networking.service.js");
const { ManagerDigestService } = require("../../dist/manager-today/manager-digest.service.js");

process.env.DATABASE_URL = requireTestDatabaseUrl();

test("no email kind ends carried out for a band with no Google connection", async t => {
  const client = createPrismaClient();
  const prisma = { client };
  const audit = new AuditService(prisma);
  const config = { get: () => undefined };
  const registry = new AdapterRegistryResolver(config, prisma, { configured: () => false });
  const approvals = new ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => {} });
  const artistId = randomUUID();
  const owner = await client.operator.create({ data: { name: "Jess Lee", email: randomUUID() + "@example.test" } });
  const actor = { actorLabel: owner.email, actorOperatorId: owner.id };
  t.after(async () => {
    try {
      await client.bookingCampaign.deleteMany({ where: { artistId } });
      await client.auditEvent.deleteMany({ where: { artistId } });
      await client.artist.deleteMany({ where: { id: artistId } });
      await client.operator.delete({ where: { id: owner.id } });
    } finally {
      await client.$disconnect();
    }
  });
  await client.artist.create({ data: { id: artistId, slug: artistId, name: "Evening Parade" } });
  await client.artistMembership.create({ data: { artistId, operatorId: owner.id, role: "owner" } });
  await new ReplyVoiceService(prisma, audit).save(artistId, {
    signerOperatorId: owner.id, signerName: "Jess", signOff: "Thanks", tone: "casual"
  }, actor);
  assert.equal(await registry.artistHasGoogleConnection(artistId, owner.id), false);

  // Use the actual producers so each request has its source links and passes the outreach checks.
  const campaign = await client.bookingCampaign.create({ data: {
    artistId, name: "Spring run", status: "active", subjectTemplate: "Friday dates", bodyTemplate: "Hi"
  } });
  const daysAgo = n => new Date(Date.now() - n * 86_400_000);
  async function inbound(name, email) {
    const venue = await client.venue.create({ data: { artistId, name, city: "Chicago" } });
    const contact = await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Casey", email } });
    const prospect = await client.bookingProspect.create({ data: {
      artistId, name, kind: "venue", city: venue.city, venueId: venue.id, contactId: contact.id
    } });
    const opportunity = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: name, stage: "conversation" } });
    const recipient = await client.bookingCampaignRecipient.create({ data: {
      campaignId: campaign.id, prospectId: prospect.id, opportunityId: opportunity.id, contactId: contact.id, status: "replied"
    } });
    return client.bookingReply.create({ data: {
      artistId, recipientId: recipient.id, opportunityId: opportunity.id, fromEmail: email, receivedAt: daysAgo(12),
      providerThreadId: randomUUID(), providerMessageId: randomUUID(), subject: "Re: Friday dates", intent: "interested"
    }, select: answerSelect });
  }
  const inboundReply = await inbound("Willow Hall", "casey@example.test");
  const reply = await new ReplyTriageService(prisma, approvals, registry).prepareReply(artistId, inboundReply.id,
    { subject: "Re: Friday dates", body: "Hi Casey, would March 12 work for you?" }, owner.email, owner.id);
  const quiet = await inbound("Maple Room", "maple@example.test");
  const { view } = (await answerEvidence(client, artistId, [quiet])).get(quiet.id);
  await client.$transaction(tx => saveReport(tx, artistId, quiet.id,
    { version: view.version, action: "answer", channel: "phone" }, owner.email, owner.id, daysAgo(9)));
  const followUp = await new QuietVenuesService(prisma, approvals).prepare(artistId, quiet.opportunityId, {}, actor);

  const venue = await client.venue.create({ data: { artistId, name: "Oak Club", city: "Chicago" } });
  const event = await client.bandEvent.create({ data: {
    artistId, venueId: venue.id, title: "Spring show", type: "gig", status: "confirmed", startsAt: new Date("2031-04-12T01:00:00Z")
  } });
  const deal = await client.dealOffer.create({ data: {
    artistId, eventId: event.id, title: "Spring show", status: "accepted", buyerEmail: "buyer@example.test",
    agreements: { create: { artistId, version: 1, title: "Show agreement", renderedText: "One set" } }
  } });
  const advance = await new AdvancePacketService(prisma, audit, approvals).prepareEmail(artistId, event.id, actor);
  const agreement = await new OperationsService(prisma, audit, approvals).prepareDealDelivery(artistId, deal.id, owner.email, owner.id);
  const network = new NetworkingService(prisma, approvals, config);
  const peer = await network.create(artistId, { kind: "band", name: "Late Shift", contact: { fullName: "Sam", email: "sam@example.test" } }, actor);
  const note = await network.prepare(artistId, peer.id, { expectedIdentityKey: peer.draftFacts.identityKey }, actor);
  const digest = new ManagerDigestService(prisma, { today: async () => ({ items: [] }) }, approvals);
  const report = await digest.prepareEmailDraft(artistId, { operatorId: owner.id, email: owner.email });

  const actions = reviewed(approvals, owner.id);
  const refused = { status: 400, message: GMAIL_NOT_CONNECTED };
  const kinds = {
    reply: reply.approval.id, "show advance": advance.id, "deal email": agreement.id,
    "network note": note.approval.id, "quiet-venue follow-up": followUp.approval.id, "weekly report": report.approvalId
  };
  const read = id => client.approvalRequest.findUniqueOrThrow({ where: { id, artistId } });
  function assertUnclaimed(row, status, original) {
    assert.equal(row.status, status);
    assert.equal(row.executionState, "none");
    assert.equal(row.executionClaimId, null);
    assert.equal(row.executionAttemptedAt, null);
    assert.equal(row.payload.executionResult, undefined);
    assert.deepEqual(row.payload, original.payload);
  }

  for (const [kind, id] of Object.entries(kinds)) {
    await t.test(`approve ${kind}`, async () => {
      const before = await read(id);
      assert.equal(before.actionType, "outbound_email_batch");
      await assert.rejects(actions.approve(artistId, id, owner.email), refused);
      const waiting = await read(id);
      assertUnclaimed(waiting, "pending", before);
      assert.equal(waiting.approvedSnapshot, null);
      assert.equal(waiting.approvedAt, null);
    });
  }

  await t.test("batch approval explains why each email is still waiting", async () => {
    const items = await Promise.all(Object.values(kinds).map(async id => {
      const { revision, contentHash } = await approvals.get(artistId, id);
      return { id, expectedRevision: revision, contentHash };
    }));
    const batch = await approvals.approveBatch(artistId, items, randomUUID(), owner.email, owner.id);
    assert.equal(batch.failed, items.length);
    for (const result of batch.results) assert.equal(result.message, GMAIL_NOT_CONNECTED);
    assert.equal(await client.approvalRequest.count({ where: { artistId, status: "pending" } }), items.length);
  });

  for (const [kind, id] of Object.entries(kinds)) {
    await t.test(`execute older ${kind}`, async () => {
      // Simulate an older approval with the same source links, before mailbox checks existed.
      const before = await client.approvalRequest.update({ where: { id }, data: { status: "approved" } });
      await assert.rejects(actions.executeApproved(artistId, id, owner.email), refused);
      assertUnclaimed(await read(id), "approved", before);
      assert.equal(await client.approvalDecision.count({ where: { artistId, approvalId: id } }), 0);
    });
  }
});
