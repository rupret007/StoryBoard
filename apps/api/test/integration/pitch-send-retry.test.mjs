import { createRequire } from "node:module";
const { approvalContentHash } = createRequire(import.meta.url)("../../dist/approvals/approval-content-hash.js");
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
const [{ createPrismaClient }, { ApprovalsService }, { BookingCampaignsService }, { BookingProfilesService }, { ContactsService }] = await Promise.all([
  load("lib/prisma"), load("approvals/approvals.service"), load("booking/booking-campaigns.service"), load("booking/booking-profiles.service"), load("contacts/contacts.service")
]);
const client = createPrismaClient();
const prisma = { client };
const audit = { log: async () => {} };
const artists = [];
const approvalOwners = [];
const actor = "operator@example.test";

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

async function fixture(sendMessage, emails, gmailReplyTracking, deliveryMode = "send_on_execution") {
  const artist = await client.artist.create({ data: { slug: `pitch-retry-${randomUUID()}`, name: "Example Band" } });
  const artistId = artist.id;
  artists.push(artistId);
  const approvalOwner = await client.operator.create({ data: { email: randomUUID() + "@example.test" } });
  approvalOwners.push(approvalOwner.id);
  await client.artistMembership.create({ data: { artistId, operatorId: approvalOwner.id, role: "owner" } });
  const profiles = new BookingProfilesService(prisma, audit);
  await profiles.put(artistId, {
    homeCity: "Oklahoma City", genres: ["rock"], targetCapacityMin: 100, targetCapacityMax: 300, bookingPitch: "Is there an open January date?"
  });
  const approvals = new ApprovalsService(prisma, audit, { resolveForArtist: async () => ({ gmailSimulation: true, gmail: { mode: "mock", sendMessage, draftMessage: sendMessage }, ...(gmailReplyTracking ? { gmailReplyTracking } : {}) }) },
    { enqueueApprovalNotify: async () => {} });
  const campaigns = new BookingCampaignsService(prisma, audit, profiles, approvals);
  const contacts = new ContactsService(prisma, audit);
  const campaign = await campaigns.create(artistId, {
    name: "January inquiries", subjectTemplate: "January availability", bodyTemplate: "{{bookingPitch}}", deliveryMode
  });
  for (const [index, email] of emails.entries()) {
    const name = `Example Room ${index + 1}`;
    const venue = await client.venue.create({ data: { artistId, name, city: "Oklahoma City" } });
    const contact = await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Example Booking Desk", email } });
    const prospect = await client.bookingProspect.create({
      data: { artistId, name, city: "Oklahoma City", kind: "venue", status: "qualified", venueId: venue.id, contactId: contact.id }
    });
    await campaigns.addRecipient(artistId, campaign.id, { prospectId: prospect.id, contactId: contact.id });
  }
  const prepare = () => campaigns.prepareApproval(artistId, campaign.id, {}, actor);
  const inspect = () => campaigns.get(artistId, campaign.id);
  const approve = (id) => afterReview(approvals, approvalOwner.id).approve(artistId, id, actor);
  const execute = (id) => afterReview(approvals, approvalOwner.id).executeApproved(artistId, id, actor);
  const updateContact = (id, email) => contacts.update(artistId, id, { email }, actor);
  return { artistId, prisma, approvals, prepare, inspect, approve, execute, updateContact };
}

test("an approved pitch batch stops before sending when a CRM email changes", async () => {
  const attempts = [];
  const { prepare, inspect, approve, execute, updateContact } = await fixture(async (input) => {
    attempts.push(input.to);
    return { messageId: `example-message-${attempts.length}`, preview: "" };
  }, ["unchanged@example.test", "old-booker@example.test"]);
  const { approval } = await prepare();
  await approve(approval.id);
  const recipient = (await inspect()).recipients.find(({ contact }) => contact.email === "old-booker@example.test");
  await updateContact(recipient.contactId, "new-booker@example.test");

  await assert.rejects(execute(approval.id), (error) => error?.getStatus?.() === 400 && /recipient has changed.*Nothing was sent/.test(error.message));
  assert.deepEqual(attempts, []);
  const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
  assert.equal(saved.executionAttemptedAt, null);
  assert.equal(saved.status, "approved");
});

test("an approved campaign pitch stops before sending when its CRM contact is deleted", async () => {
  const { prepare, inspect, approve, execute } = await fixture(async () => {
    assert.fail("A pitch with a deleted contact must not reach Gmail");
  }, ["deleted-booker@example.test"]);
  const { approval } = await prepare();
  await approve(approval.id);
  const [recipient] = (await inspect()).recipients;
  await client.contact.delete({ where: { id: recipient.contactId } });

  await assert.rejects(execute(approval.id), (error) => error?.getStatus?.() === 400 && /recipient has changed.*Nothing was sent/.test(error.message));
  const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
  assert.equal(saved.executionAttemptedAt, null);
  assert.equal(saved.status, "approved");
});

