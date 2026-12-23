import "reflect-metadata";
import process from "node:process";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bookingCopyLintViolations } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, serviceMod, controllerMod, membershipMod, auditMod, rulesMod, targetsMod] = await Promise.all([
  load("lib/prisma.js"),
  load("booking/outcome-learning.service.js"),
  load("booking/outcome-learning.controller.js"),
  load("auth/membership.service.js"),
  load("audit/audit.service.js"),
  load("booking/band-rules.service.js"),
  load("venues/venue-targets.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const service = new serviceMod.OutcomeLearningService(prisma);
const controller = new controllerMod.OutcomeLearningController(service, new membershipMod.MembershipService(prisma));
const targets = new targetsMod.VenueTargetsService(prisma, new auditMod.AuditService(prisma), new rulesMod.BandRulesService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.bookingProspect.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});
const status = (error) => error?.getStatus?.();

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-learn-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const viewer = await client.operator.create({ data: { email: `viewer-${randomUUID().slice(0, 8)}@example.com` } });
  created.operators.push(viewer.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: viewer.id, role: "viewer" } });
  const campaign = await client.bookingCampaign.create({ data: { artistId: artist.id, name: "Example run", status: "active", subjectTemplate: "Example Band at {{prospectName}}", bodyTemplate: "Hi" } });
  return { artistId: artist.id, viewer, campaign };
}

// Tuesday Nov 3, 2026, 10 AM Chicago.
const SENT = new Date("2026-11-03T16:00:00.000Z");

/** One sent pitch to a room of this capacity; optionally a reply and a booking. */
async function sentPitch(ctx, n, capacity, { reply = null, replyBefore = false, booked = false, stage = null, event = null } = {}) {
  const { artistId } = ctx;
  const venue = await client.venue.create({ data: { artistId, name: `Example Room ${n}`, city: "Example City", capacity } });
  const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name: venue.name, city: "Example City", venueId: venue.id } });
  const opportunity = booked || stage || event
    ? await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: `${venue.name} show`, stage: stage ?? "confirmed" } })
    : null;
  if (event) await client.bandEvent.create({ data: { artistId, opportunityId: opportunity.id, venueId: venue.id, type: "gig", status: event, title: `${venue.name} show`, startsAt: new Date("2026-12-20T02:00:00.000Z") } });
  const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: ctx.campaign.id, prospectId: prospect.id, status: "sent", opportunityId: opportunity?.id ?? null } });
  const messageId = randomUUID();
  const approval = await client.approvalRequest.create({ data: {
    artistId, title: "Example pitch", status: "executed", actionType: "outbound_email_send_batch", payload: {
      campaign: { campaignId: ctx.campaign.id, deliveryMode: "send_on_execution", recipients: [{ recipientId: recipient.id }] },
      drafts: [{ message: { to: "buyer@club.live" } }],
      executionResult: { gmailMode: "real", sent: [{ recipientId: recipient.id, status: "sent", messageId }] }
    }
  } });
  await client.bookingCampaignDelivery.create({ data: {
    artistId, approvalId: approval.id, recipientId: recipient.id, status: "sent", sentAt: SENT, providerMessageId: messageId
  } });
  if (reply) {
    await client.bookingReply.create({ data: {
      artistId, recipientId: recipient.id, providerMessageId: `example-${randomUUID()}`, providerThreadId: `example-thread-${recipient.id}`,
      fromEmail: "booker@example.com", receivedAt: new Date(SENT.getTime() + (replyBefore ? -86_400_000 : 86_400_000)), intent: reply
    } });
  }
}

