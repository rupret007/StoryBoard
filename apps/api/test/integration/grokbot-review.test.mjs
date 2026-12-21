import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaModule from "../../dist/lib/prisma.js";
import auditModule from "../../dist/audit/audit.service.js";
import approvalsModule from "../../dist/approvals/approvals.service.js";
import lifecycleModule from "../../dist/approvals/approval-lifecycle.js";
import membershipModule from "../../dist/auth/membership.service.js";
import rolesModule from "../../dist/auth/role-policy.service.js";
import rulesModule from "../../dist/booking/band-rules.service.js";
import bookingsModule from "../../dist/booking/booking-opportunities.service.js";
import serviceModule from "../../dist/grokbot/grokbot-escalations.service.js";
import controllerModule from "../../dist/grokbot/grokbot-escalations.controller.js";
import callbackModule from "../../dist/grokbot/grokbot-callback.controller.js";
import signatureModule from "../../dist/grokbot/grokbot-signature.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const client = prismaModule.createPrismaClient();
const prisma = { client };
const audit = new auditModule.AuditService(prisma);
const approvals = new approvalsModule.ApprovalsService(prisma, audit, null, { enqueueApprovalNotify: async () => {} });
const config = { get: (key) => ({ WEB_URL: "https://app.example.test", API_URL: "https://api.example.test" })[key] };
const service = new serviceModule.GrokBotEscalationsService(prisma, config, audit, null, new rulesModule.BandRulesService(prisma), approvals);
const controller = new controllerModule.GrokBotEscalationsController(service, new membershipModule.MembershipService(prisma), new rolesModule.RolePolicyService(prisma));
const artists = [];
const operators = [];
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: artists } } });
  await client.artist.deleteMany({ where: { id: { in: artists } } });
  await client.operator.deleteMany({ where: { id: { in: operators } } });
  await client.$disconnect();
});

async function band(label) {
  const artist = await client.artist.create({ data: { name: `Example ${label}`, slug: `example-grok-${randomUUID()}` } });
  artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const persons = await Promise.all(["owner", "member"].map(async (role) => {
    const person = await client.operator.create({ data: { email: `${role}-${randomUUID()}@example.test` } });
    operators.push(person.id);
    await client.artistMembership.create({ data: { artistId: artist.id, operatorId: person.id, role } });
    return person;
  }));
  return { artistId: artist.id, owner: persons[0], member: persons[1] };
}
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const at = (value) => new Date(`${value}T20:00:00Z`);

test("approved handoff carries checked band facts and replays a single pending opportunity review", async () => {
  const { artistId, owner, member } = await band("Packet");
  const other = await band("Unrelated");
  const venue = await client.venue.create({ data: { artistId, name: "Example Listening Room", city: "Example City", capacity: 200 } });
  await client.contact.create({ data: { artistId, venueId: venue.id, role: "Talent buyer", fullName: "Example Contact", email: "booking@example.test" } });
  const foreign = await client.contact.create({ data: { artistId: other.artistId, venueId: venue.id, role: "Private Role", fullName: "Private Contact", email: "private@example.test" } });
  await client.venue.update({ where: { id: venue.id }, data: { primaryContactId: foreign.id } });
  await client.artistBookingProfile.create({ data: { artistId, bookingPitch: "A live set for community events.", homeCity: "Example City", genres: ["Pop"], pressKitUrl: "https://band.example.test/press" } });
  await client.bandBookingRules.create({ data: { artistId, approvedAt: new Date(), feeFloorMinor: 30000, playbook: [{ topic: "Set length", answer: "We play a 75-minute set." }] } });
  const [busy, open] = [day(20), day(21)];
  await client.bandEvent.create({ data: { artistId, title: "Example confirmed show", type: "gig", status: "confirmed", startsAt: at(busy), timezone: "America/Chicago" } });
  const booking = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: "Example Hall show", stage: "outreach" } });

  const ask = await controller.create({ kind: "negotiate", summary: "Prepare dates to discuss", opportunityId: booking.id, targetDates: [busy, open] }, member, {}, artistId);
  const packet = ask.briefing.packet;
  assert.deepEqual(packet.availableDates, [open]);
  assert.deepEqual(packet.contact, { name: "Example Contact", role: "Talent buyer", hasEmail: true, hasPhone: false });
  assert.equal(packet.epk.pressKitUrl, "https://band.example.test/press");
  assert.deepEqual(packet.feeFloor, { amountMinor: 30000, currency: "USD" });
  assert.deepEqual(packet.talkingPoints, [{ topic: "Set length", answer: "We play a 75-minute set." }]);
  assert.doesNotMatch(JSON.stringify(packet), /Private Contact|Private Role|private@example\.test|booking@example\.test/i);
  assert.deepEqual((await client.grokBotEscalation.findUniqueOrThrow({ where: { id: ask.id } })).payload, {});
  const result = {
    version: 2, outcome: "info_found", offeredDates: [open], fee: { amountMinor: 40000, currency: "USD" },
    terms: "Sound included", nextStep: "Review the fee and date", notes: "The venue has an opening.",
    draftReply: { subject: "Show availability", body: "Thanks for the details. We will check the date." }
  };
  await assert.rejects(controller.result(ask.id, result, member, {}, artistId), (error) => error.status === 409);
  await assert.rejects(controller.result(ask.id, result, other.owner, {}, other.artistId), (error) => error.status === 404);
  await assert.rejects(controller.approve(ask.id, member, {}, artistId), (error) => error.status === 403);
  const lateConflict = await client.bandEvent.create({
    data: { artistId, title: "Another example show", type: "gig", status: "confirmed", startsAt: at(open), timezone: "America/Chicago" }
  });
  await assert.rejects(controller.approve(ask.id, owner, {}, artistId), (error) => error.status === 409 && /Availability changed/.test(error.message));
  assert.equal((await client.grokBotEscalation.findUniqueOrThrow({ where: { id: ask.id } })).approvedAt, null);
  await client.bandEvent.delete({ where: { id: lateConflict.id } });
  await controller.approve(ask.id, owner, {}, artistId);
  const payload = (await client.grokBotEscalation.findUniqueOrThrow({ where: { id: ask.id } })).payload;
  assert.equal(payload.brief.packet.mode, "review_only");
  assert.equal(payload.brief.plan.dates.length, 1);
  await assert.rejects(controller.result(ask.id, {
    outcome: "reached", summary: "The venue has an opening.", nextSteps: ["Review the date"], followUpTask: true,
    booking: { reached: true, interest: "yes", datesOffered: [open] }
  }, member, {}, artistId), (error) => error.status === 400 && /version 2 result/i.test(error.message));
  assert.equal((await service.receiveAnswer({ escalationId: ask.id, status: "in_progress" })).status, "in_progress");
  const secret = "fixture-only".repeat(4);
  const callback = new callbackModule.GrokBotCallbackController({ get: () => secret }, service);
  const rawBody = JSON.stringify({ escalationId: ask.id, status: "answered", result });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signatureModule.signGrokBotBody(secret, timestamp, rawBody);
  const answers = await Promise.all(Array.from({ length: 2 }, () => callback.callback({ rawBody }, signature, String(timestamp))));
  assert.deepEqual(answers.map((answer) => answer.duplicate).sort(), [false, true]);
  const row = await client.grokBotEscalation.findUniqueOrThrow({ where: { id: ask.id } });
  assert.deepEqual(row.result, result);
  const review = await client.approvalRequest.findUniqueOrThrow({ where: { id: row.responseApprovalId } });
  assert.equal(review.artistId, artistId);
  assert.equal(review.opportunityId, booking.id);
  assert.equal(review.status, "pending");
  assert.equal(lifecycleModule.approvalActionIsExecutable(review.actionType), false);
  assert.deepEqual(review.payload.result, result);
  assert.equal(await client.approvalRequest.count({ where: { artistId, opportunityId: booking.id } }), 1);
  const bookings = new bookingsModule.BookingOpportunitiesService(prisma, audit);
  assert.deepEqual((await bookings.get(artistId, booking.id)).approvals, [{ id: review.id }]);
  assert.equal((await approvals.workQueue(artistId, true)).pendingDecision[0].id, review.id);
  assert.equal((await afterReview(approvals, owner.id).approve(artistId, review.id, owner.email, owner.id)).status, "approved");
  await assert.rejects(afterReview(approvals, owner.id).executeApproved(artistId, review.id, owner.email), (error) =>
    error.status === 400 && /Execution not enabled/.test(error.message));
  assert.equal(await client.task.count({ where: { artistId, opportunityId: booking.id } }), 0);
  const untouched = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: booking.id } });
  assert.equal(untouched.stage, "outreach");
  assert.equal(untouched.targetDate, null);
  assert.equal(untouched.proposedFeeMinor, null);
});

