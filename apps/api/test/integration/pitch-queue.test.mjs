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
const [{ createPrismaClient }, { ApprovalsService }, { mockAdapters }] = await Promise.all([
  load("lib/prisma"), load("approvals/approvals.service"), load("integrations/adapters/mock/mock-adapters")
]);
const client = createPrismaClient();
const artists = [];
const approvalOwners = [];
let providerReads = 0;
const service = new ApprovalsService({ client }, null, {
  resolveForArtist: async () => {
    providerReads++;
    return mockAdapters;
  }
}, null);

after(async () => {
  try {
    await client.bookingCampaign.deleteMany({ where: { artistId: { in: artists } } });
    await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
    await client.artist.deleteMany({ where: { id: { in: artists } } });
  } finally {
    await client.operator.deleteMany({ where: { id: { in: approvalOwners } } });
  await client.$disconnect();
  }
});

async function band() {
  const id = `pitch-queue-${randomUUID()}`;
  await client.artist.create({ data: { id, slug: id, name: "Example Band" } });
  artists.push(id);
  return id;
}

const date = (day) => new Date(`2026-12-${String(day).padStart(2, "0")}T12:00:00Z`);
const message = { to: "booker@example.test", subject: "Booking inquiry", body: "Is the room open in May?" };
const approval = (artistId, id, day, options = {}) => client.approvalRequest.create({ data: {
  id: `${artistId}-${id}`, artistId, title: id, status: "pending", actionType: "outbound_email_batch",
  createdAt: date(day), payload: { drafts: [{ message }] }, ...options
} });
const venue = (artistId, name, facts) => client.venue.create({ data: { artistId, name, city: "Example City", ...facts } });

async function pitch(artistId, name, day, venues, { status = "pending", deliveryMode = "draft_only" } = {}) {
  const campaign = await client.bookingCampaign.create({ data: { artistId, name, deliveryMode, subjectTemplate: message.subject, bodyTemplate: message.body } });
  const recipients = [];
  for (const room of venues) {
    const prospect = await client.bookingProspect.create({ data: { artistId, venueId: room.id, kind: "venue", name: room.name, city: room.city } });
    recipients.push(await client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id } }));
  }
  const row = await approval(artistId, name, day, {
    status,
    actionType: deliveryMode === "send_on_execution" ? "outbound_email_send_batch" : "outbound_email_batch",
    payload: {
      drafts: recipients.map(() => ({ message })),
      campaign: { campaignId: campaign.id, deliveryMode, recipients: recipients.map(({ id }) => ({ recipientId: id, followUpDueAt: date(28).toISOString() })) }
    }
  });
  await client.bookingCampaign.update({ where: { id: campaign.id }, data: { approvalRequestId: row.id } });
  await client.bookingCampaignDelivery.createMany({ data: recipients.map(({ id }) => ({ artistId, approvalId: row.id, recipientId: id })) });
  return row;
}

