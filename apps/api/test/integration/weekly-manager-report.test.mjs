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
const { OfferCoachService } = await load("booking/offer-coach.service.js");
const [prismaMod, auditMod, approvalsMod, campaignsMod, profilesMod, followUpsMod, intelligenceMod, nextActionsMod, todayMod, feedbackMod, digestMod, controllerMod, membershipMod, rolesMod, mockMod, triageMod, operationsMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/booking-campaigns.service.js"),
  load("booking/booking-profiles.service.js"),
  load("booking/booking-follow-ups.service.js"),
  load("operational-intelligence/operational-intelligence.service.js"),
  load("booking/booking-next-actions.service.js"),
  load("manager-today/manager-today.service.js"),
  load("manager-today/manager-today-feedback.service.js"),
  load("manager-today/manager-digest.service.js"),
  load("manager-today/manager-today.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js"),
  load("integrations/adapters/mock/mock-adapters.js"),
  load("booking/reply-triage.service.js"),
  load("operations/operations.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const gmailCalls = [];
const registry = {
  resolveForArtist: async () => ({
    ...mockMod.mockAdapters,
    gmail: {
      id: "gmail",
      mode: "mock",
      async draftMessage(input) { gmailCalls.push(["draft", input]); return { draftId: "example-draft", threadId: "example-thread", preview: input.subject }; },
      async sendMessage(input) { gmailCalls.push(["send", input]); return { messageId: "example-message", threadId: "example-thread", preview: input.subject }; },
      async getTrackedThread() { return []; }
    }
  }),
  artistHasGoogleConnection: async () => false
};
const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
const profiles = new profilesMod.BookingProfilesService(prisma, audit);
const today = new todayMod.ManagerTodayService(
  prisma,
  new intelligenceMod.OperationalIntelligenceService(prisma, {}, { get: () => undefined }),
  new followUpsMod.BookingFollowUpsService(prisma, approvals),
  new campaignsMod.BookingCampaignsService(prisma, audit, profiles, approvals),
  new nextActionsMod.BookingNextActionsService(prisma, new OfferCoachService(prisma, {})),
  new triageMod.ReplyTriageService(prisma, approvals, registry),
  new operationsMod.OperationsService(prisma, audit, approvals)
);
const feedback = new feedbackMod.ManagerTodayFeedbackService(prisma, audit, today);
const digests = new digestMod.ManagerDigestService(prisma, today, approvals);
const controller = new controllerMod.ManagerTodayController(
  today,
  new membershipMod.MembershipService(prisma),
  new rolesMod.RolePolicyService(prisma),
  feedback,
  digests
);
const created = { artists: [], operators: [] };
after(async () => {
  await client.settlement.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const DAY = 86_400_000;
const ZONE = "America/Chicago";
const NOW = new Date();
const bandDay = bandToday(NOW, ZONE);
const utcDay = (offset) => {
  const [year, month, day] = bandDay.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + offset));
};
const status = (error) => error?.getStatus?.();
const req = {};

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

async function band(label, { owner } = {}) {
  const artist = await client.artist.create({ data: { name: `Example ${label}`, slug: `example-weekly-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: ZONE } });
  const bandOwner = owner ?? await operator(artist.id, "owner");
  if (owner) await client.artistMembership.create({ data: { artistId: artist.id, operatorId: owner.id, role: "owner" } });
  return { artistId: artist.id, name: artist.name, owner: bandOwner };
}

async function pitched(artistId, name, { followUpCount = 0, status: recipientStatus = "sent", stage = "outreach", sentAt = new Date(NOW.getTime() - 2 * DAY) } = {}) {
  const contact = await client.contact.create({ data: { artistId, fullName: `${name} Booker`, email: `${name.toLowerCase().replace(/\W+/g, "-")}@example.com` } });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, title: `${name} pitch`, stage } });
  const prospect = await client.bookingProspect.create({
    data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id, opportunityId: opportunity.id }
  });
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: `${name} campaign`, subjectTemplate: "Hi", bodyTemplate: "Hello" }
  });
  const recipient = await client.bookingCampaignRecipient.create({
    data: {
      campaignId: campaign.id, prospectId: prospect.id, contactId: contact.id, opportunityId: opportunity.id,
      status: recipientStatus, followUpCount
    }
  });
  const pitch = await client.approvalRequest.create({
    data: { artistId, title: `Pitch ${name}`, status: "executed", actionType: "outbound_email_batch", payload: {} }
  });
  await client.bookingCampaignDelivery.create({
    data: { artistId, approvalId: pitch.id, recipientId: recipient.id, status: "sent", sentAt, providerThreadId: `example-thread-${recipient.id}` }
  });
  return { recipient, opportunity, campaign };
}

test("the weekly report is band-scoped, combined for a two-band owner, and never sends", async () => {
  const a = await band("Alpha");
  const b = await band("BravoSecret", { owner: a.owner });
  const viewer = await operator(a.artistId, "viewer");
  const member = await operator(a.artistId, "member");
  const coOwner = await operator(a.artistId, "owner");
  const { recipient } = await pitched(a.artistId, "Example Hall", { followUpCount: 2 });
  await pitched(a.artistId, "Example Silent Room", { followUpCount: 2, sentAt: new Date(NOW.getTime() - 9 * DAY) });
  await pitched(b.artistId, "BravoSecret Hall", { followUpCount: 2 });
  await client.bookingReply.create({
    data: {
      artistId: a.artistId, recipientId: recipient.id, providerMessageId: `msg-${recipient.id}`,
      providerThreadId: `th-${recipient.id}`, fromEmail: "booker@example.com", subject: "Re: dates",
      receivedAt: new Date(NOW.getTime() - DAY), intent: "offer"
    }
  });
  const held = await client.bookingOpportunity.create({
    data: { artistId: a.artistId, title: "Example Room hold", stage: "hold", holdExpiresOn: utcDay(1) }
  });
  await client.auditEvent.create({
    data: {
      artistId: a.artistId, aggregateType: "BookingOpportunity", aggregateId: held.id, action: "booking.hold_placed",
      actorLabel: a.owner.email, metadata: {}, createdAt: new Date(NOW.getTime() - DAY)
    }
  });
  await client.bookingOpportunity.create({
    data: { artistId: a.artistId, title: "Example lapsed hold", stage: "hold", holdExpiresOn: utcDay(-14) }
  });
  await client.bookingOpportunity.create({ data: { artistId: a.artistId, title: "Example open offer", stage: "offer" } });
  const show = await client.bandEvent.create({
    data: {
      artistId: a.artistId, title: "Example Soon Show", type: "gig", status: "confirmed", address: "1 Example St",
      startsAt: new Date(NOW.getTime() + 10 * DAY), timezone: ZONE
    }
  });
  const party = await client.bandEvent.create({
    data: {
      artistId: a.artistId, title: "Example Barn Party", type: "gig", status: "confirmed", locationName: "Example Barn",
      startsAt: new Date(NOW.getTime() + 11 * DAY), soundcheckAt: new Date(NOW.getTime() + 11 * DAY - 7_200_000), timezone: ZONE
    }
  });
  await client.approvalRequest.create({
    data: {
      artistId: a.artistId, title: "Follow-up Example Hall", status: "pending", actionType: "outbound_email_batch",
      payload: { followUp: { campaignId: "c1", step: 1, deliveryMode: "draft_only", recipients: [{ recipientId: recipient.id }] }, drafts: [{ message: { to: "booker@example.com", subject: "Checking in", body: "Any news?" } }] }
    }
  });
  const memberRow = await client.bandMember.create({ data: { artistId: a.artistId, name: "Example Player" } });
  const pastShow = await client.bandEvent.create({
    data: { artistId: a.artistId, title: "Example Settled Show", type: "gig", status: "completed", startsAt: new Date(NOW.getTime() - 20 * DAY) }
  });
  await client.settlement.create({
    data: {
      artistId: a.artistId, eventId: pastShow.id, status: "finalized", finalizedAt: new Date(NOW.getTime() - 2 * DAY),
      netMinor: 20000, currency: "USD",
      splits: { create: [{ bandMemberId: memberRow.id, basisPoints: 10000, amountMinor: 20000 }] }
    }
  });
  await client.dealOffer.create({
    data: { artistId: a.artistId, title: "Example accepted deal", status: "accepted", acceptedAt: new Date(NOW.getTime() - DAY), offerAmountMinor: 50000, currency: "USD" }
  });

  const digest = await controller.digest(viewer, req, a.artistId);
  assert.equal(digest.delivery, "in_app_only");
  assert.equal(digest.weekly.artistId, a.artistId);
  assert.equal(digest.weekly.canEmailDraft, false, "viewers cannot email the report");
  assert.equal(digest.combined, null, "viewers do not see the other band");
  assert.equal(digest.weekly.counts.pitchesSent, 1);
  assert.equal(digest.weekly.counts.replies.offer, 1);
  assert.equal(digest.weekly.counts.holdsPlaced, 1);
  assert.ok(digest.weekly.counts.holdsExpiring >= 1);
  assert.ok(digest.weekly.counts.holdsLapsed >= 1);
  assert.ok(digest.weekly.counts.offers >= 1);
  assert.equal(digest.weekly.counts.followUpsPrepared, 1);
  assert.ok(digest.weekly.counts.approvalsWaiting >= 1);
  assert.equal(digest.weekly.counts.dealsAccepted, 1);
  assert.equal(digest.weekly.counts.settlementsFinalized, 1);
  assert.equal(digest.weekly.counts.unpaidMemberShares, 1);
  const gapsOf = (id) => digest.weekly.lists.upcomingAdvance.find((row) => row.id === id)?.detail;
  assert.equal(gapsOf(show.id), "No advance checklist yet; No venue yet; No set time yet; 2 more", "an address alone does not name the venue");
  assert.equal(gapsOf(party.id), "No advance checklist yet; No set time yet; No show-day contact yet", "a named place and a soundcheck time count");
  assert.deepEqual(digest.weekly.stopDoing.map((row) => row.venueName), ["Example Silent Room"]);
  assert.match(digest.weekly.stopDoing[0].detail, /re-pitch on/);
  assert.equal(JSON.stringify(digest).includes("BravoSecret"), false, "band A never sees band B");

  const ownerDigest = await controller.digest(a.owner, req, a.artistId);
  assert.equal(ownerDigest.weekly.canEmailDraft, true);
  assert.ok(ownerDigest.combined, "an owner of both bands gets a combined report");
  assert.deepEqual(ownerDigest.combined.bandNames.slice().sort(), ["Example Alpha", "Example BravoSecret"].sort());
  assert.equal(ownerDigest.combined.counts.pitchesSent, 2);
  assert.ok(ownerDigest.combined.counts.replies.offer >= 1);

  await assert.rejects(controller.emailDraft({}, viewer, req, a.artistId), (error) => status(error) === 403);
  await assert.rejects(controller.emailDraft({}, member, req, a.artistId), (error) => status(error) === 403);
  await assert.rejects(controller.emailDraft({ scope: "combined" }, a.owner, req, a.artistId), (error) => status(error) === 400);
  gmailCalls.length = 0;
  const drafted = await controller.emailDraft({ scope: "band" }, a.owner, req, a.artistId);
  assert.equal(drafted.actionType, "outbound_email_batch");
  assert.equal(drafted.created, true);
  assert.equal(drafted.href, "/approvals");
  assert.match(drafted.message, /nothing was sent/i);
  assert.deepEqual(gmailCalls, [], "creating the approval never drafts or sends mail");
  const row = await client.approvalRequest.findUniqueOrThrow({ where: { id: drafted.approvalId } });
  assert.equal(row.actionType, "outbound_email_batch");
  assert.equal(row.status, "pending");
  const payload = row.payload;
  assert.equal(payload.drafts[0].message.to, a.owner.email);
  assert.match(payload.drafts[0].message.subject, /Weekly manager report/);
  assert.match(payload.drafts[0].message.body, /Nothing was sent/);
  assert.equal(payload.campaign, undefined);
  const again = await controller.emailDraft({ scope: "band" }, a.owner, req, a.artistId);
  assert.equal(again.approvalId, drafted.approvalId);
  assert.equal(again.created, false);
  assert.deepEqual(gmailCalls, [], "a second click still does not send");
  const coOwnerDraft = await controller.emailDraft({ scope: "band" }, coOwner, req, a.artistId);
  assert.notEqual(coOwnerDraft.approvalId, drafted.approvalId);
  const coOwnerRow = await client.approvalRequest.findUniqueOrThrow({ where: { id: coOwnerDraft.approvalId } });
  assert.equal(coOwnerRow.payload.drafts[0].message.to, coOwner.email);
  assert.doesNotMatch(JSON.stringify(coOwnerRow.payload), /BravoSecret/);
  const bDigest = await controller.digest(a.owner, req, b.artistId);
  assert.equal(JSON.stringify(bDigest.weekly).includes("Example Hall"), false, "band B never sees band A's venue");
  assert.equal(bDigest.weekly.counts.pitchesSent, 1);
});

test("weekly pitch counts and links use the displayed local date bounds", async () => {
  const { artistId } = await band("DateWindow");
  await pitched(artistId, "Example Prior Room", { sentAt: new Date("2030-03-10T05:59:59.999Z") });
  await pitched(artistId, "Example First Room", { sentAt: new Date("2030-03-10T06:00:00.000Z") });
  await pitched(artistId, "Example Next Room", { sentAt: new Date("2030-03-17T05:00:00.000Z") });

  const report = await digests.weekly(artistId, new Date("2030-03-16T05:15:00.000Z"));
  assert.equal(report.weekStart, "2030-03-10");
  assert.equal(report.weekEnd, "2030-03-16");
  assert.equal(report.counts.pitchesSent, 1);
  assert.deepEqual(report.lists.pitchesSent.map(({ title, detail }) => [title, detail]), [["Example First Room", "2030-03-10"]]);
});

test("a weekly email draft uses saved counts and Today items without calling the summarizer", async () => {
  const { artistId, owner } = await band("DraftSummary");
  await client.managerSettings.update({ where: { artistId }, data: { aiEnabled: true } });
  await pitched(artistId, "Example Pitched Room");
  const configReads = [];
  const service = new digestMod.ManagerDigestService(prisma, {
    today: async () => ({
      items: [{
        key: "overdue_tasks", kind: "overdue_tasks", title: "Review the sample task",
        detail: "Open Tasks.", href: "/tasks"
      }]
    })
  }, approvals, { get(key) { configReads.push(key); } });
  const draft = await service.prepareEmailDraft(artistId, { operatorId: owner.id, email: owner.email }, "band", NOW);
  const { payload } = await client.approvalRequest.findUniqueOrThrow({ where: { id: draft.approvalId } });
  assert.match(payload.drafts[0].message.body, /sent 1 pitch/);
  assert.match(payload.drafts[0].message.body, /Review the sample task/);
  assert.deepEqual(configReads, []);
});

test("weekly report ignores inconsistent foreign venue, prospect, event, and member links", async () => {
  const { artistId } = await band("Legacy");
  const foreign = await band("Separate Private");
  const { recipient } = await pitched(foreign.artistId, "Private Prospect");
  const venue = await client.venue.create({ data: { artistId: foreign.artistId, name: "Private Venue", city: "Example City" } });
  await client.bookingOpportunity.create({
    data: { artistId, venueId: venue.id, title: "Legacy local booking", stage: "hold", holdExpiresOn: utcDay(1) }
  });
  await client.bookingReply.create({
    data: { artistId, recipientId: recipient.id, fromEmail: "booker@example.test", providerMessageId: "example-legacy-message",
      providerThreadId: "example-legacy-thread", receivedAt: NOW, intent: "offer" }
  });

  const foreignEvent = await client.bandEvent.create({
    data: { artistId: foreign.artistId, title: "Private Show", type: "gig", status: "completed" }
  });
  await client.settlement.create({ data: { artistId, eventId: foreignEvent.id, status: "finalized", finalizedAt: NOW } });
  const localEvent = await client.bandEvent.create({
    data: { artistId, title: "Legacy local show", type: "gig", status: "completed" }
  });
  const foreignMember = await client.bandMember.create({ data: { artistId: foreign.artistId, name: "Private Player" } });
  await client.settlement.create({
    data: { artistId, eventId: localEvent.id, status: "finalized", finalizedAt: NOW,
      splits: { create: [{ bandMemberId: foreignMember.id, basisPoints: 10000, amountMinor: 20000 }] } }
  });

  const digest = await digests.digest(artistId, NOW);
  assert.doesNotMatch(JSON.stringify(digest), /Private (?:Venue|Prospect|Show|Player)/);
  const report = digest.weekly;
  assert.equal(report.counts.replies.offer, 0);
  assert.equal(report.counts.settlementsFinalized, 1);
  assert.equal(report.counts.unpaidMemberShares, 0);
  assert.equal(report.lists.holdsExpiring[0].title, "Legacy local booking");
});