test("suggestions are read-only and catch conflicts, fees, missing email and two silent follow-ups", async () => {
  const { artistId } = await band("Triggers");
  const [conflictVenue, termVenue, silentVenue, noEmail] = await Promise.all(
    ["Example conflict venue", "Example terms venue", "Example quiet venue", "Example missing email"].map(
      (name) => client.venue.create({ data: { artistId, name, city: "Example City", notes: "Website: https://venue.example.test" } })
    )
  );
  await Promise.all([conflictVenue, termVenue, silentVenue].map((venue) => client.contact.create({
    data: { artistId, venueId: venue.id, fullName: "Example Booker", email: "booking@example.test" }
  })));
  const date = day(16);
  const conflict = await client.bookingOpportunity.create({ data: { artistId, venueId: conflictVenue.id, title: "Example conflict", stage: "conversation", targetDate: at(date) } });
  await client.bandEvent.create({ data: { artistId, type: "gig", status: "confirmed", title: "Example busy date", startsAt: at(date), timezone: "America/Chicago" } });
  const terms = await client.bookingOpportunity.create({ data: { artistId, venueId: termVenue.id, title: "Example terms", stage: "conversation", paymentTerms: "Deposit plus door" } });
  const missing = await client.bookingOpportunity.create({ data: { artistId, venueId: noEmail.id, title: "Example contact needed", stage: "target" } });
  const pitch = await client.bookingOpportunity.create({ data: { artistId, venueId: silentVenue.id, title: "Example silent pitch", stage: "outreach" } });
  const prospect = await client.bookingProspect.create({ data: { artistId, venueId: silentVenue.id, opportunityId: pitch.id, name: silentVenue.name, city: "Example City", kind: "venue" } });
  const campaign = await client.bookingCampaign.create({ data: { artistId, name: "Example outreach", status: "active", subjectTemplate: "Show", bodyTemplate: "Hi" } });
  await client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id, status: "sent", followUpCount: 2, lastFollowUpAt: at(day(-5)) } });

  const suggestions = await service.suggestions(artistId);
  assert.match(suggestions.find((row) => row.opportunityId === conflict.id).reason, /conflict/i);
  assert.match(suggestions.find((row) => row.opportunityId === terms.id).reason, /terms/i);
  assert.match(suggestions.find((row) => row.opportunityId === pitch.id).reason, /two follow-ups/i);
  assert.match(suggestions.find((row) => row.opportunityId === missing.id).reason, /no email/i);
  assert.equal(await client.grokBotEscalation.count({ where: { artistId } }), 0);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);
});
