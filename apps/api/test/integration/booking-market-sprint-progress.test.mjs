import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const require = createRequire(import.meta.url);
const { createPrismaClient } = require("../../dist/lib/prisma.js");
const { BookingMarketSprintsService } = require("../../dist/booking/booking-market-sprints.service.js");
const { BookingCampaignsService } = require("../../dist/booking/booking-campaigns.service.js");
const { AuditService } = require("../../dist/audit/audit.service.js");
const client = createPrismaClient();
const service = new BookingMarketSprintsService({ client }, {});
const artists = [];
const operators = [];

after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: artists } } });
  await client.bookingProspect.deleteMany({ where: { artistId: { in: artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: operators } } });
  await client.$disconnect();
});

test("sprint progress counts distinct recorded sends and actual gigs in the band", async () => {
  async function artist() {
    const row = await client.artist.create({ data: { name: "Example band", slug: `sprint-${randomUUID()}` } });
    artists.push(row.id);
    return row.id;
  }
  const artistId = await artist();
  const other = await artist();
  const sprint = await client.bookingMarketSprint.create({ data: { artistId, name: "OKC", city: "Oklahoma City" } });
  const prospect = await client.bookingProspect.create({ data: {
    artistId, marketSprintId: sprint.id, kind: "venue", name: "Hall", city: "OKC", status: "qualified"
  } });
  const outside = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", name: "Room", city: "OKC", status: "discovered"
  } });
  const approval = await client.approvalRequest.create({ data: {
    artistId, title: "Test", actionType: "outbound_email_batch", payload: {}
  } });
  async function campaign(marketSprintId, prospectId, status) {
    const row = await client.bookingCampaign.create({ data: {
      artistId, marketSprintId, name: "Pitch", subjectTemplate: "Hello", bodyTemplate: "Hello"
    } });
    const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: row.id, prospectId } });
    await client.bookingCampaignDelivery.create({ data: {
      artistId, approvalId: approval.id, recipientId: recipient.id, status,
      sentAt: status === "sent" ? new Date() : null
    } });
    return recipient;
  }
  await campaign(null, prospect.id, "sent");
  await campaign(null, prospect.id, "sent");
  await campaign(sprint.id, outside.id, "drafted");
  await campaign(sprint.id, outside.id, "unknown");
  // A send in an unrelated campaign must not count for a draft-only sprint campaign.
  await campaign(null, outside.id, "sent");
  const recipientOnly = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", name: "Recipient only", city: "OKC"
  } });
  const linked = await campaign(sprint.id, recipientOnly.id, "sent");
  const linkedOpportunity = await client.bookingOpportunity.create({ data: { artistId, title: "Linked show" } });
  await client.bookingCampaignRecipient.update({ where: { id: linked.id }, data: { opportunityId: linkedOpportunity.id } });
  await client.bandEvent.create({ data: {
    artistId, opportunityId: linkedOpportunity.id, type: "gig", status: "confirmed", title: "Linked show"
  } });
  const foreignLinked = await client.bookingProspect.create({ data: {
    artistId, kind: "venue", name: "Foreign campaign only", city: "OKC"
  } });
  const foreignCampaign = await client.bookingCampaign.create({ data: {
    artistId: other, marketSprintId: sprint.id, name: "Foreign", subjectTemplate: "Hello", bodyTemplate: "Hello"
  } });
  const foreignRecipient = await client.bookingCampaignRecipient.create({ data: {
    campaignId: foreignCampaign.id, prospectId: foreignLinked.id
  } });
  await client.bookingCampaignDelivery.create({ data: {
    artistId, approvalId: approval.id, recipientId: foreignRecipient.id, status: "sent", sentAt: new Date()
  } });
  const mismatched = await client.bookingProspect.create({ data: {
    artistId, marketSprintId: sprint.id, kind: "venue", name: "Mismatched", city: "OKC"
  } });
  const mismatchRecipient = await campaign(null, mismatched.id, "sent");
  await client.bookingCampaignDelivery.updateMany({ where: { recipientId: mismatchRecipient.id }, data: { artistId: other } });
  const noTime = await client.bookingProspect.create({ data: {
    artistId, marketSprintId: sprint.id, kind: "venue", name: "No timestamp", city: "OKC"
  } });
  const noTimeRecipient = await campaign(null, noTime.id, "sent");
  await client.bookingCampaignDelivery.updateMany({ where: { recipientId: noTimeRecipient.id }, data: { sentAt: null } });
  const wrongEventOpportunity = await client.bookingOpportunity.create({ data: { artistId, title: "Wrong band event" } });
  await client.bookingProspect.create({ data: {
    artistId, marketSprintId: sprint.id, opportunityId: wrongEventOpportunity.id, kind: "venue", name: "Wrong event", city: "OKC"
  } });
  await client.bandEvent.create({ data: {
    artistId: other, opportunityId: wrongEventOpportunity.id, type: "gig", status: "confirmed", title: "Wrong band"
  } });
  const foreign = await client.bookingProspect.create({ data: {
    artistId: other, kind: "venue", name: "Other band", city: "OKC", status: "qualified"
  } });
  await campaign(sprint.id, foreign.id, "sent");
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, title: "Show", stage: "closed" } });
  await client.bookingProspect.update({ where: { id: prospect.id }, data: { opportunityId: opportunity.id } });
  await client.bandEvent.create({ data: {
    artistId, opportunityId: opportunity.id, type: "gig", status: "completed", title: "Show"
  } });
  const cancelled = await client.bookingOpportunity.create({ data: { artistId, title: "Cancelled" } });
  await client.bookingProspect.update({ where: { id: outside.id }, data: { opportunityId: cancelled.id } });
  await client.bandEvent.create({ data: { artistId, opportunityId: cancelled.id, type: "gig", status: "cancelled", title: "Cancelled" } });
  assert.deepEqual(await service.progress(artistId, sprint.id), { qualified: 1, contacted: 2, booked: 2 });
  await assert.rejects(() => service.progress(other, sprint.id), (error) => error.getStatus() === 404);
  const operator = await client.operator.create({ data: { email: `sprint-${randomUUID()}@example.com`, name: "Example" } });
  operators.push(operator.id);
  const manualProspect = await client.bookingProspect.create({ data: {
    artistId, marketSprintId: sprint.id, kind: "venue", name: "Manual", city: "OKC"
  } });
  const draft = await campaign(sprint.id, manualProspect.id, "drafted");
  await client.bookingCampaignRecipient.update({ where: { id: draft.id }, data: { status: "drafted" } });
  const campaigns = new BookingCampaignsService({ client }, new AuditService({ client }), {}, {});
  await assert.rejects(() => campaigns.recordManualSend(other, draft.campaignId, draft.id, operator.email, operator.id),
    (error) => error.getStatus() === 404);
  await assert.rejects(() => campaigns.recordManualSend(other, foreignCampaign.id, foreignRecipient.id, operator.email, operator.id),
    (error) => error.getStatus() === 404);
  const failingAudit = new BookingCampaignsService({ client }, { log: async () => { throw new Error("audit unavailable"); } }, {}, {});
  await assert.rejects(() => failingAudit.recordManualSend(artistId, draft.campaignId, draft.id, operator.email, operator.id), /audit unavailable/);
  assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: draft.id } })).manualSendReportedAt, null);
  const [receipt, repeated] = await Promise.all([
    campaigns.recordManualSend(artistId, draft.campaignId, draft.id, operator.email, operator.id),
    campaigns.recordManualSend(artistId, draft.campaignId, draft.id, operator.email, operator.id)
  ]);
  assert.ok(receipt.manualSendReportedAt);
  assert.deepEqual(repeated, receipt);
  assert.equal((await service.progress(artistId, sprint.id)).contacted, 3);
  assert.equal(await client.bookingCampaignDelivery.count({ where: { recipientId: draft.id, status: "drafted" } }), 1);
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: draft.id, action: "booking_campaign.manual_send_recorded" } }), 1);
  await campaigns.recordManualSend(artistId, draft.campaignId, draft.id, operator.email, operator.id, true);
  assert.equal((await service.progress(artistId, sprint.id)).contacted, 2);
  await client.bookingCampaignDelivery.updateMany({ where: { recipientId: draft.id }, data: { status: "unknown" } });
  await assert.rejects(() => campaigns.recordManualSend(artistId, draft.campaignId, draft.id, operator.email, operator.id),
    (error) => error.getStatus() === 400);

});