test("pending pitch approvals keep their queue slots but rank across pages by the existing venue fit score", async () => {
  const artistId = await band();
  const otherArtistId = await band();
  await client.artistBookingProfile.create({ data: { artistId, targetCapacityMin: 100, targetCapacityMax: 300, typicalDraw: 100, genres: ["Rock"] } });
  await client.bandBookingRules.create({ data: { artistId, maxDriveMinutes: 120 } });
  const strong = await venue(artistId, "Example Hall", { capacity: 200, genres: ["Rock"], driveMinutesFromBase: 40 });
  const weak = await venue(artistId, "Example Arena", { capacity: 2000, genres: ["Jazz"], driveMinutesFromBase: 400 });
  const unknown = await venue(artistId, "Example Room", {});
  const foreign = await venue(otherArtistId, "Outside Workspace", { capacity: 100, genres: ["Rock"] });

  const unscored = await pitch(artistId, "Unknown pitch", 1, [unknown]);
  const reply = await approval(artistId, "Reply to a venue", 2, { payload: { drafts: [{ message: { ...message, threadId: "example-thread" } }], bookingReplyId: "reply-1" } });
  const low = await pitch(artistId, "Low pitch", 3, [weak]);
  const batch = await pitch(artistId, "Three-room pitch", 4, [weak, strong, unknown]);
  const high = await pitch(artistId, "Best pitch", 5, [strong], { status: "proposed", deliveryMode: "send_on_execution" });
  const commandPitch = await approval(artistId, "Command pitch", 5, { payload: { proposedInCommand: true, drafts: [{ venueId: strong.id, message }] } });
  const alreadyApproved = await pitch(artistId, "Already approved", 6, [strong], { status: "approved" });
  const mismatched = await pitch(artistId, "Missing linked venue", 7, [foreign]);
  await pitch(otherArtistId, "Outside approval", 1, [foreign]);

  const first = await service.workQueue(artistId, true, { limit: 3 }, true);
  const second = await service.workQueue(artistId, true, { limit: 3, offset: 3 }, true);
  const third = await service.workQueue(artistId, false, { limit: 3, offset: 6 });
  assert.deepEqual(first.pendingDecision.map(({ id }) => id), [high.id, reply.id, commandPitch.id]);
  assert.deepEqual(second.pendingDecision.map(({ id }) => id), [batch.id, low.id, unscored.id]);
  assert.deepEqual(third.pendingDecision.map(({ id }) => id), [mismatched.id]);
  assert.equal(first.counts.pendingDecision, 7);
  assert.equal(first.pendingDecision[0].actionType, "outbound_email_send_batch");
  assert.equal(first.pendingDecision[0].pitchFit.score, 100);
  assert.equal(second.pendingDecision[0].pitchFit.score, 50);
  assert.equal(second.pendingDecision[0].pitchFit.scoredVenueCount, 2);
  assert.equal(second.pendingDecision[0].pitchFit.venueCount, 3);
  assert.equal(second.pendingDecision[1].pitchFit.score, 0);
  assert.equal(second.pendingDecision[2].pitchFit.score, null);
  assert.ok(first.pendingDecision[0].pitchFit.reasons.includes("Capacity 200 fits your 100-300 target"));
  assert.ok(second.pendingDecision[0].pitchFit.reasons.some((reason) => reason.includes("Example Hall")));
  assert.equal(first.pendingDecision[1].pitchFit, undefined);
  assert.equal(third.readyToExecute[0].id, alreadyApproved.id);
  assert.equal(third.readyToExecute[0].pitchFit, undefined);
  assert.equal(third.pendingDecision[0].capabilities.canApprove, false);
  assert.ok(third.pendingDecision[0].pitchFit.reasons.every((reason) => !reason.includes(foreign.name)));
  for (const item of [...first.pendingDecision, ...second.pendingDecision, ...third.pendingDecision].filter((item) => item.id !== reply.id)) {
    assert.ok(item.pitchFit.reasons.length >= 1 && item.pitchFit.reasons.length <= 3);
  }

  const again = await service.workQueue(artistId, true, { limit: 3 }, true);
  assert.deepEqual(again.pendingDecision.map(({ id, pitchFit }) => [id, pitchFit]), first.pendingDecision.map(({ id, pitchFit }) => [id, pitchFit]));
  assert.equal(providerReads, 0);
  assert.equal(await client.approvalRequest.count({ where: { artistId, status: { in: ["pending", "proposed"] } } }), 7);
});

test("January campaign drafts can be explicitly approved to send, and concurrent execution sends once", async () => {
  const artistId = await band();
  const otherArtistId = await band();
  const approvalOwner = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
  approvalOwners.push(approvalOwner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: approvalOwner.id, role: "owner" } });
  const hall = await venue(artistId, "Example January Room", {});
  const contact = await client.contact.create({
    data: { artistId, venueId: hall.id, fullName: "Example Booking Desk", email: message.to }
  });
  const pending = await pitch(artistId, "January in Oklahoma City", 5, [hall]);
  await client.bookingCampaignRecipient.updateMany({
    where: { campaignId: pending.payload.campaign.campaignId },
    data: { contactId: contact.id, status: "approval_requested" }
  });
  const draftOnly = await pitch(artistId, "January draft only", 5, [hall]);
  const untracked = await approval(artistId, "Untracked mail", 5);
  const sent = [];
  const approvals = new ApprovalsService({ client }, { log: async () => {} }, {
    resolveForArtist: async () => ({
      ...mockAdapters,
      gmailSimulation: true,
      gmail: {
        mode: "mock",
        draftMessage: async () => assert.fail("No Gmail draft should be created"),
        sendMessage: async (email) => {
          sent.push(email.to);
          return { messageId: "example-message", threadId: "example-thread", preview: "" };
        }
      }
    })
  }, { enqueueApprovalNotify: async () => {} });
  assert.equal((await approvals.workQueue(artistId, true)).capabilities.canExecute, true);
  await assert.rejects(() => afterReview(approvals, approvalOwner.id).executeApproved(artistId, pending.id, "operator@example.test"), /Only approved/);
  await assert.rejects(() => afterReview(approvals, approvalOwner.id).approve(otherArtistId, pending.id, "operator@example.test", null, { send: true }), /Approval not found/);
  await assert.rejects(() => afterReview(approvals, approvalOwner.id).approve(artistId, untracked.id, "operator@example.test", null, { send: true }), /campaign pitch/);
  await assert.rejects(() => afterReview(approvals, approvalOwner.id).approve(artistId, draftOnly.id, "operator@example.test", null, { send: true }), /campaign or a recipient has changed/);
  const ordinary = await afterReview(approvals, approvalOwner.id).approve(artistId, draftOnly.id, "operator@example.test");
  assert.equal(ordinary.actionType, "outbound_email_batch");
  const approved = await afterReview(approvals, approvalOwner.id).approve(artistId, pending.id, "operator@example.test", null, { send: true });
  assert.equal(approved.actionType, "outbound_email_send_batch");
  assert.equal(approved.status, "approved");
  assert.equal(approved.revision, 2);
  const decision = await client.approvalDecision.findFirstOrThrow({ where: { artistId, approvalId: pending.id } });
  assert.equal(decision.expectedRevision, 1);
  assert.notEqual(decision.contentHash, approved.contentHash);
  assert.equal(decision.resultHash, approved.contentHash);
  assert.equal(approved.approvedSnapshot.actionType, approved.actionType);
  assert.deepEqual(approved.payload.drafts, pending.payload.drafts);
  assert.deepEqual(sent, []);
  const results = await Promise.allSettled([
    afterReview(approvals, approvalOwner.id).executeApproved(artistId, pending.id, "operator@example.test"),
    afterReview(approvals, approvalOwner.id).executeApproved(artistId, pending.id, "operator@example.test")
  ]);
  assert.equal(results.filter(({ status }) => status === "fulfilled").length, 1);
  assert.deepEqual(sent, [message.to]);
  const [delivery] = await client.bookingCampaignDelivery.findMany({ where: { approvalId: pending.id } });
  assert.equal(delivery.status, "sent");
  assert.equal(delivery.providerThreadId, "example-thread");
  const audits = await client.auditEvent.findMany({ where: { artistId, aggregateId: pending.id, action: "approval.approved" } });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].metadata.actionType, "outbound_email_send_batch");
});

