import process from "node:process";
import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bandToday } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, approvalsMod, campaignsMod, profilesMod, followUpsMod, repliesMod, mockMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/booking-campaigns.service.js"),
  load("booking/booking-profiles.service.js"),
  load("booking/booking-follow-ups.service.js"),
  load("booking/booking-replies.service.js"),
  load("integrations/adapters/mock/mock-adapters.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const created = { artists: [], operators: [] };
after(async () => {
  // Recipients restrict prospect deletes, so campaigns go first.
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const DAY = 86_400_000;

function recordingGmail() {
  const sent = [];
  const drafted = [];
  const failure = { send: null };
  return {
    sent, drafted, failure,
    adapter: {
      id: "gmail", mode: "mock",
      async draftMessage(input) { drafted.push(input); return { draftId: `example-draft-${drafted.length}`, threadId: input.threadId ?? `example-thread-d${drafted.length}`, preview: input.subject }; },
      async sendMessage(input) {
        if (failure.send) throw new Error(failure.send);
        sent.push(input); return { messageId: `example-message-${sent.length}`, threadId: input.threadId ?? `example-thread-s${sent.length}`, preview: input.subject }; },
      async getTrackedThread() { return []; }
    }
  };
}

async function setup(deliveryMode = "send_on_execution", queue = { enqueueApprovalNotify: async () => undefined }) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Stalemate", slug: `example-cadence-${suffix}` } });
  created.artists.push(artist.id);
  const operator = await client.operator.create({ data: { email: `owner-${suffix}@example.com` } });
  created.operators.push(operator.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  const gmail = recordingGmail();
  const registry = { resolveForArtist: async () => ({ ...mockMod.mockAdapters, gmailSimulation: true, gmail: gmail.adapter }), artistHasGoogleConnection: async () => false };
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, queue);
  const campaigns = new campaignsMod.BookingCampaignsService(prisma, audit, new profilesMod.BookingProfilesService(prisma, audit), approvals);
  const followUps = new followUpsMod.BookingFollowUpsService(prisma, approvals);
  const replies = new repliesMod.BookingRepliesService(prisma, { get: () => undefined, getOrThrow: () => { throw new Error("not used"); } }, registry, audit, approvals);
  const campaign = await client.bookingCampaign.create({
    data: { artistId: artist.id, name: "Example spring run", subjectTemplate: "Booking — {{artistName}}", bodyTemplate: "Hi {{contactName}}", deliveryMode }
  });
  return { artist, operator, gmail, registry, approvals, campaigns, followUps, replies, campaign };
}

/** A venue that already got its first pitch `daysAgo` days ago. */
async function pitchedVenue(ctx, name, { daysAgo = 8, stage = "outreach", status = "sent", email = `${name.toLowerCase().replace(/\W+/g, "-")}@example.com`, followUpAfterDays = 7 } = {}) {
  const artistId = ctx.artist.id;
  const contact = await client.contact.create({ data: { artistId, fullName: `${name} Booker`, email } });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, title: `${name} pitch`, stage } });
  const prospect = await client.bookingProspect.create({
    data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id, opportunityId: opportunity.id }
  });
  const sentAt = new Date(Date.now() - daysAgo * DAY);
  const dueAt = new Date(sentAt.getTime() + followUpAfterDays * DAY);
  const task = await client.task.create({ data: { artistId, opportunityId: opportunity.id, title: `Follow up with ${name}`, ownerLabel: "Booking campaign", dueAt } });
  const recipient = await client.bookingCampaignRecipient.create({
    data: { campaignId: ctx.campaign.id, prospectId: prospect.id, contactId: contact.id, opportunityId: opportunity.id, status,
      followUpDueAt: dueAt, followUpTaskId: task.id }
  });
  const pitch = await client.approvalRequest.create({ data: {
    artistId, title: "Example first pitch", status: "executed", actionType: "outbound_email_send_batch",
    payload: {
      executionResult: { gmailMode: "mock" },
      drafts: [{ message: { to: email, subject: "Booking inquiry", body: "Hi" } }],
      campaign: { campaignId: ctx.campaign.id, recipients: [{ recipientId: recipient.id, followUpDueAt: dueAt.toISOString() }], deliveryMode: "send_on_execution" }
    }
  } });
  await client.bookingCampaignDelivery.create({
    data: { artistId, approvalId: pitch.id, recipientId: recipient.id, status: "sent", providerThreadId: `example-pitch-thread-${recipient.id}`, sentAt }
  });
  return { contact, opportunity, prospect, recipient, task };
}

async function approveAndExecute(ctx, approvalId) {
  await afterReview(ctx.approvals).approve(ctx.artist.id, approvalId, ctx.operator.email, ctx.operator.id);
  return afterReview(ctx.approvals).executeApproved(ctx.artist.id, approvalId, ctx.operator.email, { actorOperatorId: ctx.operator.id });
}

test("the campaign worker prepares day-7 and day-14 Gmail drafts within the band's window and cap", async (t) => {
  const ctx = await setup("send_on_execution");
  const artistId = ctx.artist.id;
  await client.bookingAgentSettings.create({ data: { artistId, dailySendCap: 1 } });
  const waiting = await pitchedVenue(ctx, "Example Hall", { daysAgo: 8 });
  const next = await pitchedVenue(ctx, "Example Garage", { daysAgo: 7.25 });
  const early = await pitchedVenue(ctx, "Example Atrium", { daysAgo: 2, followUpAfterDays: 0 });
  await pitchedVenue(ctx, "Example Workshop");
  const draftOnly = await pitchedVenue(ctx, "Example Club", { status: "drafted" });
  const closed = await pitchedVenue(ctx, "Example Pavilion", { stage: "closed" });
  const optedOut = await pitchedVenue(ctx, "Example Loft", { email: "booker@optout.example.test" });
  await client.bookingOptOut.create({ data: { artistId, kind: "domain", value: "optout.example.test", source: "manual" } });
  const staleStatus = await pitchedVenue(ctx, "Example Patio");
  await client.bookingReply.create({ data: {
    artistId, recipientId: staleStatus.recipient.id, fromEmail: staleStatus.contact.email,
    providerMessageId: "example-out-of-office", providerThreadId: "example-thread", receivedAt: new Date()
  } });

  const checked = async (venue) => {
    const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { artistId, recipientId: venue.recipient.id } });
    return { deliveryId: delivery.id, subject: "Booking inquiry", inReplyTo: "<pitch@example.test>" };
  };
  const [pitch, secondPitch, ...blocked] = await Promise.all([waiting, next, early, draftOnly, closed, optedOut, staleStatus].map(checked));
  const now = new Date(`${bandToday(new Date(), "America/Chicago")}T16:00:00.000Z`);
  const sentAt = new Date(now.getTime() - 8 * DAY);
  await client.bookingCampaignDelivery.update({ where: { id: pitch.deliveryId }, data: { sentAt } });
  await client.bookingCampaignDelivery.update({ where: { id: secondPitch.deliveryId }, data: { sentAt: new Date(now.getTime() - 7.5 * DAY) } });
  await client.bookingCampaignRecipient.update({ where: { id: waiting.recipient.id }, data: { followUpDueAt: new Date(now.getTime() - DAY) } });
  await client.bookingCampaignRecipient.update({ where: { id: next.recipient.id }, data: { followUpDueAt: new Date(now.getTime() - DAY / 2) } });
  const run = (pitches, scanAt = now) => ctx.followUps.prepareScheduled(artistId, pitches, scanAt);
  assert.equal((await run([pitch, secondPitch], new Date(now.getTime() - 8 * 60 * 60 * 1000))).prepared, 0);
  assert.equal((await run(blocked)).prepared, 0);
  assert.equal((await run([])).prepared, 0);
  const first = await run([pitch, ...blocked]);
  assert.equal(first.prepared, 1);
  const [scheduled] = first.approvals;
  assert.deepEqual(scheduled.recipientIds, [waiting.recipient.id]);
  assert.equal(scheduled.approval.status, "pending");
  assert.equal(scheduled.approval.actionType, "outbound_email_batch");
  const firstMessage = scheduled.approval.payload.drafts[0].message;
  assert.equal(firstMessage.inReplyTo, pitch.inReplyTo);
  assert.equal(firstMessage.threadId, `example-pitch-thread-${waiting.recipient.id}`);
  assert.match(firstMessage.body, /upcoming night/);
  assert.equal((await run([pitch, secondPitch])).prepared, 0, "the daily cap includes the first prepared draft");
  await assert.rejects(
    afterReview(ctx.approvals).approve(artistId, scheduled.approval.id, ctx.operator.email, ctx.operator.id, { send: true }),
    /only a pending campaign pitch/i
  );
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
  assert.equal((await approveAndExecute(ctx, scheduled.approval.id)).status, "executed");
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 1]);
  const day14 = new Date(sentAt.getTime() + 14 * DAY);
  const recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: waiting.recipient.id } });
  assert.equal(recipient.followUpDueAt.toISOString(), day14.toISOString());
  const morningAfter = new Date(`${bandToday(new Date(day14.getTime() + DAY), "America/Chicago")}T16:00:00.000Z`);
  assert.equal((await run([pitch], new Date(now.getTime() + DAY))).prepared, 0, "the second draft waits until day 14");
  const second = await run([pitch], morningAfter);
  assert.equal(second.prepared, 1);
  assert.match(second.approvals[0].approval.payload.drafts[0].message.body, /one last note/i);
  assert.equal((await run([pitch], morningAfter)).prepared, 0);

  // A reply received after preparation still stops the approved draft at execution.
  const secondId = second.approvals[0].approval.id;
  await afterReview(ctx.approvals).approve(artistId, secondId, ctx.operator.email, ctx.operator.id);
  await client.bookingReply.create({ data: {
    artistId, recipientId: waiting.recipient.id, fromEmail: waiting.contact.email,
    providerMessageId: "example-late-reply", providerThreadId: firstMessage.threadId, receivedAt: morningAfter
  } });
  t.mock.timers.enable({ apis: ["Date"], now: morningAfter });
  await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, secondId, ctx.operator.email, { actorOperatorId: ctx.operator.id }), /a venue replied/);
  t.mock.timers.reset();
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 1]);
  assert.equal((await run([pitch], morningAfter)).prepared, 0);
});

test("an owner cadence of 3 then 5 days still prepares drafts only, caps at two, and still stops on reply", async (t) => {
  const ctx = await setup("draft_only");
  const artistId = ctx.artist.id;
  await client.artist.update({ where: { id: artistId }, data: { followUpFirstDays: 3, followUpSecondDays: 5 } });
  const due = await pitchedVenue(ctx, "Example Hall", { daysAgo: 4, status: "drafted", stage: "target", followUpAfterDays: 3 });
  const early = await pitchedVenue(ctx, "Example Room", { daysAgo: 1, status: "drafted", stage: "target", followUpAfterDays: 3 });

  const byId = (rows) => new Map(rows.map((row) => [row.recipientId, row]));
  let rows = byId(await ctx.followUps.list(artistId));
  assert.deepEqual([rows.get(due.recipient.id).due, rows.get(due.recipient.id).step], [true, 1]);
  assert.equal(rows.get(early.recipient.id).reason, "not_due");

  const prepared = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  assert.equal(prepared.prepared, 1);
  assert.equal(ctx.gmail.sent.length, 0, "preparing never sends");
  const executed = await approveAndExecute(ctx, prepared.approvals[0].approval.id);
  assert.equal(executed.status, "executed");
  assert.equal(ctx.gmail.sent.length, 0);
  assert.equal(ctx.gmail.drafted.length, 1);

  let recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: due.recipient.id } });
  assert.equal(recipient.followUpCount, 1);
  assert.ok(Math.abs(recipient.followUpDueAt.getTime() - (recipient.lastFollowUpAt.getTime() + 5 * DAY)) < 1000,
    "second follow-up uses the band's 5-day spacing");

  const later = new Date(Date.now() + 6 * DAY);
  rows = byId(await ctx.followUps.list(artistId, later));
  assert.deepEqual([rows.get(due.recipient.id).due, rows.get(due.recipient.id).step], [true, 2]);
  const second = await ctx.followUps.prepare(artistId, { recipientIds: [due.recipient.id] }, ctx.operator.email, ctx.operator.id, later);
  t.mock.timers.enable({ apis: ["Date"], now: later });
  await approveAndExecute(ctx, second.approvals[0].approval.id);
  t.mock.timers.reset();
  recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: due.recipient.id } });
  assert.equal(recipient.followUpCount, 2);
  assert.equal(recipient.followUpDueAt, null);
  rows = byId(await ctx.followUps.list(artistId, new Date(Date.now() + 90 * DAY)));
  assert.equal(rows.get(due.recipient.id).reason, "sequence_complete");

  const replied = await pitchedVenue(ctx, "Example Club", { daysAgo: 4, status: "replied", stage: "target" });
  assert.equal((await ctx.followUps.list(artistId)).find((row) => row.recipientId === replied.recipient.id), undefined);
  await client.bookingOptOut.create({ data: { artistId, kind: "email", value: "example-bar@example.com", source: "bounce" } });
  const bounced = await pitchedVenue(ctx, "Example Bar", { daysAgo: 4, status: "drafted", stage: "target", email: "example-bar@example.com" });
  assert.equal(byId(await ctx.followUps.list(artistId)).get(bounced.recipient.id).reason, "opted_out");
});