test("rates by template, venue type and send timing; small groups and non-replies are never overclaimed; clear differences move the pitch list", async () => {
  const ctx = await band("main");
  const other = await band("other");
  for (let i = 0; i < 30; i += 1) await sentPitch(ctx, `s${i}`, 100, { reply: i < 18 ? "interested" : null, booked: i < 9 });
  for (let i = 0; i < 40; i += 1) {
    await sentPitch(ctx, `b${i}`, 900, {
      reply: i < 3 ? "interested" : i < 13 ? "out_of_office" : i < 20 ? "interested" : null,
      replyBefore: i >= 13 && i < 20,
      booked: false
    });
  }
  for (let i = 0; i < 4; i += 1) await sentPitch(ctx, `m${i}`, 300, { reply: "interested" });
  for (let i = 0; i < 12; i += 1) await sentPitch(other, `o${i}`, 900, { reply: "interested", booked: true });

  const priorApprovals = await client.approvalRequest.count({ where: { artistId: ctx.artistId } });
  assert.equal(priorApprovals, 74);
  const learning = await service.get(ctx.artistId);
  assert.equal(learning.pitches, 74, "one row per recipient; other bands never counted");
  assert.equal(learning.timezone, "America/Chicago");
  const by = (dimension, key) => learning.groups.find((row) => row.dimension === dimension && row.key === key);
  const big = by("venue_type", "venue, over 500");
  assert.equal(big.reply.rate, 3 / 40, "out-of-office notes and replies from before the pitch are not replies");
  assert.equal(big.reply.vsOverall, "below");
  assert.equal(by("venue_type", "venue, under 150").booking.vsOverall, "above");
  const mid = by("venue_type", "venue, 150 to 500");
  assert.deepEqual([mid.pitches, mid.reply.rate, mid.reply.vsOverall], [4, null, "too_few"]);
  assert.equal(by("send_day", "2").label, "Tuesday");
  assert.equal(by("send_time", "morning").pitches, 74);
  assert.equal(learning.groups.filter((row) => row.dimension === "template").length, 1);
  const text = JSON.stringify(learning);
  assert.equal(text.includes("@example.com") || text.includes("Example Room"), false, "counts and labels only");
  for (const row of learning.groups) assert.deepEqual(bookingCopyLintViolations(row.reason), []);

  // Two fresh rooms to pitch: the small one is lifted, the big one lowered, each saying why.
  const small = await client.venue.create({ data: { artistId: ctx.artistId, name: "Example New Small", city: "Example City", capacity: 120 } });
  const large = await client.venue.create({ data: { artistId: ctx.artistId, name: "Example New Large", city: "Example City", capacity: 1200 } });
  for (const venue of [small, large]) await client.contact.create({ data: { artistId: ctx.artistId, venueId: venue.id, fullName: "Example Booker", email: `b-${randomUUID().slice(0, 8)}@example.com` } });
  const list = await targets.list(ctx.artistId);
  const ids = list.pitch.map((row) => row.venueId);
  assert.ok(ids.indexOf(small.id) < ids.indexOf(large.id));
  const smallRow = list.pitch.find((row) => row.venueId === small.id);
  const largeRow = list.pitch.find((row) => row.venueId === large.id);
  assert.match(smallRow.reasons.join(" "), /Past pitches to this kind of room \(venue, under 150\): bookings clearly above/);
  assert.match(largeRow.reasons.join(" "), /clearly below/);
  // These rooms have no show of their own, so the type-level signal fills the outcomes factor.
  // Too few other facts for a 0–100 score, so the ±5 stay on the list (not doubled inside a score).
  assert.equal(smallRow.fit.score, null);
  assert.match(smallRow.fit.factors.find((row) => row.factor === "outcomes").reason, /bookings clearly above/);
  assert.match(largeRow.fit.factors.find((row) => row.factor === "outcomes").reason, /clearly below/);

  assert.ok(Array.isArray((await controller.get(ctx.viewer, {}, ctx.artistId)).groups), "any band role can read");
  await assert.rejects(controller.get(ctx.viewer, {}, other.artistId), (error) => [403, 404].includes(status(error)));
  assert.equal(await client.approvalRequest.count({ where: { artistId: ctx.artistId } }), priorApprovals, "nothing new prepared");
});

test("only confirmed or completed shows count as bookings; draft, hold and cancelled shows never do", async () => {
  const ctx = await band("booked");
  const cases = [
    { stage: "hold", event: "hold" }, { stage: "hold", event: "hold" },
    { stage: "offer", event: "draft" }, { stage: "offer", event: "draft" },
    { stage: "confirmed", event: "cancelled" }, { stage: "confirmed", event: "cancelled" },
    { stage: "confirmed", event: "completed" }, { stage: "confirmed", event: "completed" },
    { stage: "hold", event: "confirmed" },
    { stage: "confirmed" }
  ];
  for (const [i, options] of cases.entries()) await sentPitch(ctx, `k${i}`, 100, options);
  const learning = await service.get(ctx.artistId);
  assert.equal(learning.pitches, 10);
  assert.equal(learning.overall.booking, 4 / 10, "2 completed + 1 confirmed show + 1 confirmed stage with no show");
  assert.match(learning.summary, /40% became a booking/);
});