test("a declined Gmail write can be prepared again without sending the successful recipient twice", async () => {
  const attempts = [];
  const rejected = "rejected@example.test";
  const accepted = "accepted@example.test";
  const { prepare, inspect, approve, execute } = await fixture(async (input) => {
    attempts.push(input.to);
    if (input.to === rejected && attempts.filter((to) => to === rejected).length === 1) {
      throw Object.assign(new Error("Gmail rejected the request"), { response: { status: 403, data: { error: { code: 403 } } } });
    }
    return { messageId: `example-message-${attempts.length}`, threadId: `example-thread-${attempts.length}`, preview: "" };
  }, [accepted, rejected]);
  const first = await prepare();
  const saved = first.approval.payload.drafts.find(({ message }) => message.to === rejected);
  saved.message.headers = { "List-Unsubscribe": "<https://example.test/unsubscribe>" };
  await client.approvalRequest.update({
    where: { id: first.approval.id },
    data: { payload: { ...first.approval.payload, bookingAgentCompliance: true } }
  });
  // This fixture write stands in for content prepared with compliance headers, so
  // rebind it the way a fresh review would before the owner approves.
  const edited = await client.approvalRequest.findUniqueOrThrow({ where: { id: first.approval.id } });
  await client.approvalRequest.update({ where: { id: edited.id }, data: { contentHash: approvalContentHash(edited) } });
  await approve(first.approval.id);
  const partial = await execute(first.approval.id);
  assert.equal(partial.status, "failed");
  assert.equal(partial.executionState, "failed");
  assert.deepEqual(partial.payload.executionResult.sent.map(({ status }) => status).sort(), ["failed", "sent"]);
  const campaign = await inspect();
  assert.equal(campaign.approvalState.lifecycleStage, "send_rejected");
  assert.equal(campaign.recipients.find(row => row.status === "sent").sendEvidence, "simulation");
  assert.doesNotMatch(JSON.stringify(campaign), /executionResult|providerMessageId|"deliveries"/);
  assert.equal(campaign.approvalState.canPrepareReplacement, true);
  const [one, two] = await Promise.all([prepare(), prepare()]);
  assert.notEqual(one.approval.id, first.approval.id);
  assert.equal(one.approval.id, two.approval.id);
  const replacement = one.reused ? two : one;
  assert.deepEqual(replacement.previews.map(({ to }) => to), [rejected]);
  assert.deepEqual(replacement.approval.payload.drafts, [saved]);
  assert.equal(replacement.approval.payload.bookingAgentCompliance, true);
  assert.equal(replacement.approval.status, "pending");
  assert.deepEqual([...attempts].sort(), [accepted, rejected]);
  await assert.rejects(() => execute(first.approval.id), /previously failed/);
  await assert.rejects(() => execute(replacement.approval.id), /Only approved/);
  await approve(replacement.approval.id);
  assert.equal((await execute(replacement.approval.id)).status, "executed");
  assert.deepEqual([...attempts].sort(), [accepted, rejected, rejected]);
});

test("a dropped connection leaves the original pitch unconfirmed and blocks an unchecked repeat", async () => {
  const sends = [];
  const { prepare, inspect, approve, execute } = await fixture(async ({ to }) => {
    sends.push(to);
    if (to === "rejected@example.test") {
      throw Object.assign(new Error("Gmail rejected the request"), { response: { status: 403, data: { error: { code: 403 } } } });
    }
    throw new Error("Connection dropped before Gmail responded");
  }, ["uncertain@example.test", "rejected@example.test"]);
  const first = await prepare();
  await approve(first.approval.id);
  const failed = await execute(first.approval.id);
  assert.equal(failed.executionState, "unknown");
  assert.deepEqual(failed.payload.executionResult.sent.map(({ status }) => status).sort(), ["failed", "unknown"]);
  const campaign = await inspect();
  assert.equal(campaign.approvalState.lifecycleStage, "execution_unknown");
  assert.equal(campaign.approvalState.canPrepareReplacement, false);
  assert.equal((await prepare()).approval.id, first.approval.id);
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(() => execute(first.approval.id), /confirm delivery/);
  }
  assert.deepEqual(sends.sort(), ["rejected@example.test", "uncertain@example.test"]);
});