test("day-7 and day-14 follow-ups land in Approvals, send only on execution, then stop", async (t) => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const due = await pitchedVenue(ctx, "Example Hall");
  const early = await pitchedVenue(ctx, "Example Room", { daysAgo: 2 });
  const replied = await pitchedVenue(ctx, "Example Club", { status: "replied" });
  const optedOut = await pitchedVenue(ctx, "Example Bar", { email: "booker@optout.example.com" });
  await client.bookingOptOut.create({ data: { artistId, kind: "domain", value: "optout.example.com", source: "manual" } });
  const moved = await pitchedVenue(ctx, "Example Lounge", { stage: "offer" });

  const byId = (rows) => new Map(rows.map((row) => [row.recipientId, row]));
  let rows = byId(await ctx.followUps.list(artistId));
  assert.deepEqual([rows.get(due.recipient.id).due, rows.get(due.recipient.id).step], [true, 1]);
  assert.equal(rows.get(early.recipient.id).reason, "not_due");
  assert.equal(rows.get(replied.recipient.id), undefined, "replied venues are not pitched-and-waiting");
  assert.equal(rows.get(optedOut.recipient.id).reason, "opted_out");
  assert.equal(rows.get(moved.recipient.id).reason, "pipeline_moved_on");

  const prepared = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  assert.equal(prepared.prepared, 1);
  assert.equal(prepared.approvals.length, 1);
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: prepared.approvals[0].approval.id } });
  assert.equal(approval.status, "pending", "a person still has to approve it");
  assert.equal(approval.actionType, "outbound_email_send_batch");
  assert.equal(approval.payload.followUp.step, 1);
  assert.equal(approval.payload.drafts[0].message.to, "example-hall@example.com");
  assert.equal(approval.payload.drafts[0].message.threadId, `example-pitch-thread-${due.recipient.id}`);
  assert.match(approval.payload.drafts[0].message.subject, /Following up with Stalemate/);
  assert.equal(ctx.gmail.sent.length, 0, "preparing never sends");

  rows = byId(await ctx.followUps.list(artistId));
  assert.equal(rows.get(due.recipient.id).reason, "approval_pending");
  assert.equal((await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id)).prepared, 0, "no duplicate batch while one waits");

  const executed = await approveAndExecute(ctx, approval.id);
  assert.equal(executed.status, "executed");
  assert.equal(ctx.gmail.sent.length, 1);
  let recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: due.recipient.id } });
  assert.equal(recipient.followUpCount, 1);
  assert.ok(recipient.lastFollowUpAt);
  assert.ok(Math.abs(recipient.followUpDueAt.getTime() - (recipient.lastFollowUpAt.getTime() + 14 * DAY)) < 1000, "second follow-up is due 14 days after the first");
  assert.equal((await client.task.findUniqueOrThrow({ where: { id: due.task.id } })).status, "done");
  const nextTask = await client.task.findUniqueOrThrow({ where: { id: recipient.followUpTaskId } });
  assert.equal(nextTask.title, "Last follow-up with Example Hall");
  const delivery = await client.bookingCampaignDelivery.findUniqueOrThrow({ where: { approvalId_recipientId: { approvalId: approval.id, recipientId: due.recipient.id } } });
  assert.equal(delivery.status, "sent");

  rows = byId(await ctx.followUps.list(artistId));
  assert.equal(rows.get(due.recipient.id).reason, "not_due");
  const later = new Date(Date.now() + 15 * DAY);
  rows = byId(await ctx.followUps.list(artistId, later));
  assert.deepEqual([rows.get(due.recipient.id).due, rows.get(due.recipient.id).step], [true, 2]);

  const second = await ctx.followUps.prepare(artistId, { recipientIds: [due.recipient.id] }, ctx.operator.email, ctx.operator.id, later);
  const secondApproval = await client.approvalRequest.findUniqueOrThrow({ where: { id: second.approvals[0].approval.id } });
  assert.equal(secondApproval.payload.followUp.step, 2);
  assert.match(secondApproval.payload.drafts[0].message.subject, /One last note from Stalemate/);
  t.mock.timers.enable({ apis: ["Date"], now: later });
  await approveAndExecute(ctx, secondApproval.id);
  t.mock.timers.reset();
  recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: due.recipient.id } });
  assert.equal(recipient.followUpCount, 2);
  assert.equal(recipient.followUpDueAt, null);
  assert.equal(recipient.followUpTaskId, null);
  rows = byId(await ctx.followUps.list(artistId, new Date(Date.now() + 90 * DAY)));
  assert.equal(rows.get(due.recipient.id).reason, "sequence_complete");
  assert.equal(ctx.gmail.sent.length, 2);

  await assert.rejects(() => ctx.followUps.prepare(artistId, { recipientIds: [early.recipient.id] }, ctx.operator.email, ctx.operator.id), /follow-up is due/);
});

test("a reply that arrives after preparing stops the follow-up before anything is sent", async () => {
  const ctx = await setup();
  const venue = await pitchedVenue(ctx, "Example Theater");
  const prepared = await ctx.followUps.prepare(ctx.artist.id, {}, ctx.operator.email, ctx.operator.id);
  const approvalId = prepared.approvals[0].approval.id;
  await afterReview(ctx.approvals).approve(ctx.artist.id, approvalId, ctx.operator.email, ctx.operator.id);
  await ctx.campaigns.patchRecipient(ctx.artist.id, ctx.campaign.id, venue.recipient.id, { status: "replied" }, ctx.operator.email, ctx.operator.id);
  await assert.rejects(
    () => afterReview(ctx.approvals).executeApproved(ctx.artist.id, approvalId, ctx.operator.email, { actorOperatorId: ctx.operator.id }),
    /no longer allowed \(a venue replied\)\. Nothing was sent\./
  );
  assert.equal(ctx.gmail.sent.length, 0);
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
  assert.equal(approval.executionAttemptedAt, null, "the refused execute never claimed the approval");
  assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: venue.recipient.id } })).followUpCount, 0);
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: venue.opportunity.id } })).stage, "conversation");
});

test("rescheduling or clearing an approved follow-up pauses execution until it is due", async () => {
  const ctx = await setup();
  const venue = await pitchedVenue(ctx, "Example Room", { email: "booker@example.test" });
  const approvalId = await preparedAndApproved(ctx, venue);
  const setDueDate = (followUpDueAt) => ctx.campaigns.patchRecipient(
    ctx.artist.id, ctx.campaign.id, venue.recipient.id, { followUpDueAt }, ctx.operator.email, ctx.operator.id
  );
  await setDueDate(new Date(Date.now() + DAY).toISOString());
  await assertRefusedUnclaimed(ctx, approvalId, [venue], /not due/);

  await setDueDate(null);
  await assertRefusedUnclaimed(ctx, approvalId, [venue], /not due/);

  await setDueDate(venue.recipient.followUpDueAt.toISOString());
  const executed = await afterReview(ctx.approvals).executeApproved(ctx.artist.id, approvalId, ctx.operator.email, { actorOperatorId: ctx.operator.id });
  assert.equal(executed.status, "executed");
  assert.equal(ctx.gmail.sent.length, 1);
});

test("draft-only campaigns get follow-up drafts in the pitch thread, not sends", async () => {
  const ctx = await setup("draft_only");
  const venue = await pitchedVenue(ctx, "Example Cellar", { status: "drafted", stage: "target" });
  const prepared = await ctx.followUps.prepare(ctx.artist.id, {}, ctx.operator.email, ctx.operator.id);
  const approval = prepared.approvals[0].approval;
  assert.equal(approval.actionType, "outbound_email_batch");
  await approveAndExecute(ctx, approval.id);
  assert.equal(ctx.gmail.sent.length, 0);
  assert.equal(ctx.gmail.drafted.length, 1);
  assert.equal(ctx.gmail.drafted[0].threadId, `example-pitch-thread-${venue.recipient.id}`);
  const recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: venue.recipient.id } });
  assert.equal(recipient.followUpCount, 1);
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: venue.opportunity.id } })).stage, "target",
    "a Gmail draft is not proof the venue was contacted");
});

test("stages move forward from recorded signals only and never past offer", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const target = await pitchedVenue(ctx, "Example Garage", { stage: "target", status: "approval_requested" });
  const pitchApproval = await client.approvalRequest.create({ data: {
    artistId, title: "Example pitch", status: "pending", actionType: "outbound_email_send_batch",
    payload: { drafts: [{ message: { to: target.contact.email, subject: "Booking — Stalemate", body: "Hi" } }],
      campaign: { campaignId: ctx.campaign.id, deliveryMode: "send_on_execution", recipients: [{ recipientId: target.recipient.id, followUpDueAt: new Date(Date.now() + 7 * DAY).toISOString() }] } }
  } });
  await client.bookingCampaignDelivery.create({ data: { artistId, approvalId: pitchApproval.id, recipientId: target.recipient.id } });
  await approveAndExecute(ctx, pitchApproval.id);
  const stage = async (id) => (await client.bookingOpportunity.findUniqueOrThrow({ where: { id } })).stage;
  assert.equal(await stage(target.opportunity.id), "outreach", "an executed send moves target to outreach");

  await ctx.campaigns.patchRecipient(artistId, ctx.campaign.id, target.recipient.id, { status: "replied" }, ctx.operator.email, ctx.operator.id);
  assert.equal(await stage(target.opportunity.id), "conversation");

  const reply = await client.bookingReply.create({ data: {
    artistId, recipientId: target.recipient.id, opportunityId: target.opportunity.id, providerMessageId: `example-reply-${target.recipient.id}`,
    providerThreadId: "example-thread", fromEmail: target.contact.email, receivedAt: new Date()
  } });
  await ctx.replies.patch(artistId, reply.id, { intent: "offer" }, ctx.operator.email, ctx.operator.id);
  assert.equal(await stage(target.opportunity.id), "offer");
  await ctx.replies.patch(artistId, reply.id, { intent: "interested" }, ctx.operator.email, ctx.operator.id);
  assert.equal(await stage(target.opportunity.id), "offer", "never moves backwards");

  const hold = await pitchedVenue(ctx, "Example Arena", { stage: "hold" });
  await ctx.campaigns.patchRecipient(artistId, ctx.campaign.id, hold.recipient.id, { status: "replied" }, ctx.operator.email, ctx.operator.id);
  assert.equal(await stage(hold.opportunity.id), "hold");
  const declined = await pitchedVenue(ctx, "Example Pub", { stage: "outreach" });
  const declineReply = await client.bookingReply.create({ data: {
    artistId, recipientId: declined.recipient.id, opportunityId: declined.opportunity.id, providerMessageId: `example-reply-${declined.recipient.id}`,
    providerThreadId: "example-thread-2", fromEmail: declined.contact.email, receivedAt: new Date()
  } });
  await ctx.replies.patch(artistId, declineReply.id, { intent: "decline" }, ctx.operator.email, ctx.operator.id);
  assert.equal(await stage(declined.opportunity.id), "outreach", "a decline is left for a person to close");

  const automatic = await client.auditEvent.findMany({ where: { artistId, action: "booking.stage_changed", aggregateId: target.opportunity.id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(automatic.map(({ metadata }) => [metadata.from, metadata.to, metadata.automatic, metadata.signal]), [
    ["target", "outreach", true, "pitch_sent"],
    ["outreach", "conversation", true, "reply_received"],
    ["conversation", "offer", true, "offer_received"]
  ]);
});

test("a tracked Gmail decline closes a held opportunity and its expiry task exactly once", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Example Juniper Room", { stage: "hold" });
  const expires = new Date(Date.now() + 7 * DAY);
  await client.bookingOpportunity.update({ where: { id: venue.opportunity.id }, data: { holdExpiresOn: expires } });
  const expiryTask = await client.task.create({ data: {
    artistId, opportunityId: venue.opportunity.id, title: "Review the hold",
    sourceKey: `booking-hold:${venue.opportunity.id}:${expires.toISOString().slice(0, 10)}`
  } });
  await client.integrationConnection.create({ data: {
    artistId, provider: "google", status: "active", accountLabel: "band@example.test",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"]
  } });
  const threadId = `example-pitch-thread-${venue.recipient.id}`;
  const gmail = { ...ctx.gmail.adapter, mode: "real", async getTrackedThread(id) {
    assert.equal(id, threadId);
    return [{ messageId: "example-decline", threadId, fromEmail: venue.contact.email,
      subject: "Re: Booking", bodyText: "Thanks for reaching out. We will pass.", receivedAt: new Date().toISOString() }];
  } };
  const replies = new repliesMod.BookingRepliesService(prisma,
    { get: (key) => key === "GMAIL_REPLY_SYNC_ENABLED" },
    { resolveForArtist: async () => ({ gmail }), artistHasGoogleConnection: async (id) => id === artistId },
    audit, ctx.approvals);

  assert.deepEqual(await replies.sync(artistId), { checkedThreads: 1, created: 1, failed: 0 });
  assert.deepEqual(await replies.sync(artistId), { checkedThreads: 1, created: 0, failed: 0 });
  const opportunity = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: venue.opportunity.id } });
  assert.equal(opportunity.stage, "closed");
  assert.equal(opportunity.holdExpiresOn, null);
  assert.equal((await client.task.findUniqueOrThrow({ where: { id: expiryTask.id } })).status, "done");
  assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: venue.recipient.id } })).status, "declined");
  const stages = await client.auditEvent.findMany({ where: { artistId, aggregateId: opportunity.id, action: "booking.stage_changed" } });
  assert.deepEqual(stages.map(({ metadata }) => [metadata.from, metadata.to, metadata.signal]), [["hold", "closed", "decline_received"]]);
  assert.deepEqual([ctx.gmail.drafted.length, ctx.gmail.sent.length], [0, 0]);
});