test("hold and draft shows cannot clear the bar and move the pitch list", async () => {
  const ctx = await band("holds");
  for (let i = 0; i < 20; i += 1) await sentPitch(ctx, `h${i}`, 100, { stage: "hold", event: i % 2 ? "hold" : "draft" });
  for (let i = 0; i < 20; i += 1) await sentPitch(ctx, `n${i}`, 900);
  const learning = await service.get(ctx.artistId);
  const small = learning.groups.find((row) => row.dimension === "venue_type" && row.key === "venue, under 150");
  assert.equal(small.booking.rate, 0, "held and draft shows are not bookings");
  assert.notEqual(small.booking.vsOverall, "above");
  const fresh = await client.venue.create({ data: { artistId: ctx.artistId, name: "Example Fresh Small", city: "Example City", capacity: 120 } });
  await client.contact.create({ data: { artistId: ctx.artistId, venueId: fresh.id, fullName: "Example Booker", email: `f-${randomUUID().slice(0, 8)}@example.com` } });
  const row = (await targets.list(ctx.artistId)).pitch.find((item) => item.venueId === fresh.id);
  assert.ok(row, "the fresh room is in the pitch list");
  assert.equal(row.reasons.some((reason) => reason.startsWith("Past pitches to this kind of room")), false, "no +5 from holds");
});

test("a follow-up draft cannot turn an unverified pitch into a result on Home or in venue learning", async () => {
  const { loadWhatsWorking } = await load("booking/outcome-learning.js");
  const ctx = await band("mixed");
  const { artistId, campaign } = ctx;
  const campaignId = campaign.id;
  assert.equal(campaign.deliveryMode, "draft_only");
  const counts = async () => [
    (await loadWhatsWorking(client, artistId, "America/Chicago")).pitches,
    (await service.get(artistId)).pitches
  ];
  async function pitch(mode) {
    const prospect = await client.bookingProspect.create({ data: {
      artistId, kind: "venue", name: "Room " + randomUUID(), city: "Tulsa", status: "qualified"
    } });
    const recipient = await client.bookingCampaignRecipient.create({ data: {
      campaignId, prospectId: prospect.id, status: "sent"
    } });
    const recipientId = recipient.id;
    const messageId = (mode === "mock" ? "mock-sent-" : "") + randomUUID();
    const approval = await client.approvalRequest.create({ data: {
      artistId, title: "Opener", status: "executed", actionType: "outbound_email_send_batch", payload: {
        campaign: { campaignId, deliveryMode: "send_on_execution", recipients: [{ recipientId }] },
        drafts: [{ message: { to: "buyer@club.live" } }],
        executionResult: { gmailMode: mode, sent: [{ recipientId, status: "sent", messageId }] }
      }
    } });
    await client.bookingCampaignDelivery.create({ data: {
      artistId, approvalId: approval.id, recipientId, status: "sent", sentAt: SENT, providerMessageId: messageId
    } });
    return recipientId;
  }
  async function followUpDraft(recipientId, mode) {
    const draftId = (mode === "mock" ? "mock-draft-" : "") + randomUUID();
    const approval = await client.approvalRequest.create({ data: {
      artistId, title: "Follow up", status: "executed", actionType: "outbound_email_batch", payload: {
        followUp: { campaignId, deliveryMode: "draft_only", step: 1, recipients: [{ recipientId }] },
        drafts: [{ message: { to: "buyer@club.live" } }],
        executionResult: { gmailMode: mode, drafts: [{ draftId, providerMode: mode }] }
      }
    } });
    const attemptedAt = new Date(+SENT + 7 * 86400000);
    await client.bookingCampaignDelivery.create({ data: {
      artistId, approvalId: approval.id, recipientId, status: "drafted", providerDraftId: draftId, attemptedAt
    } });
    await client.bookingCampaignRecipient.update({
      where: { id: recipientId }, data: { followUpCount: 1, lastFollowUpAt: attemptedAt }
    });
  }

  const first = await pitch("mock");
  const second = await pitch("mock");
  assert.deepEqual(await counts(), [0, 0]);
  await followUpDraft(first, "mock");
  await followUpDraft(second, "real");
  assert.deepEqual(await counts(), [0, 0], "neither a test nor a saved reminder proves the first pitch went out");
  await followUpDraft(await pitch("real"), "mock");
  assert.deepEqual(await counts(), [1, 1], "the verified first send still counts exactly once");
});