test("a rejected follow-up leaves the schedule unchanged while an uncertain one requires reconciliation", async () => {
  const { BookingFollowUpsService } = await load("booking/booking-follow-ups.service");
  let phase = "initial";
  const { artistId, prisma, approvals, prepare, inspect, approve, execute } = await fixture(async ({ to }) => {
    if (phase === "follow-up") {
      if (to === "rejected@example.test") throw Object.assign(new Error("private provider detail"), {
        response: { status: 403, data: { error: { code: 403 } } }
      });
      throw new Error("private connection detail");
    }
    return { messageId: `message-${to}`, threadId: `thread-${to}`, preview: "" };
  }, ["rejected@example.test", "uncertain@example.test"]);
  const initial = await prepare();
  await approve(initial.approval.id);
  assert.equal((await execute(initial.approval.id)).status, "executed");
  const recipients = (await inspect()).recipients;
  const dueAt = new Date(Date.now() - 86400000);
  await prisma.client.bookingCampaignRecipient.updateMany({
    where: { id: { in: recipients.map(({ id }) => id) } },
    data: { followUpDueAt: dueAt }
  });
  const followUps = new BookingFollowUpsService(prisma, approvals);
  const prepared = await followUps.prepare(artistId, { recipientIds: recipients.map(({ id }) => id) }, actor);
  const approval = prepared.approvals[0].approval;
  await approve(approval.id);
  phase = "follow-up";
  const result = await execute(approval.id);
  assert.deepEqual(result.payload.executionResult.sent.map(({ status }) => status).sort(), ["failed", "unknown"]);
  assert.doesNotMatch(JSON.stringify(result.payload.executionResult), /private/);
  for (const recipient of recipients) {
    const saved = await prisma.client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: recipient.id } });
    assert.equal(saved.followUpCount, 0);
    assert.equal(saved.followUpDueAt.toISOString(), dueAt.toISOString());
  }
  assert.equal(await prisma.client.task.count({ where: { artistId, sourceKey: { startsWith: `follow_up_unconfirmed:${approval.id}:` } } }), 1);
});

test("campaign sends retain the actual Gmail tracking provenance", async () => {
  for (const tracking of [{ kind: "manual" }, { kind: "band", mailboxId: "example-version" }]) {
    const { prepare, approve, execute } = await fixture(async () => ({
      messageId: "example-message", threadId: "example-thread", preview: ""
    }), ["booker@example.test"], tracking);
    const { approval } = await prepare();
    await approve(approval.id);
    const result = await execute(approval.id);
    assert.deepEqual(result.payload.executionResult.gmailReplyTracking, tracking);
  }
});

test("draft-only campaign refuses the entire batch after a recipient address changes", async () => {
  const attempts = [];
  const { prepare, inspect, approve, execute, updateContact } = await fixture(async ({ to }) => {
    attempts.push(to);
    return { draftId: "draft-" + attempts.length, preview: "" };
  }, ["stable@example.test", "old@example.test"], undefined, "draft_only");
  const { approval } = await prepare();
  assert.equal(approval.actionType, "outbound_email_batch");
  await approve(approval.id);
  const recipient = (await inspect()).recipients.find(({ contact }) => contact.email === "old@example.test");
  await updateContact(recipient.contactId, "replacement@example.test");
  await assert.rejects(execute(approval.id), /recipient has changed/);
  assert.deepEqual(attempts, []);
  const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
  assert.equal(saved.executionAttemptedAt, null);
  assert.equal(saved.status, "approved");
});

test("the claim holds both recipient and contact until commit without locking other bands", async () => {
  const { lockBookingRecipients } = await load("booking/follow-up-guard");
  const setup = async email => {
    const { artistId, inspect } = await fixture(async () => assert.fail("No provider access"), [email]);
    const [recipient] = (await inspect()).recipients;
    return { artistId, recipient };
  };
  const own = await setup("first@example.test");
  const other = await setup("second@example.test");
  const contactLock = id => client.$queryRaw`SELECT id FROM "Contact" WHERE id = ${id} FOR UPDATE NOWAIT`;
  const recipientLock = id => client.$queryRaw`SELECT id FROM "BookingCampaignRecipient" WHERE id = ${id} FOR UPDATE NOWAIT`;
  await client.$transaction(async tx => {
    await lockBookingRecipients(tx, own.artistId, [own.recipient.id, other.recipient.id]);
    await assert.rejects(async () => contactLock(own.recipient.contactId), /55P03|could not obtain lock/i);
    await assert.rejects(async () => recipientLock(own.recipient.id), /55P03|could not obtain lock/i);
    assert.equal((await contactLock(other.recipient.contactId)).length, 1);
    assert.equal((await recipientLock(other.recipient.id)).length, 1);
  });
  assert.equal((await contactLock(own.recipient.contactId)).length, 1);
  assert.equal((await recipientLock(own.recipient.id)).length, 1);
});