/** Prepare one venue's follow-up and approve it, as a person would before clicking run. */
async function preparedAndApproved(ctx, venue) {
  const prepared = await ctx.followUps.prepare(ctx.artist.id, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id);
  const approvalId = prepared.approvals[0].approval.id;
  await afterReview(ctx.approvals).approve(ctx.artist.id, approvalId, ctx.operator.email, ctx.operator.id);
  return approvalId;
}

/** The approval was refused before any provider call and is still waiting, unclaimed. */
async function assertRefusedUnclaimed(ctx, approvalId, venues, pattern) {
  await assert.rejects(
    () => afterReview(ctx.approvals).executeApproved(ctx.artist.id, approvalId, ctx.operator.email, { actorOperatorId: ctx.operator.id }),
    (error) => error?.getStatus?.() === 400 && pattern.test(error.message)
  );
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0], "no provider call was made");
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
  assert.equal(approval.executionAttemptedAt, null, "the refused execute never claimed the approval");
  assert.equal(approval.status, "approved");
  for (const venue of venues) {
    const delivery = await client.bookingCampaignDelivery.findUniqueOrThrow({ where: { approvalId_recipientId: { approvalId, recipientId: venue.recipient.id } } });
    assert.equal(delivery.status, "pending");
    assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: venue.recipient.id } })).followUpCount, 0);
  }
}

test("an opt-out recorded after preparing blocks the send even though the venue is still marked sent", async () => {
  for (const [kind, value] of [["email", "example-hall@example.com"], ["domain", "example.com"]]) {
    const ctx = await setup();
    const venue = await pitchedVenue(ctx, "Example Hall");
    const approvalId = await preparedAndApproved(ctx, venue);
    await client.bookingOptOut.create({ data: { artistId: ctx.artist.id, kind, value, source: "manual" } });
    assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: venue.recipient.id } })).status, "sent");
    await assertRefusedUnclaimed(ctx, approvalId, [venue], /a venue opted out/);
  }
});

test("an opt-out on the address the approval would use blocks it even if the contact changed", async () => {
  const ctx = await setup();
  const venue = await pitchedVenue(ctx, "Example Hall");
  const approvalId = await preparedAndApproved(ctx, venue);
  await client.contact.update({ where: { id: venue.contact.id }, data: { email: "new-booker@example.net" } });
  await client.bookingOptOut.create({ data: { artistId: ctx.artist.id, kind: "email", value: "example-hall@example.com", source: "manual" } });
  await assertRefusedUnclaimed(ctx, approvalId, [venue], /a venue opted out/);
});

test("a stage move after preparing blocks the send even though the venue is still marked sent", async () => {
  for (const stage of ["conversation", "offer", "hold", "confirmed", "closed"]) {
    const ctx = await setup();
    const venue = await pitchedVenue(ctx, "Example Hall");
    const approvalId = await preparedAndApproved(ctx, venue);
    await client.bookingOpportunity.update({ where: { id: venue.opportunity.id }, data: { stage } });
    assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: venue.recipient.id } })).status, "sent");
    await assertRefusedUnclaimed(ctx, approvalId, [venue], /the booking moved past outreach/);
  }
});

test("declined, booked and an earlier follow-up that came first also stop execution", async () => {
  for (const [status, pattern] of [["declined", /declined or was booked/], ["booked", /declined or was booked/]]) {
    const ctx = await setup();
    const venue = await pitchedVenue(ctx, "Example Hall");
    const approvalId = await preparedAndApproved(ctx, venue);
    await client.bookingCampaignRecipient.update({ where: { id: venue.recipient.id }, data: { status } });
    await assertRefusedUnclaimed(ctx, approvalId, [venue], pattern);
  }
  const ctx = await setup();
  const venue = await pitchedVenue(ctx, "Example Hall");
  const approvalId = await preparedAndApproved(ctx, venue);
  await client.bookingCampaignRecipient.update({ where: { id: venue.recipient.id }, data: { followUpCount: 1 } });
  await assert.rejects(
    () => afterReview(ctx.approvals).executeApproved(ctx.artist.id, approvalId, ctx.operator.email, { actorOperatorId: ctx.operator.id }),
    /another follow-up came first/
  );
  assert.equal(ctx.gmail.sent.length, 0);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).executionAttemptedAt, null);
});

test("one stopped venue holds back the whole batch, so nobody in it is contacted", async () => {
  const ctx = await setup();
  const first = await pitchedVenue(ctx, "Example Hall");
  const second = await pitchedVenue(ctx, "Example Room");
  const prepared = await ctx.followUps.prepare(ctx.artist.id, {}, ctx.operator.email, ctx.operator.id);
  assert.equal(prepared.approvals.length, 1);
  const approvalId = prepared.approvals[0].approval.id;
  await afterReview(ctx.approvals).approve(ctx.artist.id, approvalId, ctx.operator.email, ctx.operator.id);
  await client.bookingOpportunity.update({ where: { id: second.opportunity.id }, data: { stage: "offer" } });
  await assertRefusedUnclaimed(ctx, approvalId, [first, second], /the booking moved past outreach/);
});

test("an unknown provider result is not due again: it is held for a person and nothing is sent twice", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Example Hall");
  const approvalId = await preparedAndApproved(ctx, venue);
  ctx.gmail.failure.send = "Gmail did not answer";
  const result = await afterReview(ctx.approvals).executeApproved(artistId, approvalId, ctx.operator.email, { actorOperatorId: ctx.operator.id });
  assert.equal(result.status, "failed");
  const delivery = await client.bookingCampaignDelivery.findUniqueOrThrow({ where: { approvalId_recipientId: { approvalId, recipientId: venue.recipient.id } } });
  assert.equal(delivery.status, "unknown");
  let recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: venue.recipient.id } });
  assert.equal(recipient.followUpCount, 0, "an unconfirmed follow-up is not counted as sent");
  assert.equal(await client.task.count({ where: { artistId, title: "Check whether the follow-up to Example Hall went out" } }), 1, "a person is asked to check");

  ctx.gmail.failure.send = null;
  const later = new Date(Date.now() + 30 * DAY);
  for (const when of [undefined, later]) {
    const row = (await ctx.followUps.list(artistId, when)).find((entry) => entry.recipientId === venue.recipient.id);
    assert.deepEqual([row.due, row.reason], [false, "delivery_unconfirmed"]);
    assert.equal((await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id, when)).prepared, 0, "never prepared again");
  }
  await assert.rejects(
    () => ctx.followUps.prepare(artistId, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id, later),
    /follow-up is due/
  );
  assert.equal(await client.approvalRequest.count({ where: { artistId, status: { in: ["pending", "approved"] } } }), 0);
  assert.equal(ctx.gmail.sent.length, 0, "the unknown send is never repeated");
  recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: venue.recipient.id } });
  assert.equal(recipient.followUpCount, 0);
});

test("an interrupted send or an unfinished claimed approval also holds the follow-up", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const interrupted = await pitchedVenue(ctx, "Example Hall");
  const claimed = await pitchedVenue(ctx, "Example Room");
  const clean = await pitchedVenue(ctx, "Example Club");
  const firstId = await preparedAndApproved(ctx, interrupted);
  const secondId = await preparedAndApproved(ctx, claimed);
  // The process stopped mid-send: the delivery was marked sending and the approval was claimed.
  await client.bookingCampaignDelivery.update({ where: { approvalId_recipientId: { approvalId: firstId, recipientId: interrupted.recipient.id } }, data: { status: "sending", attemptedAt: new Date() } });
  await client.approvalRequest.update({ where: { id: firstId }, data: { status: "failed", executionAttemptedAt: new Date() } });
  // Claimed but never finalized, delivery still pending.
  await client.approvalRequest.update({ where: { id: secondId }, data: { status: "failed", executionAttemptedAt: new Date() } });
  const rows = new Map((await ctx.followUps.list(artistId)).map((row) => [row.recipientId, row]));
  assert.equal(rows.get(interrupted.recipient.id).reason, "delivery_unconfirmed");
  assert.equal(rows.get(claimed.recipient.id).reason, "delivery_unconfirmed");
  assert.equal(rows.get(clean.recipient.id).due, true, "other venues are unaffected");
  const prepared = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  assert.equal(prepared.prepared, 1);
});

test("a scheduled follow-up skips a booker whose email changed after the pitch", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Example Schedule Hall");
  const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { artistId, recipientId: venue.recipient.id } });
  await client.contact.update({ where: { id: venue.contact.id }, data: { email: "new-booker@example.test" } });
  const now = new Date(`${bandToday(new Date(), "America/Chicago")}T16:00:00.000Z`);
  const result = await ctx.followUps.prepareScheduled(artistId, [
    { deliveryId: delivery.id, subject: "Booking inquiry", inReplyTo: "<original@example.test>" }
  ], now);
  assert.equal(result.prepared, 0);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("replacing the contact blocks a previously reviewed scheduled draft before claiming execution", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Example Thread Hall");
  const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { artistId, recipientId: venue.recipient.id } });
  const now = new Date(`${bandToday(new Date(), "America/Chicago")}T16:00:00.000Z`);
  const { approvals } = await ctx.followUps.prepareScheduled(artistId, [
    { deliveryId: delivery.id, subject: "Booking inquiry", inReplyTo: "<original@example.test>" }
  ], now);
  assert.equal(approvals.length, 1);
  const { approval } = approvals[0];
  assert.equal(approval.payload.drafts[0].message.to, venue.contact.email);
  const actor = ctx.operator;
  await afterReview(ctx.approvals).approve(artistId, approval.id, actor.email, actor.id);
  const replacement = await client.contact.create({ data: { artistId, fullName: "Example Replacement Booker", email: "replacement@example.test" } });
  await client.bookingCampaignRecipient.update({ where: { id: venue.recipient.id }, data: { contactId: replacement.id } });

  await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, approval.id, actor.email, { actorOperatorId: actor.id }), /original pitch recipient/i);
  const row = await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
  assert.equal(row.status, "approved");
  assert.equal(row.executionAttemptedAt, null);
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("a personal-mailbox pitch is never checked in the band inbox or followed up", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Example Personal Room");
  const prepared = await ctx.followUps.prepare(artistId, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id);
  const approvalId = prepared.approvals[0].approval.id;
  await afterReview(ctx.approvals).approve(artistId, approvalId, ctx.operator.email, ctx.operator.id);
  const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { recipientId: venue.recipient.id, status: "sent" } });
  const pitch = await client.approvalRequest.findUniqueOrThrow({ where: { id: delivery.approvalId } });
  await client.approvalRequest.update({ where: { id: pitch.id }, data: {
    payload: { ...pitch.payload, executionResult: { gmailReplyTracking: { kind: "manual" } } }
  } });
  const row = (await ctx.followUps.list(artistId)).find((item) => item.recipientId === venue.recipient.id);
  assert.deepEqual([row.due, row.reason], [false, "reply_tracking_unavailable"]);
  await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, approvalId, ctx.operator.email, { actorOperatorId: ctx.operator.id }),
    /sender does not match.*Nothing was sent/);
  assert.equal(ctx.gmail.sent.length, 0);
  assert.equal(ctx.gmail.drafted.length, 0);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).executionAttemptedAt, null);
  await client.integrationConnection.create({ data: { artistId, provider: "google", status: "active",
    accountLabel: "band@example.test", scopes: ["https://www.googleapis.com/auth/gmail.readonly"] } });
  const gmail = { ...ctx.gmail.adapter, mode: "real", async getTrackedThread() { assert.fail("Personal thread must not be read in the band inbox"); } };
  const replies = new repliesMod.BookingRepliesService(prisma, { get: (key) => key === "GMAIL_REPLY_SYNC_ENABLED" },
    { resolveForArtist: async () => ({ gmail, gmailReplyTracking: { kind: "band", mailboxId: "v1" } }),
      artistHasGoogleConnection: async () => true }, audit, ctx.approvals);
  assert.deepEqual(await replies.sync(artistId), { checkedThreads: 0, created: 0, failed: 0 });
});