test("an older approved campaign cannot claim delivery without Gmail", async () => {
  const artistId = await band();
  const owner = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
  approvalOwners.push(owner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: owner.id, role: "owner" } });
  const hall = await venue(artistId, "Example Hall", {});
  const contact = await client.contact.create({ data: { artistId, venueId: hall.id, fullName: "Booker", email: message.to } });
  const approvals = new ApprovalsService({ client }, { log: async () => {} }, {
    resolveForArtist: async () => mockAdapters, artistHasGoogleConnection: async () => false
  }, { enqueueApprovalNotify: async () => {} });
  for (const deliveryMode of ["draft_only", "send_on_execution"]) {
    const row = await pitch(artistId, deliveryMode, 5, [hall], { status: "approved", deliveryMode });
    const { recipientId } = row.payload.campaign.recipients[0];
    await client.bookingCampaignRecipient.update({
      where: { id: recipientId }, data: { contactId: contact.id, status: "approval_requested" }
    });
    await assert.rejects(afterReview(approvals, owner.id).executeApproved(artistId, row.id, owner.email),
      error => error.getStatus?.() === 400 && /Gmail is not connected/.test(error.message));
    const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(saved.status, "approved");
    assert.equal(saved.executionAttemptedAt, null);
    assert.equal(saved.executionClaimId, null);
    const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { approvalId: row.id } });
    assert.equal(delivery.status, "pending");
  }
});

test("a pitch prepared by asking Duder, or a campaign follow-up, stays put without Gmail", async () => {
  const artistId = await band();
  const owner = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
  approvalOwners.push(owner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: owner.id, role: "owner" } });
  const hall = await venue(artistId, "Example Lantern Hall", {});
  const approvals = new ApprovalsService({ client }, { log: async () => {} }, {
    resolveForArtist: async () => mockAdapters, artistHasGoogleConnection: async () => false
  }, { enqueueApprovalNotify: async () => {} });
  const command = { proposedInCommand: true, provider: "gmail", drafts: [{ venueId: hall.id, message }] };
  const refused = error => error.getStatus?.() === 400 && /Gmail is not connected\. Nothing was drafted or sent/.test(error.message);

  const waiting = await approval(artistId, "Draft outreach emails", 5, { payload: command });
  await assert.rejects(afterReview(approvals, owner.id).approve(artistId, waiting.id, owner.email), refused);
  // Approved before this check existed.
  const older = await approval(artistId, "Older outreach", 5, { payload: command, status: "approved" });
  await assert.rejects(afterReview(approvals, owner.id).executeApproved(artistId, older.id, owner.email), refused);
  const rows = await client.approvalRequest.findMany({ where: { id: { in: [waiting.id, older.id] } }, orderBy: { title: "asc" } });
  assert.deepEqual(rows.map(row => [row.status, row.executionState, row.executionAttemptedAt, row.payload.executionResult]),
    [["pending", "none", null, undefined], ["approved", "none", null, undefined]]);

  const { isVenuePitch } = (await import("../../dist/approvals/gmail-provider-guard.js")).default;
  assert.equal(isVenuePitch({ drafts: [], followUp: { campaignId: "c", step: 1 } }), true);
  assert.equal(isVenuePitch({ drafts: [], networkIdentityKey: "k" }), false);
});