test("a follow-up stays put when the band has no Gmail connected", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const refused = error => error.getStatus?.() === 400 && /Gmail is not connected\. Nothing was drafted or sent/.test(error.message);
  for (const approvedFirst of [false, true]) {
    const simulated = ctx.registry.resolveForArtist;
    const venue = await pitchedVenue(ctx, "Example Unplugged Room " + approvedFirst);
    const prepared = await ctx.followUps.prepare(artistId, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id);
    const id = prepared.approvals[0].approval.id;
    if (approvedFirst) await afterReview(ctx.approvals).approve(artistId, id, ctx.operator.email, ctx.operator.id);
    ctx.registry.resolveForArtist = async () => ({ gmail: ctx.gmail.adapter });
    await assert.rejects(approvedFirst
      ? afterReview(ctx.approvals).executeApproved(artistId, id, ctx.operator.email, { actorOperatorId: ctx.operator.id })
      : afterReview(ctx.approvals).approve(artistId, id, ctx.operator.email, ctx.operator.id), refused);
    const row = await client.approvalRequest.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([row.status, row.executionState, row.executionAttemptedAt], [approvedFirst ? "approved" : "pending", "none", null]);
    ctx.registry.resolveForArtist = simulated;
  }
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("changing the band Google connection blocks a previously prepared follow-up", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Example Reconnected Room");
  const prepared = await ctx.followUps.prepare(artistId, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id);
  const approvalId = prepared.approvals[0].approval.id;
  await afterReview(ctx.approvals).approve(artistId, approvalId, ctx.operator.email, ctx.operator.id);
  const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { recipientId: venue.recipient.id, status: "sent" } });
  const pitch = await client.approvalRequest.findUniqueOrThrow({ where: { id: delivery.approvalId } });
  await client.approvalRequest.update({ where: { id: pitch.id }, data: {
    payload: { ...pitch.payload, executionResult: { gmailReplyTracking: { kind: "band", mailboxId: "old" } } }
  } });
  ctx.registry.resolveForArtist = async () => ({
    gmailSimulation: true, gmail: ctx.gmail.adapter, gmailReplyTracking: { kind: "band", mailboxId: "new" }
  });
  await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, approvalId, ctx.operator.email, { actorOperatorId: ctx.operator.id }),
    /sender does not match.*Nothing was sent/);
  assert.equal(ctx.gmail.sent.length, 0);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } })).executionAttemptedAt, null);
});

test("the selected personal sender is reflected in follow-up lists and preparation", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Example Sender Room");
  const bandEmail = "band@example.test";
  const { createHash } = await import("node:crypto");
  const mailboxId = createHash("sha256").update(bandEmail).digest("hex");
  await client.integrationConnection.create({ data: {
    artistId, provider: "google", status: "active", accountLabel: bandEmail, scopes: []
  } });
  const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { recipientId: venue.recipient.id, status: "sent" } });
  const pitch = await client.approvalRequest.findUniqueOrThrow({ where: { id: delivery.approvalId } });
  const messageId = randomUUID();
  await client.bookingCampaignDelivery.update({ where: { id: delivery.id }, data: { providerMessageId: messageId } });
  await client.approvalRequest.update({ where: { id: pitch.id }, data: {
    payload: { ...pitch.payload, executionResult: { gmailMode: "real", gmailReplyTracking: { kind: "band", mailboxId },
      sent: [{ recipientId: venue.recipient.id, status: "sent", messageId }] } }
  } });
  const find = async () => (await ctx.followUps.list(artistId, new Date(), ctx.operator.id)).find((row) => row.recipientId === venue.recipient.id);
  assert.equal((await find()).due, true);
  await client.personalGoogleConnection.create({ data: {
    artistId, operatorId: ctx.operator.id, status: "active", scopes: [], encryptedSecrets: {}, useForSending: true
  } });
  assert.deepEqual([(await find()).due, (await find()).reason], [false, "sender_mismatch"]);
  await assert.rejects(ctx.followUps.prepare(artistId, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id),
    /Choose recipients whose follow-up is due/);
});


test("member-reported sends require a manual mailbox check and never prepare follow-up approvals", async () => {
  const ctx = await setup("draft_only");
  const artistId = ctx.artist.id;
  const manual = await pitchedVenue(ctx, "Example Manual Room", { status: "drafted" });
  const clean = await pitchedVenue(ctx, "Example Tracked Room");
  await client.bookingCampaignDelivery.updateMany({
    where: { artistId, recipientId: manual.recipient.id },
    data: { status: "drafted", sentAt: null }
  });
  await client.bookingCampaignRecipient.update({
    where: { id: manual.recipient.id }, data: { manualSendReportedAt: new Date() }
  });
  const rows = new Map((await ctx.followUps.list(artistId)).map((row) => [row.recipientId, row]));
  assert.deepEqual([rows.get(manual.recipient.id).due, rows.get(manual.recipient.id).reason], [false, "manual_send_reported"]);
  assert.equal(rows.get(clean.recipient.id).due, true);
  await assert.rejects(ctx.followUps.prepare(artistId, { recipientIds: [manual.recipient.id] }, ctx.operator.email, ctx.operator.id),
    /Choose recipients whose follow-up is due/);
  const prepared = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  assert.equal(prepared.prepared, 1);
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
  await client.bookingCampaign.update({ where: { id: ctx.campaign.id }, data: { status: "closed" } });
  const closed = (await ctx.followUps.list(artistId)).find((row) => row.recipientId === manual.recipient.id);
  assert.deepEqual([closed.due, closed.reason], [false, "closed_out"]);
  assert.equal((await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id)).prepared, 0);
});


test("a reported send blocks an already prepared follow-up before execution", async () => {
  const ctx = await setup("draft_only");
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Example Pending Room");
  const prepared = await ctx.followUps.prepare(artistId, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id);
  const approvalId = prepared.approvals[0].approval.id;
  await afterReview(ctx.approvals).approve(artistId, approvalId, ctx.operator.email, ctx.operator.id);
  // Simulate an inconsistent historical row. The normal report endpoint
  // refuses pending deliveries, but execution must still recheck the report.
  await client.bookingCampaignRecipient.update({
    where: { id: venue.recipient.id }, data: { manualSendReportedAt: new Date() }
  });
  const row = (await ctx.followUps.list(artistId)).find((item) => item.recipientId === venue.recipient.id);
  assert.deepEqual([row.due, row.reason], [false, "manual_send_reported"]);
  await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, approvalId, ctx.operator.email, { actorOperatorId: ctx.operator.id }), /Nothing was sent/);
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("manual follow-ups refuse a changed contact before drafting or sending", async () => {
  for (const mode of ["draft_only", "send_on_execution"]) {
    const ctx = await setup(mode);
    const venue = await pitchedVenue(ctx, "Example Hall", { email: "first@example.test" });
    const id = await preparedAndApproved(ctx, venue);
    await client.contact.update({ where: { id: venue.contact.id }, data: { email: "second@example.test" } });
    await assertRefusedUnclaimed(ctx, id, [venue], /recipient has changed/);
  }
});

for (const mode of ["draft_only", "send_on_execution"]) {
  test(mode + " never moves an old pitch to a new booker during preparation", async () => {
    const ctx = await setup(mode);
    const artistId = ctx.artist.id;
    const changed = await pitchedVenue(ctx, "Changed Hall");
    const unchanged = await pitchedVenue(ctx, "Same Hall");
    const replacement = await client.contact.create({ data: {
      artistId, fullName: "New entry", email: unchanged.contact.email.toUpperCase()
    } });
    await client.bookingCampaignRecipient.update({ where: { id: unchanged.recipient.id }, data: { contactId: replacement.id } });
    await client.contact.update({ where: { id: changed.contact.id }, data: { email: "new@example.test" } });
    await client.bookingOptOut.create({ data: { artistId, kind: "email", value: changed.contact.email, source: "manual" } });
    for (const preview of [false, true]) {
      const rows = await ctx.followUps.list(artistId, new Date(), ctx.operator.id, preview);
      const row = rows.find(item => item.recipientId === changed.recipient.id);
      assert.deepEqual([row.due, row.reason, row.preview], [false, "reply_tracking_unavailable", undefined]);
      assert.equal(rows.find(item => item.recipientId === unchanged.recipient.id).due, true);
    }
    await assert.rejects(ctx.followUps.prepare(artistId, { recipientIds: [changed.recipient.id, unchanged.recipient.id] },
      ctx.operator.email, ctx.operator.id), /Choose recipients whose follow-up is due/);
    const result = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
    assert.equal(result.prepared, 1);
    assert.deepEqual(result.approvals[0].recipientIds, [unchanged.recipient.id]);
    assert.equal(result.approvals[0].approval.payload.drafts[0].message.threadId, "example-pitch-thread-" + unchanged.recipient.id);
    assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
  });

  for (const field of ["address", "thread"]) {
    test(mode + " rechecks the original pitch " + field + " before claiming a previously approved follow-up", async () => {
      const ctx = await setup(mode);
      const venue = await pitchedVenue(ctx, "Old review");
      const id = await preparedAndApproved(ctx, venue);
      // Reconstruct a historical review where the draft and the current contact agree
      // with each other, but not with the actual pitch. Keep the approved envelope intact.
      const pitch = await client.bookingCampaignDelivery.findFirstOrThrow({
        where: { recipientId: venue.recipient.id, status: "sent" }, include: { approval: true }
      });
      if (field === "address") {
        const payload = pitch.approval.payload;
        payload.drafts[0].message.to = "former@example.test";
        await client.approvalRequest.update({ where: { id: pitch.approvalId }, data: { payload } });
      } else {
        await client.bookingCampaignDelivery.update({ where: { id: pitch.id }, data: { providerThreadId: "different-thread" } });
      }
      await assertRefusedUnclaimed(ctx, id, [venue], /recipient has changed|original pitch/);
    });
  }
}

test("a tracked mailbox needs the actual recipient's send receipt before preparing another message", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const { googleMailboxId } = await load("integrations/google-mailbox-identity.js");
  const accountLabel = "bookings@example.test";
  const gmailReplyTracking = { kind: "band", mailboxId: googleMailboxId(accountLabel) };
  await client.integrationConnection.create({ data: { artistId, provider: "google", status: "active", accountLabel, scopes: [] } });
  const expected = [];
  for (const variant of ["ok", "partial", "wrong recipient", "test", "missing result", "duplicate", "missing thread"]) {
    const venue = await pitchedVenue(ctx, variant);
    const recipientId = venue.recipient.id;
    const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { recipientId }, include: { approval: true } });
    const payload = delivery.approval.payload;
    const messageId = randomUUID();
    payload.executionResult = {
      gmailReplyTracking, gmailMode: variant === "test" ? "mock" : "real",
      sent: variant === "missing result" ? [] : [{ recipientId: variant === "wrong recipient" ? randomUUID() : recipientId, messageId, status: "sent" }]
    };
    if (variant === "duplicate") {
      payload.campaign.recipients.push(payload.campaign.recipients[0]);
      payload.drafts.push(payload.drafts[0]);
    }
    if (variant === "partial") {
      // The first recipient failed. The second must keep its own address and receipt.
      const sibling = randomUUID();
      payload.campaign.recipients.unshift({ ...payload.campaign.recipients[0], recipientId: sibling });
      payload.drafts.unshift({ message: { to: "failed@example.test", subject: "Another room", body: "Hi" } });
      payload.executionResult.sent.unshift({ recipientId: sibling, status: "failed" });
    }
    await client.approvalRequest.update({ where: { id: delivery.approvalId }, data: {
      payload, status: variant === "partial" ? "failed" : "executed"
    } });
    await client.bookingCampaignDelivery.update({ where: { id: delivery.id }, data: {
      providerMessageId: messageId, providerThreadId: variant === "missing thread" ? null : delivery.providerThreadId
    } });
    if (variant === "ok" || variant === "partial") expected.push(recipientId);
  }
  const rows = await ctx.followUps.list(artistId, new Date(), ctx.operator.id, true);
  assert.deepEqual(rows.filter(row => row.due || row.preview).map(row => row.recipientId).sort(), [...expected].sort());
  assert.equal(rows.find(row => row.recipientId === expected[1]).preview.to, "partial@example.com");
  const result = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  assert.equal(result.prepared, 2);
  assert.deepEqual([...result.approvals[0].recipientIds].sort(), [...expected].sort());
  const slot = result.approvals[0].recipientIds.indexOf(expected[1]);
  assert.equal(result.approvals[0].approval.payload.drafts[slot].message.to, "partial@example.com");
});

test("today's quick review drops a stale thread and the next draft uses only the original thread", async () => {
  const ctx = await setup("draft_only");
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Old room");
  const recipientId = venue.recipient.id;
  const where = { recipientId };
  const original = await client.bookingCampaignDelivery.findFirstOrThrow({ where });
  const today = async () => (await ctx.followUps.list(artistId, new Date(), ctx.operator.id, true))[0].preview;
  const prepared = await ctx.followUps.prepare(artistId, { recipientIds: [recipientId] }, ctx.operator.email, ctx.operator.id);
  const id = prepared.approvals[0].approval.id;
  assert.equal((await today()).approvalId, id);
  await client.bookingCampaignDelivery.update({ where: { id: original.id }, data: { providerThreadId: "corrected" } });
  assert.equal(await today(), undefined);
  await client.bookingCampaignDelivery.update({ where: { id: original.id }, data: { providerThreadId: original.providerThreadId } });
  await approveAndExecute(ctx, id);
  await client.bookingCampaignDelivery.updateMany({ where: { ...where, approvalId: id }, data: { providerThreadId: "unrelated-draft" } });
  await client.bookingCampaignRecipient.update({ where: { id: recipientId }, data: { followUpDueAt: new Date(Date.now() - DAY) } });
  const second = await ctx.followUps.prepare(artistId, { recipientIds: [recipientId] }, ctx.operator.email, ctx.operator.id);
  assert.equal(second.approvals[0].approval.payload.drafts[0].message.threadId, original.providerThreadId);
});

test("a mock pitch cannot become a live follow-up even if the adapter changes before review", async () => {
  const ctx = await setup();
  const venue = await pitchedVenue(ctx, "Simulation");
  const prepared = await ctx.followUps.prepare(ctx.artist.id, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id);
  const id = prepared.approvals[0].approval.id;
  ctx.registry.resolveForArtist = async () => ({ gmail: { ...ctx.gmail.adapter, mode: "real" } });
  ctx.registry.artistHasGoogleConnection = async () => true;
  await afterReview(ctx.approvals).approve(ctx.artist.id, id, ctx.operator.email, ctx.operator.id);
  await assertRefusedUnclaimed(ctx, id, [venue], /recipient has changed|original pitch/);
});

test("missing original evidence stops a scheduled draft without claiming the booker changed", async () => {
  const ctx = await setup();
  const artistId = ctx.artist.id;
  const now = new Date(bandToday(new Date(), "America/Chicago") + "T16:00:00.000Z");
  const venue = await pitchedVenue(ctx, "Missing evidence", { daysAgo: 10 });
  const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { recipientId: venue.recipient.id } });
  const result = await ctx.followUps.prepareScheduled(artistId, [{
    deliveryId: delivery.id, subject: "Booking inquiry", inReplyTo: "<pitch@example.test>"
  }], now);
  const id = result.approvals[0].approval.id;
  await afterReview(ctx.approvals).approve(artistId, id, ctx.operator.email, ctx.operator.id);
  await client.approvalRequest.update({ where: { id: delivery.approvalId }, data: { payload: {} } });
  await assertRefusedUnclaimed(ctx, id, [venue], /original pitch could not be verified.*original mailbox/i);
});

test("a draft in a real mailbox or two originals require manual review", async () => {
  const ctx = await setup("draft_only");
  const artistId = ctx.artist.id;
  const drafted = await pitchedVenue(ctx, "Draft", { status: "drafted" });
  const ambiguous = await pitchedVenue(ctx, "Duplicate");
  for (const venue of [drafted, ambiguous]) {
    const recipientId = venue.recipient.id;
    const pitch = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { recipientId }, include: { approval: true } });
    const payload = pitch.approval.payload;
    if (venue === drafted) {
      payload.campaign.deliveryMode = "draft_only";
      payload.executionResult = { gmailMode: "real" };
      await client.approvalRequest.update({ where: { id: pitch.approvalId }, data: { payload, actionType: "outbound_email_batch" } });
      await client.bookingCampaignDelivery.update({ where: { id: pitch.id }, data: { status: "drafted", sentAt: null } });
    } else {
      const second = await client.approvalRequest.create({ data: {
        artistId, title: "Another pitch", actionType: "outbound_email_send_batch", status: "executed", payload
      } });
      await client.bookingCampaignDelivery.create({ data: {
        artistId, recipientId, approvalId: second.id, status: "sent", sentAt: pitch.sentAt, providerThreadId: "different-thread"
      } });
    }
  }
  const rows = await ctx.followUps.list(artistId, new Date(), ctx.operator.id, true);
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual([row.due, row.preview, row.reason], [false, undefined, "reply_tracking_unavailable"]);
  assert.equal((await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id)).prepared, 0);
});

for (const variant of ["verified", "missing at preparation", "missing at claim"]) {
  test("scheduled legacy pitch in the checked mailbox with receipt " + variant, async () => {
    const ctx = await setup();
    const artistId = ctx.artist.id;
    const venue = await pitchedVenue(ctx, "Legacy room", { daysAgo: 10 });
    const recipientId = venue.recipient.id;
    const original = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { recipientId }, include: { approval: true } });
    const mailboxId = randomUUID();
    // Synthetic stored outcome, no saved tracking on legacy approvals. Only the local recording adapter runs.
    ctx.registry.resolveForArtist = async () => ({ gmailSimulation: true, gmail: ctx.gmail.adapter, gmailReplyTracking: { kind: "band", mailboxId } });
    async function receipt(messageId) {
      const executionResult = { gmailMode: "real", sent: [{ recipientId, messageId, status: "sent" }] };
      await client.approvalRequest.update({ where: { id: original.approvalId }, data: {
        payload: { ...original.approval.payload, executionResult }
      } });
      await client.bookingCampaignDelivery.update({ where: { id: original.id }, data: { providerMessageId: messageId } });
    }
    await receipt(variant === "missing at preparation" ? "unknown" : randomUUID());
    const now = new Date(bandToday(new Date(), "America/Chicago") + "T16:00:00.000Z");
    const result = await ctx.followUps.prepareScheduled(artistId, [{
      deliveryId: original.id, subject: "Booking inquiry", inReplyTo: "<pitch@example.test>", mailboxId
    }], now);
    if (variant === "missing at preparation") {
      assert.equal(result.prepared, 0);
      assert.equal((await ctx.followUps.list(artistId, now, ctx.operator.id, true))[0].preview, undefined);
      return;
    }
    assert.equal(result.prepared, 1);
    const id = result.approvals[0].approval.id;
    if (variant === "missing at claim") {
      await afterReview(ctx.approvals).approve(artistId, id, ctx.operator.email, ctx.operator.id);
      await receipt("unknown");
      await assertRefusedUnclaimed(ctx, id, [venue], /original pitch could not be verified/i);
    } else {
      assert.equal((await approveAndExecute(ctx, id)).status, "executed");
      assert.equal(ctx.gmail.sent.length, 0);
      assert.equal(ctx.gmail.drafted.length, 1);
      assert.equal(ctx.gmail.drafted[0].threadId, original.providerThreadId);
    }
  });
}

async function reminderWindow(t, deliveryMode = "send_on_execution") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-11T18:00:00Z") });
  const ctx = await setup(deliveryMode);
  const artistId = ctx.artist.id;
  await client.managerSettings.create({ data: { artistId, timezone: "America/Chicago" } });
  await client.artistBookingProfile.create({ data: { artistId, preferredShowDays: [5, 6] } });
  await client.bookingCampaign.update({ where: { id: ctx.campaign.id }, data: {
    dateWindowStart: new Date("2027-03-01"), dateWindowEnd: new Date("2027-03-31")
  } });
  await client.bandEvent.create({ data: { artistId, title: "Late show", type: "gig", status: "confirmed",
    startsAt: new Date("2027-03-06T01:00:00Z"), timezone: "America/Chicago" } });
  await client.bookingOpportunity.create({ data: { artistId, title: "First Saturday", stage: "hold", targetDate: new Date("2027-03-06") } });
  return ctx;
}

test("reminder dates follow each campaign in a shared list, preview and approval", async (t) => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  const may = await client.bookingCampaign.create({ data: {
    artistId, name: "May", subjectTemplate: "Booking", bodyTemplate: "Hello", deliveryMode: "draft_only",
    dateWindowStart: new Date("2027-05-01"), dateWindowEnd: new Date("2027-05-01")
  } });
  const spring = await pitchedVenue(ctx, "Spring Hall");
  const later = await pitchedVenue({ ...ctx, campaign: may }, "May Hall");
  const previews = await ctx.followUps.list(artistId, new Date(), ctx.operator.id, true);
  const prepared = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  assert.equal(prepared.prepared, 2);
  for (const [venue, expected] of [
    [spring, ["Mar 12", "Mar 13", "Mar 19", "Mar 20", "Mar 26", "Mar 27"]],
    [later, ["May 1"]]
  ]) {
    const { id } = venue.recipient;
    const preview = previews.find(row => row.recipientId === id).preview;
    const { approval } = prepared.approvals.find(entry => entry.recipientIds.includes(id));
    assert.equal(approval.payload.drafts[0].message.body, preview.body);
    assert.deepEqual(preview.body.match(/\b[A-Z][a-z]{2} \d{1,2}\b/g), expected);
    assert.doesNotMatch(preview.body, /dates we can offer/i);
  }
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("reminder dates do not fall back to the profile when blocked or expired", async (t) => {
  const ctx = await reminderWindow(t, "draft_only");
  const artistId = ctx.artist.id;
  await pitchedVenue(ctx, "Narrow Hall");
  for (const [start, end] of [["2027-03-05", "2027-03-06"], ["2027-01-08", "2027-01-09"]]) {
    await client.bookingCampaign.update({ where: { id: ctx.campaign.id }, data: {
      dateWindowStart: new Date(start), dateWindowEnd: new Date(end)
    } });
    for (const previews of [true, false]) {
      const [row] = await ctx.followUps.list(artistId, new Date(), ctx.operator.id, previews);
      assert.equal(row.due, false);
      assert.ok(row.reason);
      assert.equal(row.preview, undefined);
    }
    assert.equal((await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id)).prepared, 0);
  }
  assert.equal(await client.approvalRequest.count({ where: { artistId, status: "pending" } }), 0);
});

test("reminder dates are rechecked before a delivery claim if a new hold covers a suggested night", async (t) => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  await client.bookingCampaign.update({ where: { id: ctx.campaign.id }, data: {
    dateWindowStart: new Date("2027-01-15"), dateWindowEnd: new Date("2027-01-31")
  } });
  const venue = await pitchedVenue(ctx, "New Hold Hall");
  const approvalId = await preparedAndApproved(ctx, venue);
  const approved = await client.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
  assert.match(approved.payload.drafts[0].message.body, /Jan 15/);
  await client.bookingOpportunity.create({ data: { artistId, title: "Later hold", stage: "hold", targetDate: new Date("2027-01-15") } });
  await assertRefusedUnclaimed(ctx, approvalId, [venue], /date|calendar|window/i);
});

test("reminder dates changed after preparation are hidden from quick review and cannot be approved", async (t) => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  await pitchedVenue(ctx, "Pending Hall");
  const { approvals: [{ approval }] } = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  await client.bookingCampaign.update({ where: { id: ctx.campaign.id }, data: { dateWindowEnd: new Date("2027-03-20") } });
  const [row] = await ctx.followUps.list(artistId, new Date(), ctx.operator.id, true);
  assert.equal(row.reason, "check_dates");
  assert.equal(row.preview, undefined);
  assert.equal(row.dateCheck.approvalId, approval.id);
  const review = afterReview(ctx.approvals);
  await assert.rejects(review.approve(artistId, approval.id, ctx.operator.email, ctx.operator.id), /dates/i);
  await review.reject(artistId, approval.id, ctx.operator.email, "Change of plans", ctx.operator.id);
  const next = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  assert.equal(next.prepared, 1);
  assert.notEqual(next.approvals[0].approval.id, approval.id);
  assert.doesNotMatch(next.approvals[0].approval.payload.drafts[0].message.body, /Mar 26/);
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("reminder dates in an edited generated list cannot silently use the earlier evidence", async (t) => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  await pitchedVenue(ctx, "Edit Hall");
  const { approvals: [{ approval }] } = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  const body = approval.payload.drafts[0].message.body;
  const edit = (expectedRevision, text) => ctx.approvals.decisions.edit(artistId, approval.id, ctx.operator,
    { expectedRevision, body: text, idempotencyKey: randomUUID() });
  const wrong = body.replace("Mar 12", "Jan 15");
  assert.notEqual(wrong, body);
  const changed = await edit(approval.revision, wrong);
  assert.equal(changed.outcome, "applied");
  const approve = () => afterReview(ctx.approvals).approve(artistId, approval.id, ctx.operator.email, ctx.operator.id);
  await assert.rejects(approve(), /dates/i);
  const restored = await edit(changed.approval.revision, "A personal note.\n" + body);
  assert.equal(restored.outcome, "applied");
  assert.equal((await approve()).status, "approved");
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("reminder dates use the show’s own night and release expired holds", async (t) => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  await pitchedVenue(ctx, "West Coast Hall");
  // Friday 11 pm in Los Angeles is Saturday 1 am in Chicago.
  await client.bandEvent.create({ data: { artistId, title: "Late local show", type: "gig", status: "confirmed",
    startsAt: new Date("2027-03-13T07:00:00Z"), timezone: "America/Los_Angeles" } });
  await client.bookingOpportunity.create({ data: { artistId, title: "Expired", stage: "hold", targetDate: new Date("2027-03-19"),
    holdExpiresOn: new Date("2027-01-10") } });
  const [row] = await ctx.followUps.list(artistId, new Date(), ctx.operator.id, true);
  assert.deepEqual(row.preview.body.match(/Mar \d+/g), ["Mar 13", "Mar 19", "Mar 20", "Mar 26", "Mar 27"]);
});

test("reminder dates protect both scheduled drafts and their later approval", async (t) => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Scheduled Hall");
  const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { artistId, recipientId: venue.recipient.id } });
  const schedule = () => ctx.followUps.prepareScheduled(artistId, [
    { deliveryId: delivery.id, subject: "Booking inquiry", inReplyTo: "<pitch@example.test>" }
  ], new Date());
  const setWindow = (start, end) => client.bookingCampaign.update({ where: { id: ctx.campaign.id }, data: {
    dateWindowStart: new Date(start), dateWindowEnd: new Date(end)
  } });
  await setWindow("2027-01-08", "2027-01-09");
  assert.equal((await schedule()).prepared, 0);
  await setWindow("2027-03-05", "2027-03-06");
  assert.equal((await schedule()).prepared, 0);
  await setWindow("2027-03-01", "2027-03-31");
  const { approvals: [{ approval }] } = await schedule();
  assert.equal(approval.actionType, "outbound_email_batch");
  assert.equal(approval.payload.followUp.calendar.end, "2027-03-31");
  // The generic scheduled note names no nights. Remaining March dates still suffice.
  await client.bookingOpportunity.create({ data: { artistId, title: "New hold", stage: "hold", targetDate: new Date("2027-03-12") } });
  assert.equal((await schedule()).prepared, 0);
  await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.operator.email, ctx.operator.id);
  await setWindow("2027-05-01", "2027-05-31");
  await assertRefusedUnclaimed(ctx, approval.id, [venue], /dates/i);
});

test("reminder dates require fresh review for pre-upgrade claims and leave undated legacy work alone", async (t) => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  await client.bookingCampaign.update({ where: { id: ctx.campaign.id }, data: { dateWindowStart: null, dateWindowEnd: null } });
  for (const claim of [true, false]) {
    const venue = await pitchedVenue(ctx, claim ? "Legacy Dates" : "Legacy Note");
    const { approvals: [{ approval }] } = await ctx.followUps.prepare(artistId, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id);
    const payload = structuredClone(approval.payload);
    delete payload.followUp.calendar;
    payload.drafts[0].message.body = claim ? "Open dates we can offer: Fri, Jan 15." : "Any news on our booking inquiry?";
    await client.approvalRequest.update({ where: { id: approval.id }, data: { payload, contentHash: null } });
    const approve = () => afterReview(ctx.approvals).approve(artistId, approval.id, ctx.operator.email, ctx.operator.id);
    if (claim) await assert.rejects(approve(), /dates/i);
    else assert.equal((await approve()).status, "approved");
  }
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("an approved reminder can be returned for review after a date changes without claiming delivery", async t => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Rescheduled Hall");
  const approvalId = await preparedAndApproved(ctx, venue);
  const before = await ctx.approvals.get(artistId, approvalId);
  await client.bookingOpportunity.create({ data: { artistId, title: "Later hold", stage: "hold", targetDate: new Date("2027-03-12") } });
  const key = { expectedRevision: before.revision, contentHash: before.contentHash, idempotencyKey: randomUUID() };
  const undo = () => ctx.approvals.decisions.returnToReview(artistId, approvalId, ctx.operator, key);
  const result = await undo();
  assert.equal(result.outcome, "applied");
  assert.equal(result.approval.status, "pending");
  assert.equal(result.approval.executionAttemptedAt, null);
  assert.deepEqual(result.approval.payload.drafts, before.payload.drafts);
  assert.equal((await undo()).outcome, "duplicate");
  await afterReview(ctx.approvals).reject(artistId, approvalId, ctx.operator.email, "Wrong night", ctx.operator.id);
  const next = await ctx.followUps.prepare(artistId, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id);
  assert.equal(next.prepared, 1);
  assert.doesNotMatch(next.approvals[0].approval.payload.drafts[0].message.body, /Mar 12/);
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("after a rejection and a released hold a member can request a fresh review of identical nights once", async t => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Returning Hall");
  const prepare = () => ctx.followUps.prepare(artistId, { recipientIds: [venue.recipient.id] }, ctx.operator.email, ctx.operator.id);
  const { approvals: [{ approval }] } = await prepare();
  const hold = await client.bookingOpportunity.create({ data: { artistId, title: "Tentative hold", stage: "hold", targetDate: new Date("2027-03-12") } });
  await afterReview(ctx.approvals).reject(artistId, approval.id, ctx.operator.email, "Hold added", ctx.operator.id);
  await client.bookingOpportunity.delete({ where: { id: hold.id } });
  const { approvals: [{ approval: fresh }] } = await prepare();
  assert.notEqual(fresh.id, approval.id);
  assert.deepEqual(fresh.payload, approval.payload);
  assert.equal(fresh.status, "pending");
  assert.equal((await ctx.approvals.get(artistId, approval.id)).status, "rejected");
  await assert.rejects(prepare(), /follow-up is due/);
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("reminder dates keep the reviewed sixth night after a hold frees an earlier seventh option", async t => {
  const ctx = await reminderWindow(t, "draft_only");
  const artistId = ctx.artist.id;
  await pitchedVenue(ctx, "Sixth Night Hall");
  const prepare = () => ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  const { approvals: [{ approval }] } = await prepare();
  const { nights } = approval.payload.followUp.calendar;
  assert.equal(nights.length, 6);
  assert.equal(nights.at(-1), "2027-03-27");
  await client.bookingOpportunity.deleteMany({ where: { artistId, title: "First Saturday" } });
  const [pending] = await ctx.followUps.list(artistId, new Date(), ctx.operator.id, true);
  assert.equal(pending.dateCheck, undefined);
  assert.equal((await approveAndExecute(ctx, approval.id)).status, "executed");
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 1]);
  assert.match(ctx.gmail.drafted[0].body, /Mar 27/);
  assert.doesNotMatch(ctx.gmail.drafted[0].body, /Mar 6,/);
  await pitchedVenue(ctx, "New Night Hall");
  const next = (await prepare()).approvals[0].approval.payload;
  assert.equal(next.followUp.calendar.nights.length, 6);
  assert.equal(next.followUp.calendar.nights[0], "2027-03-06");
  assert.doesNotMatch(next.drafts[0].message.body, /Mar 27/);
});

test("reminder dates omit an empty heading before the sign-off in a custom undated note", async t => {
  const ctx = await reminderWindow(t, "draft_only");
  const artistId = ctx.artist.id;
  await client.artistBookingProfile.update({ where: { artistId }, data: { preferredShowDays: [] } });
  await client.bookingCampaign.update({ where: { id: ctx.campaign.id }, data: { dateWindowStart: null, dateWindowEnd: null } });
  const bodyTemplate = "Checking in on our inquiry.\nDates to discuss:\n\n{{openDates}}\nOpen dates we can offer in {{market}}:\n{{openDates}}\nThanks!";
  await client.documentTemplate.create({ data: { artistId, kind: "pitch_followup", name: "Checking in", bodyTemplate } });
  await pitchedVenue(ctx, "Undated Hall");
  const { approvals: [{ approval }] } = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  const body = approval.payload.drafts[0].message.body;
  assert.doesNotMatch(body, /Dates to discuss|Open dates we can offer/);
  assert.match(body, /Checking in on our inquiry\.\s+Thanks!/);
  assert.equal((await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.operator.email, ctx.operator.id)).status, "approved");
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("reminder dates accept a template heading naming the market above the reviewed list", async t => {
  const ctx = await reminderWindow(t, "draft_only");
  const artistId = ctx.artist.id;
  const bodyTemplate = "Checking in.\nOpen dates we can offer in {{market}}:\n{{openDates}}\nThanks!";
  await client.documentTemplate.create({ data: { artistId, kind: "pitch_followup", name: "Market", bodyTemplate } });
  await pitchedVenue(ctx, "Market Hall");
  const { approvals: [{ approval }] } = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  assert.match(approval.payload.drafts[0].message.body, /Open dates we can offer in Example City:/);
  assert.equal((await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.operator.email, ctx.operator.id)).status, "approved");
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("reminder dates stop an execution preview when the calendar has changed", async t => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Preview Hall");
  const id = await preparedAndApproved(ctx, venue);
  await client.bookingOpportunity.create({ data: { artistId, title: "Later hold", stage: "hold", targetDate: new Date("2027-03-12") } });
  await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, id, ctx.operator.email,
    { actorOperatorId: ctx.operator.id, dryRun: true }), /fresh review/);
  const after = await ctx.approvals.get(artistId, id);
  assert.equal(after.executionAttemptedAt, null);
  assert.equal(after.payload.dryRunPreview, undefined);
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

test("reminder dates preserve both recipients when returning an unclaimed send batch to review", async t => {
  const ctx = await reminderWindow(t);
  const artistId = ctx.artist.id;
  const first = await pitchedVenue(ctx, "Club 101");
  const second = await pitchedVenue(ctx, "Room 7");
  await client.documentTemplate.create({ data: {
    artistId, kind: "pitch_followup", name: "Venue intro",
    bodyTemplate: "Open dates we can offer at {{prospectName}}:\n{{openDates}}\nThanks!"
  } });
  const { approvals } = await ctx.followUps.prepare(artistId, {}, ctx.operator.email, ctx.operator.id);
  assert.equal(approvals.length, 1);
  const { approval } = approvals[0];
  assert.equal(approval.actionType, "outbound_email_send_batch");
  assert.equal(approval.payload.drafts.length, 2);
  assert.deepEqual(approval.payload.followUp.recipients.map(({ recipientId }) => recipientId).sort(),
    [first.recipient.id, second.recipient.id].sort());
  const decisions = ctx.approvals.decisions;
  const review = afterReview(ctx.approvals);
  await review.approve(artistId, approval.id, ctx.operator.email, ctx.operator.id);
  const before = await ctx.approvals.get(artistId, approval.id);
  await client.bookingOpportunity.create({ data: { artistId, title: "New hold", stage: "hold", targetDate: new Date("2027-03-12") } });
  const key = { expectedRevision: before.revision, contentHash: before.contentHash, idempotencyKey: randomUUID() };
  const undo = () => decisions.returnToReview(artistId, approval.id, ctx.operator, key);
  const result = await undo();
  assert.equal(result.outcome, "applied");
  assert.equal(result.approval.status, "pending");
  assert.equal(result.approval.executionAttemptedAt, null);
  assert.equal(result.approval.approvedSnapshot, null);
  assert.deepEqual(result.approval.payload.drafts, before.payload.drafts);
  assert.deepEqual(result.approval.payload.followUp, before.payload.followUp);
  assert.equal((await undo()).outcome, "duplicate");
  await assert.rejects(review.approve(artistId, approval.id, ctx.operator.email, ctx.operator.id), /fresh review/);
  assert.deepEqual([ctx.gmail.sent.length, ctx.gmail.drafted.length], [0, 0]);
});

async function scheduledPitch(t, mode = "scheduled") {
  const now = new Date("2027-02-08T16:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const ctx = await setup(mode === "manual" ? "draft_only" : "send_on_execution");
  const artistId = ctx.artist.id;
  const venue = await pitchedVenue(ctx, "Riverside Hall", { daysAgo: 7, status: mode === "manual" ? "drafted" : "sent" });
  const recipientId = venue.recipient.id;
  const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { artistId, recipientId } });
  const checked = [{ deliveryId: delivery.id, subject: "Booking inquiry", inReplyTo: "<pitch@example.test>" }];
  const run = (at = now, pitches = checked) => ctx.followUps.prepareScheduled(artistId, pitches, at);
  const patch = input => ctx.campaigns.patchRecipient(artistId, ctx.campaign.id, recipientId, input, ctx.operator.email, ctx.operator.id);
  return { ...ctx, artistId, venue, recipientId, now, run, patch };
}

test("scheduled pitch retries after an interrupted write and a lost job result leave exactly one draft", async t => {
  const ctx = await scheduledPitch(t);
  const { artistId, now, run } = ctx;
  assert.equal((await run(new Date(now.getTime() - 1))).prepared, 0);
  const create = ctx.approvals.createMany.bind(ctx.approvals);
  ctx.approvals.createMany = async (...args) => {
    await create(...args);
    throw new Error("interrupted before delivery");
  };
  await assert.rejects(run(), /interrupted before delivery/);
  ctx.approvals.createMany = create;
  assert.equal((await run()).prepared, 1);
  assert.equal((await run()).prepared, 0);
  const rows = await client.approvalRequest.findMany({
    where: { artistId, sourceKey: { startsWith: "campaign_follow_up_schedule:" } },
    include: { campaignDeliveries: true }
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].campaignDeliveries.length, 1);
  assert.equal(rows[0].status, "pending");
  assert.equal(rows[0].actionType, "outbound_email_batch");
  assert.equal(rows[0].payload.followUp.deliveryMode, "draft_only");
  assert.deepEqual([ctx.gmail.sent, ctx.gmail.drafted], [[], []]);
});

for (const stop of ["reply", "declined", "opt-out", "hold", "venue do-not-contact"]) {
  test(`scheduled pitch cancels the waiting draft after a recorded ${stop}, even with no checked threads`, async t => {
    const ctx = await scheduledPitch(t);
    const { artistId, venue, recipientId, now, run } = ctx;
    const { approvals: [{ approval }] } = await run();
    if (stop === "reply") {
      await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.operator.email, ctx.operator.id);
      await client.bookingReply.create({ data: { artistId, recipientId, fromEmail: venue.contact.email,
        providerMessageId: "reply", providerThreadId: "thread", receivedAt: now } });
    } else if (stop === "declined") {
      await ctx.patch({ status: "declined" });
    } else if (stop === "hold") {
      await client.bookingOpportunity.update({ where: { id: venue.opportunity.id }, data: { stage: "hold" } });
    } else if (stop === "venue do-not-contact") {
      const blocked = await client.venue.create({ data: { artistId, name: "Riverside Hall", city: "Chicago", doNotContact: true } });
      await client.bookingProspect.update({ where: { id: venue.prospect.id }, data: { venueId: blocked.id } });
    } else {
      await client.bookingOptOut.create({ data: { artistId, kind: "domain", value: "example.com", source: "manual" } });
    }
    assert.equal((await run(new Date("2027-02-09T04:00:00Z"), [])).prepared, 0);
    const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    assert.equal(saved.status, "expired");
    assert.equal(saved.executionAttemptedAt, null);
    assert.equal((await run(new Date(now.getTime() + 14 * DAY))).prepared, 0);
    assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: recipientId,
      action: "booking_campaign.follow_up_cancelled" } }), 1);
    assert.equal((await client.task.findUniqueOrThrow({ where: { id: venue.task.id } })).status, "done");
    assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: recipientId } })).followUpDueAt, null);
    assert.deepEqual([ctx.gmail.sent, ctx.gmail.drafted], [[], []]);
  });
}

for (const outcome of ["replied", "booked", "said yes", "opt-out"]) {
  test(`recording ${outcome} immediately cancels the scheduled pitch draft under the manager's name`, async t => {
    const ctx = await scheduledPitch(t);
    const { artistId, operator, recipientId, venue } = ctx;
    const { approvals: [{ approval }] } = await ctx.run();
    if (outcome === "said yes") {
      const { BookingOpportunitiesService } = await load("booking/booking-opportunities.service.js");
      await new BookingOpportunitiesService(prisma, audit, ctx.approvals).confirmPitch(
        artistId, ctx.campaign.id, recipientId, { date: "2027-06-16T02:00:00Z", timezone: "America/Chicago" },
        { actorLabel: operator.email, actorOperatorId: operator.id });
    } else if (outcome === "opt-out") {
      const { BookingAgentService } = await load("booking-agent/booking-agent.service.js");
      await new BookingAgentService(prisma, audit).addOptOut(artistId, operator, { kind: "email", value: venue.contact.email });
    } else {
      await ctx.patch({ status: outcome });
    }
    const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    assert.equal(saved.status, "expired");
    assert.equal(saved.executionAttemptedAt, null);
    const recipient = await client.bookingCampaignRecipient.findUniqueOrThrow({
      where: { id: recipientId }, include: { followUpTask: true }
    });
    assert.equal(recipient.followUpDueAt, null);
    assert.equal(recipient.followUpTask.status, "done");
    const cancellation = await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: recipientId,
      action: "booking_campaign.follow_up_cancelled" } });
    assert.deepEqual([cancellation.actorLabel, cancellation.actorOperatorId], [operator.email, operator.id]);
    assert.deepEqual([ctx.gmail.sent, ctx.gmail.drafted], [[], []]);
  });
}

test("scheduled pitch pause holds the linked reminder and resume keeps one draft in campaign history", async t => {
  const ctx = await scheduledPitch(t);
  const { artistId, now, run, patch, venue } = ctx;
  const task = () => client.task.findUniqueOrThrow({ where: { id: venue.task.id } });
  await patch({ followUpDueAt: null });
  assert.equal((await run()).prepared, 0);
  assert.equal((await task()).dueAt, null);
  await patch({ followUpDueAt: now.toISOString() });
  assert.deepEqual((await task()).dueAt, now);
  assert.equal((await run()).prepared, 1);
  await patch({ followUpDueAt: null });
  assert.equal((await run()).prepared, 0);
  await patch({ followUpDueAt: now.toISOString() });
  assert.equal((await run()).prepared, 0);
  const history = async () => (await ctx.campaigns.get(artistId, ctx.campaign.id)).recipients[0].followUpHistory;
  const [entry] = await history();
  assert.deepEqual(entry, { step: 1, status: "pending", preparedAt: entry.preparedAt });
  assert.ok(entry.preparedAt instanceof Date);
  await patch({ status: "replied" });
  assert.deepEqual(await history(), [{ ...entry, status: "expired" }]);
  assert.deepEqual([ctx.gmail.sent, ctx.gmail.drafted], [[], []]);
});

test("scheduled pitch stops before the first draft also retire the linked reminder", async t => {
  const ctx = await scheduledPitch(t);
  const { artistId, venue, patch, run } = ctx;
  const other = await pitchedVenue(ctx, "Stone Room", { email: "buyer@stone.example" });
  const declined = await patch({ status: "declined" });
  assert.equal(declined.followUpDueAt, null);
  assert.equal(declined.followUpTask.status, "done");
  const { BookingAgentService } = await load("booking-agent/booking-agent.service.js");
  await new BookingAgentService(prisma, audit).addOptOut(artistId, ctx.operator, { kind: "email", value: other.contact.email });
  for (const item of [venue, other]) {
    const saved = await client.bookingCampaignRecipient.findUniqueOrThrow({
      where: { id: item.recipient.id }, include: { followUpTask: true }
    });
    assert.equal(saved.followUpDueAt, null);
    assert.equal(saved.followUpTask.status, "done");
  }
  assert.equal((await run()).prepared, 0);
  assert.deepEqual([ctx.gmail.sent, ctx.gmail.drafted], [[], []]);
});

test("scheduled pitch day 7 and day 14 each produce one draft, with no third step or send", async t => {
  const ctx = await scheduledPitch(t);
  const { artistId, now, run } = ctx;
  for (const step of [1, 2]) {
    const due = new Date(now.getTime() + (step - 1) * 7 * DAY);
    t.mock.timers.setTime(due.getTime());
    assert.equal((await run(new Date(due.getTime() - 1))).prepared, 0);
    const result = await run(due);
    assert.equal(result.prepared, 1);
    assert.equal((await run(due)).prepared, 0);
    const { approval } = result.approvals[0];
    assert.equal(approval.payload.followUp.step, step);
    assert.equal(approval.payload.followUp.deliveryMode, "draft_only");
    assert.equal(ctx.gmail.drafted.length, step - 1);
    await approveAndExecute(ctx, approval.id);
    assert.equal(ctx.gmail.drafted.length, step);
    assert.equal(ctx.gmail.sent.length, 0);
  }
  assert.equal((await run(new Date(now.getTime() + 90 * DAY))).prepared, 0);
  const [campaign] = await ctx.campaigns.list(artistId);
  assert.deepEqual(campaign.recipients[0].followUpHistory.map(item => [item.step, item.status]), [[1, "executed"], [2, "executed"]]);
});

test("an opt-out overlaps finalization and closes the replacement reminder", async t => {
  const ctx = await scheduledPitch(t);
  const { artistId, operator, venue, recipientId } = ctx;
  const { approvals: [{ approval }] } = await ctx.run();
  const { BookingAgentService } = await load("booking-agent/booking-agent.service.js");
  const scanned = Promise.withResolvers();
  const optingOut = client.$extends({ query: { bookingCampaignRecipient: {
    async findMany({ args, query }) {
      const rows = await query(args);
      scanned.resolve(rows.map(row => row.id));
      return rows;
    }
  } } });
  const agent = new BookingAgentService({ client: optingOut }, audit);
  let optOut;
  let replacementId;
  const finalizing = client.$extends({ query: { bookingCampaignRecipient: {
    async updateMany({ args, query }) {
      const result = await query(args);
      if (args.data.followUpCount === 1) {
        replacementId = args.data.followUpTaskId;
        // Hold the replacement uncommitted until cancellation has seen the old reminder.
        optOut = agent.addOptOut(artistId, operator, { kind: "email", value: venue.contact.email });
        assert.deepEqual(await Promise.race([scanned.promise, optOut]), [recipientId]);
      }
      return result;
    }
  } } });
  ctx.approvals = new approvalsMod.ApprovalsService({ client: finalizing }, audit, ctx.registry, { enqueueApprovalNotify: async () => undefined });
  await approveAndExecute(ctx, approval.id);
  await optOut;

  assert.ok(replacementId);
  assert.notEqual(replacementId, venue.task.id);
  const replacement = await client.task.findUniqueOrThrow({ where: { artistId, id: replacementId } });
  assert.equal(replacement.status, "done");
  const saved = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: recipientId } });
  assert.equal(saved.followUpCount, 1);
  assert.equal(saved.followUpDueAt, null);
  assert.equal(await client.task.count({ where: { artistId, status: { not: "done" }, dueAt: { not: null } } }), 0);
  assert.ok(replacement.dueAt);
  t.mock.timers.setTime(replacement.dueAt.getTime());
  assert.equal((await ctx.run(replacement.dueAt)).prepared, 0);
  assert.deepEqual([ctx.gmail.drafted.length, ctx.gmail.sent.length], [1, 0]);
});

for (const mode of ["scheduled", "manual"]) {
  for (const stop of ["replied", "declined", "opt-out", "pause"]) {
    test(`${mode} pitch preserves the ${stop} decision recorded while Gmail saves the first draft`, async t => {
      const ctx = await scheduledPitch(t, mode);
      const { artistId, recipientId, operator, venue, gmail } = ctx;
      const run = mode === "manual" ? () => ctx.followUps.prepare(artistId, {}, operator.email, operator.id) : ctx.run;
      const { approvals: [{ approval }] } = await run();
      const save = gmail.adapter.draftMessage;
      gmail.adapter.draftMessage = async input => {
        const receipt = await save(input);
        if (stop === "opt-out") {
          const { BookingAgentService } = await load("booking-agent/booking-agent.service.js");
          await new BookingAgentService(prisma, audit).addOptOut(artistId, operator, { kind: "email", value: venue.contact.email });
        } else {
          await ctx.patch(stop === "pause" ? { followUpDueAt: null } : { status: stop });
        }
        return receipt;
      };
      await approveAndExecute(ctx, approval.id);
      const saved = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: recipientId } });
      assert.equal(saved.followUpCount, 1);
      assert.equal(saved.followUpDueAt, null);
      assert.equal(await client.task.count({ where: { artistId, status: { not: "done" }, dueAt: { not: null } } }), 0);
      const later = new Date(ctx.now.getTime() + (mode === "manual" ? 14 : 7) * DAY);
      t.mock.timers.setTime(later.getTime());
      assert.equal((await run(later)).prepared, 0);
      assert.deepEqual([gmail.drafted.length, gmail.sent.length], [1, 0]);
      const [row] = (await ctx.campaigns.get(artistId, ctx.campaign.id)).recipients;
      assert.deepEqual(row.followUpHistory.map(item => [item.step, item.status]), [[1, "executed"]]);
    });
  }
}

test("manual follow-up drafts appear in history and stop independently for each venue", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-08T16:00:00Z") });
  const ctx = await setup("draft_only");
  const { artist: { id: artistId }, campaign, operator, campaigns, followUps, gmail } = ctx;
  const venues = [];
  for (const name of ["Hall", "Room", "Club", "Theater", "Cafe"]) {
    venues.push(await pitchedVenue(ctx, name, { status: "drafted" }));
  }
  const prepare = () => followUps.prepare(artistId, {}, operator.email, operator.id);
  const prepared = await prepare();
  assert.equal(prepared.prepared, 5);
  assert.equal((await prepare()).prepared, 0);
  const history = async () => {
    const { recipients } = await campaigns.get(artistId, campaign.id);
    return venues.map(({ recipient }) => recipients.find(row => row.id === recipient.id).followUpHistory?.map(item => item.status));
  };
  assert.deepEqual(await history(), venues.map(() => ["pending"]));
  for (const [index, status] of ["replied", "declined", "booked"].entries()) {
    await campaigns.patchRecipient(artistId, campaign.id, venues[index].recipient.id, { status }, operator.email, operator.id);
  }
  const { BookingAgentService } = await load("booking-agent/booking-agent.service.js");
  await new BookingAgentService(prisma, audit).addOptOut(artistId, operator, { kind: "email", value: venues[3].contact.email });
  assert.deepEqual(await history(), [["expired"], ["expired"], ["expired"], ["expired"], ["pending"]]);
  const remaining = prepared.approvals.find(entry => entry.recipientIds.includes(venues[4].recipient.id));
  await approveAndExecute(ctx, remaining.approval.id);
  assert.deepEqual(gmail.drafted.map(message => message.to), [venues[4].contact.email]);
  assert.deepEqual(gmail.sent, []);
  assert.equal((await prepare()).prepared, 0);
});

test("campaign history keeps step 1 and the latest step 2 after a rejected draft is prepared again", async t => {
  const ctx = await scheduledPitch(t, "manual");
  const { artistId, campaigns, campaign, followUps, operator, now } = ctx;
  const prepare = async () => {
    const result = await followUps.prepare(artistId, {}, operator.email, operator.id);
    assert.equal(result.prepared, 1);
    return result.approvals[0].approval;
  };
  const first = await prepare();
  await approveAndExecute(ctx, first.id);
  t.mock.timers.setTime(now.getTime() + 14 * DAY);
  const second = await prepare();
  await afterReview(ctx.approvals).reject(artistId, second.id, operator.email, "Revise the note", operator.id);
  const retry = await prepare();
  assert.notEqual(retry.id, second.id);
  for (const view of [await campaigns.get(artistId, campaign.id), ...await campaigns.list(artistId)]) {
    assert.deepEqual(view.recipients[0].followUpHistory.map(item => [item.step, item.status]), [
      [1, "executed"], [2, "pending"]
    ]);
  }
  assert.deepEqual(ctx.gmail.sent, []);
});

test("a legacy multi-venue draft expires as a batch but only the declining venue stops", async t => {
  const ctx = await scheduledPitch(t, "manual");
  const { artistId, campaign, operator, campaigns, followUps, gmail, venue, patch, now } = ctx;
  const other = await pitchedVenue(ctx, "Copper Room", { status: "drafted" });
  const venues = [venue, other];
  const batch = await client.approvalRequest.create({ data: {
    artistId, title: "Draft follow-up 1 to 2 venues", actionType: "outbound_email_batch", status: "pending",
    sourceKey: `booking_follow_up_v1:${campaign.id}:1:legacy`,
    payload: {
      drafts: venues.map(({ contact }) => ({ message: { to: contact.email, subject: "Booking", body: "Checking in." } })),
      followUp: { campaignId: campaign.id, step: 1, deliveryMode: "draft_only",
        recipients: venues.map(({ recipient }) => ({ recipientId: recipient.id })) }
    },
    campaignDeliveries: { create: venues.map(({ recipient }) => ({ artistId, recipientId: recipient.id })) }
  } });
  const prepare = () => followUps.prepare(artistId, {}, operator.email, operator.id);
  const schedule = () => followUps.list(artistId, now, operator.id);
  assert.equal((await prepare()).prepared, 0);
  await patch({ status: "declined" });
  const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id: batch.id } });
  assert.equal(saved.status, "expired");
  assert.deepEqual(saved.payload, batch.payload);
  assert.deepEqual((await schedule()).map(row => [row.recipientId, row.due]), [[other.recipient.id, true]]);
  for (const view of [await campaigns.get(artistId, campaign.id), ...await campaigns.list(artistId)]) {
    for (const row of view.recipients) {
      assert.equal(row.followUpHistory[0].status, "expired");
      assert.deepEqual(row.followUpDueAt, row.id === other.recipient.id ? other.recipient.followUpDueAt : null);
    }
  }
  const setDate = followUpDueAt => campaigns.patchRecipient(artistId, campaign.id, other.recipient.id,
    { followUpDueAt }, operator.email, operator.id);
  await setDate(null);
  assert.equal((await schedule())[0].reason, "not_due");
  assert.equal((await prepare()).prepared, 0);
  await setDate(now.toISOString());
  const replacement = await prepare();
  assert.deepEqual(replacement.approvals.map(item => item.recipientIds), [[other.recipient.id]]);
  assert.equal(replacement.approvals[0].approval.status, "pending");
  assert.equal((await prepare()).prepared, 0);
  assert.deepEqual([gmail.sent, gmail.drafted], [[], []]);
});

test("undoing an opt-out allows a fresh review of the same manual draft on the same day", async t => {
  const ctx = await scheduledPitch(t, "manual");
  const { artistId, operator, venue, followUps, gmail, patch, now } = ctx;
  const prepare = () => followUps.prepare(artistId, {}, operator.email, operator.id);
  const { approvals: [{ approval: original }] } = await prepare();
  const { BookingAgentService } = await load("booking-agent/booking-agent.service.js");
  const agent = new BookingAgentService(prisma, audit);
  const optOut = await agent.addOptOut(artistId, operator, { kind: "email", value: venue.contact.email });
  const expired = await client.approvalRequest.findUniqueOrThrow({ where: { artistId, id: original.id } });
  assert.equal(expired.status, "expired");

  await agent.removeOptOut(artistId, operator, optOut.id);
  assert.equal((await prepare()).prepared, 0);
  await patch({ followUpDueAt: now.toISOString() });
  const { approvals: [{ approval: replacement }] } = await prepare();
  assert.deepEqual(replacement.payload, original.payload);
  assert.notEqual(replacement.id, original.id);
  assert.equal(replacement.status, "pending");
  assert.equal((await prepare()).prepared, 0);
  await approveAndExecute(ctx, replacement.id);
  assert.deepEqual(gmail.drafted.map(message => message.to), [venue.contact.email]);
  assert.deepEqual(gmail.sent, []);
});

for (const stop of ["declined", "pause"]) {
  test(`send-mode follow-up preserves a ${stop} decision made during delivery`, async t => {
    const ctx = await scheduledPitch(t);
    const { artistId, recipientId, operator, gmail, followUps, patch } = ctx;
    const prepare = () => followUps.prepare(artistId, { recipientIds: [recipientId] }, operator.email, operator.id);
    const { approvals: [{ approval }] } = await prepare();
    const send = gmail.adapter.sendMessage;
    gmail.adapter.sendMessage = async input => {
      const receipt = await send(input);
      await patch(stop === "pause" ? { followUpDueAt: null } : { status: stop });
      return receipt;
    };
    await approveAndExecute(ctx, approval.id);
    assert.equal(gmail.sent.length, 1);
    const saved = await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: recipientId } });
    assert.equal(saved.followUpCount, 1);
    assert.equal(saved.followUpDueAt, null);
    assert.equal(saved.followUpTaskId, null);
    assert.equal(await client.task.count({ where: { artistId, status: { not: "done" }, dueAt: { not: null } } }), 0);
    t.mock.timers.setTime(ctx.now.getTime() + 14 * DAY);
    assert.equal((await followUps.prepare(artistId, {}, operator.email, operator.id)).prepared, 0);
  });
}

test("25 independent manual drafts give one in-app notice per approval and one owner email draft per burst", async () => {
  const jobs = [];
  const ctx = await setup("draft_only", { enqueueApprovalNotify: async data => jobs.push(data) });
  const { artist: { id: artistId }, operator, followUps, registry, gmail } = ctx;
  await client.operator.update({ where: { id: operator.id }, data: { workflowEmailEnabled: true } });
  for (let i = 0; i < 25; i++) await pitchedVenue(ctx, `Example Hall ${i}`, { status: "drafted" });
  const prepare = () => followUps.prepare(artistId, {}, operator.email, operator.id);
  const { approvals } = await prepare();
  assert.equal(approvals.length, 25);
  assert.equal((await prepare()).prepared, 0);
  assert.equal(jobs.length, 25);
  const { WorkflowJobProcessorService } = await load("workflow-automation/workflow-job-processor.service.js");
  const { WorkflowEmailService } = await load("workflow-automation/workflow-email.service.js");
  const notices = [];
  const processor = new WorkflowJobProcessorService(
    prisma, audit, {}, registry, {},
    { listOwnerAndMembers: async () => [{ operatorId: operator.id, email: operator.email }] },
    { createForRecipients: async notice => notices.push(notice.metadata.approvalId) },
    new WorkflowEmailService(prisma, registry, audit),
    { prefsForOperators: async () => new Map(), channelAllows: () => true }
  );
  for (const data of jobs) await processor.process({ name: "approval.notify", data });
  assert.deepEqual(notices.sort(), approvals.map(entry => entry.approval.id).sort());
  assert.deepEqual(gmail.drafted.map(message => message.to), [operator.email]);
  assert.match(gmail.drafted[0].subject, /25 approvals/);
  assert.deepEqual(gmail.sent, []);
});
