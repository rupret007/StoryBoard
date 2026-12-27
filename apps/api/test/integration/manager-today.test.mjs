import process from "node:process";
import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MANAGER_TODAY_LIMIT, bookingCopyLintViolations, showPromotionTaskKey } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const { OfferCoachService } = await load("booking/offer-coach.service.js");
const [prismaMod, auditMod, approvalsMod, campaignsMod, profilesMod, followUpsMod, intelligenceMod, nextActionsMod, todayMod, mockMod, triageMod, operationsMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/booking-campaigns.service.js"),
  load("booking/booking-profiles.service.js"),
  load("booking/booking-follow-ups.service.js"),
  load("operational-intelligence/operational-intelligence.service.js"),
  load("booking/booking-next-actions.service.js"),
  load("manager-today/manager-today.service.js"),
  load("integrations/adapters/mock/mock-adapters.js"),
  load("booking/reply-triage.service.js"),
  load("operations/operations.service.js")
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

async function band(label) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: `Example ${label}`, slug: `example-today-${label}-${suffix}` } });
  created.artists.push(artist.id);
  const operator = await client.operator.create({ data: { email: `owner-${suffix}@example.test` } });
  created.operators.push(operator.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  const sent = [];
  const gmail = {
    id: "gmail", mode: "mock",
    async draftMessage(input) { sent.push(["draft", input]); return { draftId: "example-draft", threadId: "example-thread", preview: input.subject }; },
    async sendMessage(input) { sent.push(["send", input]); return { messageId: "example-message", threadId: "example-thread", preview: input.subject }; },
    async getTrackedThread() { return []; }
  };
  const registry = { resolveForArtist: async () => ({ ...mockMod.mockAdapters, gmail }), artistHasGoogleConnection: async () => false };
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const profiles = new profilesMod.BookingProfilesService(prisma, audit);
  await profiles.put(artist.id, {
    homeCity: "Example City", homeRegion: "TX", homeCountry: "US", genres: ["rock"],
    targetCapacityMin: 100, targetCapacityMax: 400, bookingPitch: "A tight live show.", pressKitUrl: "https://example.com/epk"
  });
  const campaigns = new campaignsMod.BookingCampaignsService(prisma, audit, profiles, approvals);
  const followUps = new followUpsMod.BookingFollowUpsService(prisma, approvals);
  const intelligence = new intelligenceMod.OperationalIntelligenceService(prisma, {}, { get: () => undefined });
  const nextActions = new nextActionsMod.BookingNextActionsService(prisma, new OfferCoachService(prisma, {}));
  const today = new todayMod.ManagerTodayService(
    prisma, intelligence, followUps, campaigns, nextActions,
    new triageMod.ReplyTriageService(prisma, approvals, registry),
    new operationsMod.OperationsService(prisma, audit, approvals)
  );
  return { artist, operator, sent, approvals, campaigns, followUps, today };
}

async function venue(ctx, campaignId, name, { status = "sent", daysAgo = 8, stage = "outreach" } = {}) {
  const artistId = ctx.artist.id;
  const contact = await client.contact.create({ data: { artistId, fullName: `${name} Booker`, email: `${name.toLowerCase().replace(/\W+/g, "-")}@example.com` } });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, title: `${name} pitch`, stage } });
  const prospect = await client.bookingProspect.create({
    data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id, opportunityId: opportunity.id }
  });
  if (status === "ready") {
    return client.bookingCampaignRecipient.create({ data: { campaignId, prospectId: prospect.id, contactId: contact.id, opportunityId: opportunity.id, status } });
  }
  const sentAt = new Date(Date.now() - daysAgo * DAY);
  const task = await client.task.create({ data: { artistId, opportunityId: opportunity.id, title: `Follow up with ${name}`, dueAt: new Date(sentAt.getTime() + 7 * DAY) } });
  const recipient = await client.bookingCampaignRecipient.create({
    data: { campaignId, prospectId: prospect.id, contactId: contact.id, opportunityId: opportunity.id, status,
      followUpDueAt: new Date(sentAt.getTime() + 7 * DAY), followUpTaskId: task.id }
  });
  const pitch = await client.approvalRequest.create({ data: {
    artistId, title: "Example first pitch", status: "executed", actionType: "outbound_email_send_batch",
    payload: {
      executionResult: { gmailMode: "mock" },
      drafts: [{ message: { to: contact.email, subject: "Booking inquiry", body: "Hi" } }],
      campaign: { campaignId, deliveryMode: "send_on_execution",
        recipients: [{ recipientId: recipient.id, followUpDueAt: recipient.followUpDueAt.toISOString() }] }
    }
  } });
  await client.bookingCampaignDelivery.create({
    data: { artistId, approvalId: pitch.id, recipientId: recipient.id, status: "sent", providerThreadId: `example-thread-${recipient.id}`, sentAt }
  });
  return recipient;
}

test("Today links directly to a hold ending soon even when the show is months away", async () => {
  const { artist, today, sent } = await band("hold-deadline");
  const now = new Date("2030-06-01T16:00:00.000Z");
  const hold = await client.bookingOpportunity.create({
    data: { artistId: artist.id, title: "Example held date", stage: "hold",
      targetDate: new Date("2030-09-01T12:00:00.000Z"), holdExpiresOn: new Date("2030-06-03T00:00:00.000Z") }
  });
  const item = (await today.today(artist.id, now)).items.find((entry) => entry.kind === "hold_expiring");
  assert.ok(item, "the hold deadline puts the distant show on Today");
  assert.equal(item.href, `/booking?opportunity=${hold.id}#opportunity-${hold.id}`);
  assert.match(item.detail, /Hold deadline June 3/);
  assert.match(item.detail, /venue agrees to the date and terms/);
  assert.equal(item.action, undefined);
  assert.deepEqual(sent, []);
});

test("Today ranks real work, caps the list, counts the rest and prepares approvals only", async () => {
  const ctx = await band("a");
  const other = await band("b");
  const artistId = ctx.artist.id;
  const now = Date.now();

  const active = await client.bookingCampaign.create({
    data: { artistId, name: "Example spring run", status: "active", subjectTemplate: "Booking — {{artistName}}", bodyTemplate: "Hi {{contactName}}", deliveryMode: "send_on_execution" }
  });
  await venue(ctx, active.id, "Example Hall");
  const replied = await venue(ctx, active.id, "Example Club", { status: "replied" });
  const reply = await client.bookingReply.create({
    data: { artistId, recipientId: replied.id, providerMessageId: `example-${randomUUID()}`, providerThreadId: "example-thread", fromEmail: "booker@example.com", receivedAt: new Date(), intent: "offer" }
  });
  const draft = await client.bookingCampaign.create({
    data: { artistId, name: "Example fall run", subjectTemplate: "Booking — {{artistName}}", bodyTemplate: "Hi {{contactName}}", deliveryMode: "draft_only" }
  });
  await venue(ctx, draft.id, "Example Room", { status: "ready" });
  await venue(ctx, draft.id, "Example Lounge", { status: "ready" });
  await client.bookingOpportunity.create({ data: { artistId, title: "Example offer night", stage: "offer", updatedAt: new Date(now - 3 * DAY) } });
  await client.bookingOpportunity.create({ data: { artistId, title: "Example second offer", stage: "offer", updatedAt: new Date(now - 1 * DAY) } });
  const hold = await client.bookingOpportunity.create({ data: { artistId, title: "Example held date", stage: "hold", targetDate: new Date(now + 10 * DAY) } });
  await client.bookingOpportunity.create({ data: { artistId, title: "Example far hold", stage: "hold", targetDate: new Date(now + 90 * DAY) } });
  await client.bookingOpportunity.create({ data: { artistId, title: "Example quiet talk", stage: "conversation", updatedAt: new Date(now - 20 * DAY) } });
  await client.task.create({ data: { artistId, title: "Example overdue chore", dueAt: new Date(now - 3 * DAY) } });
  // The other band's work must never show on this band's list.
  await client.task.create({ data: { artistId: other.artist.id, title: "Other band chore", dueAt: new Date(now - 3 * DAY) } });
  await client.bookingOpportunity.create({ data: { artistId: other.artist.id, title: "Other band offer", stage: "offer" } });

  const list = await ctx.today.today(artistId);
  assert.equal(list.limit, MANAGER_TODAY_LIMIT);
  assert.deepEqual(list.items.map((item) => item.kind), [
    "venue_replies", "offer_waiting", "offer_waiting", "booking_next_action", "follow_ups_due", "hold_expiring", "campaign_ready"
  ]);
  assert.equal(list.hiddenCount, 2, "the quiet booking and the overdue task are counted, not dropped");
  assert.deepEqual(list.items.filter((item) => item.kind === "offer_waiting").map((item) => item.title),
    ["Answer the offer: Example offer night", "Answer the offer: Example second offer"], "the longest wait comes first");
  assert.deepEqual(list.items.map((item) => item.rank), list.items.map((_, index) => index + 1));
  const byKind = new Map(list.items.map((item) => [item.kind, item]));
  assert.match(byKind.get("venue_replies").detail, /looks like an offer/);
  assert.equal(byKind.get("venue_replies").href, `/booking-inbox#reply-${reply.id}`);
  assert.equal(byKind.get("hold_expiring").title, "Show on hold: Example held date", "distant shows without a hold deadline wait");
  assert.equal(byKind.get("hold_expiring").href, `/booking?opportunity=${hold.id}#opportunity-${hold.id}`);
  assert.equal(byKind.get("hold_expiring").action, undefined);
  assert.match(byKind.get("booking_next_action").title, /: /);
  assert.match(byKind.get("booking_next_action").detail, /BandDuder will not|will not place the call|also need a person/);
  assert.equal(byKind.get("booking_next_action").href, "/booking-inbox#next-on-bookings");
  // The overdue item fell off the capped list; check it on the uncapped candidates so the count is still locked.
  const uncapped = await ctx.today.candidates(artistId);
  const overdue = uncapped.filter((item) => item.kind === "overdue_tasks");
  assert.equal(overdue.length, 1, "one overdue item for this band");
  assert.equal(overdue[0].count, 1, "campaign follow-up tasks and other bands' tasks are not double counted");
  assert.equal(list.items.some((item) => item.kind === "overdue_tasks"), false, "overdue is the item the cap hides");
  assert.equal(byKind.get("follow_ups_due").href, "/booking?tab=campaigns#follow-ups-heading");
  assert.deepEqual(byKind.get("follow_ups_due").action, { type: "prepare_follow_ups", label: "Prepare 1 follow-up" });
  assert.deepEqual(byKind.get("campaign_ready").action, { type: "prepare_campaign", campaignId: draft.id, label: "Prepare 2 pitches" });
  for (const item of list.items) assert.deepEqual(bookingCopyLintViolations(`${item.title} ${item.detail}`), [], item.kind);

  const followUps = await ctx.today.prepare(artistId, { type: "prepare_follow_ups" }, ctx.operator.email, ctx.operator.id);
  assert.equal(followUps.prepared, 1);
  assert.match(followUps.message, /Nothing was sent/);
  const pitches = await ctx.today.prepare(artistId, { type: "prepare_campaign", campaignId: draft.id }, ctx.operator.email, ctx.operator.id);
  assert.equal(pitches.prepared, 2);
  const approvals = await client.approvalRequest.findMany({ where: { id: { in: [...followUps.approvalIds, ...pitches.approvalIds] } } });
  assert.equal(approvals.length, 2);
  assert.ok(approvals.every((approval) => approval.status === "pending" && approval.executionAttemptedAt === null));
  assert.deepEqual(ctx.sent, [], "preparing never drafts or sends");

  await assert.rejects(
    () => ctx.today.prepare(artistId, { type: "prepare_campaign", campaignId: draft.id }, ctx.operator.email, ctx.operator.id),
    (error) => error?.getStatus?.() === 400 && /no longer waiting/.test(error.message)
  );
  await assert.rejects(
    () => other.today.prepare(other.artist.id, { type: "prepare_campaign", campaignId: draft.id }, other.operator.email, other.operator.id),
    (error) => error?.getStatus?.() === 400,
    "another band cannot prepare this band's campaign"
  );

  const after = await ctx.today.today(artistId);
  const kinds = after.items.map((item) => item.kind);
  assert.ok(kinds.includes("approval_decisions"), "prepared work shows up as a decision");
  assert.ok(!kinds.includes("follow_ups_due") && !kinds.includes("campaign_ready"), "prepared work is not offered twice");
  assert.equal(after.items.find((item) => item.kind === "approval_decisions").count, 2);
  const approvalHref = after.items.find((item) => item.kind === "approval_decisions").href;
  assert.ok(approvals.some((approval) => approvalHref === `/approvals#approval-${approval.id}`));

  const otherList = await other.today.today(other.artist.id);
  assert.deepEqual(otherList.items.map((item) => item.kind).sort(), ["offer_waiting", "overdue_tasks"]);
});

test("Today tells the operator where to check an unresolved Calendar approval", async () => {
  const ctx = await band("calendar-check");
  const { artist, sent } = ctx;
  await client.approvalRequest.create({
    data: {
      artistId: artist.id, title: "Example Calendar approval", status: "failed",
      actionType: "calendar_hold_batch", payload: {}, executionAttemptedAt: new Date()
    }
  });

  const result = (await ctx.today.today(artist.id)).items.find(({ kind }) => kind === "reconcile_approvals");
  assert.equal(result?.count, 1);
  assert.equal(result?.title, "Check 1 approval result");
  assert.match(result.detail, /Open Approvals to check what happened before preparing a new request/);
  assert.equal(result.href, "/approvals#needs-reconciliation");
  assert.equal(result.action, undefined);
  assert.deepEqual(bookingCopyLintViolations(`${result.title} ${result.detail}`), []);
  assert.deepEqual(sent, []);
});

test("Today uses only the band's own venue details for offers and holds", async () => {
  const { artist, today } = await band("venue-scope");
  const other = await band("venue-scope-other");
  const artistId = artist.id;
  const now = new Date("2030-06-01T16:00:00.000Z");
  const owned = await client.venue.create({ data: { artistId, name: "Example Local Hall", city: "Example City" } });
  const foreign = await client.venue.create({ data: {
    artistId: other.artist.id, name: "Example Foreign Hall", city: "Example City", doNotContact: true
  } });
  const holdDates = { targetDate: new Date("2030-06-12T12:00:00.000Z"), holdExpiresOn: new Date("2030-06-03T00:00:00.000Z") };
  const add = (data) => client.bookingOpportunity.create({ data: { artistId, updatedAt: now, ...data } });
  const foreignHold = await add({ ...holdDates, title: "Example A hold", stage: "hold", venueId: foreign.id });
  const foreignOffer = await add({ title: "Example B offer", stage: "offer", venueId: foreign.id });
  const ownedHold = await add({ ...holdDates, title: "Example C hold", stage: "hold", venueId: owned.id });
  const ownedOffer = await add({ title: "Example D offer", stage: "offer", venueId: owned.id });

  const { items } = await today.today(artistId, now);
  const item = (key) => items.find((entry) => entry.key === key);
  assert.equal(item(`offer_waiting:${foreignOffer.id}`)?.detail, "Waiting 0 days for a decision.");
  assert.match(item(`hold_expiring:${foreignHold.id}`)?.detail, /^Show date June 12\./);
  assert.match(item(`offer_waiting:${ownedOffer.id}`)?.detail, /^Example Local Hall\./);
  assert.match(item(`hold_expiring:${ownedHold.id}`)?.detail, /^Example Local Hall\./);
  assert.match(item(`booking_next_action:${foreignHold.id}`)?.detail, /^The hold ends in 2 days\./);
  assert.doesNotMatch(JSON.stringify(items), /Example Foreign Hall/);
});

test("after a gig, Today asks to wrap up, then settle, then finalize, and never creates anything", async () => {
  const ctx = await band("settle");
  const other = await band("settle-other");
  const artistId = ctx.artist.id;
  const now = new Date();
  const ago = (hours) => new Date(now.getTime() - hours * 3_600_000);
  const hall = await client.venue.create({ data: { artistId, name: "Example Hall", city: "Example City" } });
  const wrap = await client.bandEvent.create({ data: { artistId, type: "gig", status: "confirmed", title: "Friday at the Hall", startsAt: ago(20), venueId: hall.id } });
  const settle = await client.bandEvent.create({ data: { artistId, type: "gig", status: "completed", title: "Saturday show", startsAt: ago(24 * 3), attendance: 140 } });
  const finalize = await client.bandEvent.create({ data: { artistId, type: "gig", status: "confirmed", title: "Last week show", startsAt: ago(24 * 7) } });
  await client.settlement.create({ data: { artistId, eventId: finalize.id, status: "draft" } });
  const done = await client.bandEvent.create({ data: { artistId, type: "gig", status: "completed", title: "Settled show", startsAt: ago(24 * 4) } });
  await client.settlement.create({ data: { artistId, eventId: done.id, status: "finalized", finalizedAt: now } });
  await client.bandEvent.create({ data: { artistId, type: "gig", status: "confirmed", title: "Still playing", startsAt: ago(1) } });
  await client.bandEvent.create({ data: { artistId, type: "gig", status: "cancelled", title: "Called off", startsAt: ago(30) } });
  await client.bandEvent.create({ data: { artistId, type: "rehearsal", status: "confirmed", title: "Practice", startsAt: ago(30) } });
  await client.bandEvent.create({ data: { artistId, type: "gig", status: "confirmed", title: "Long ago", startsAt: ago(24 * 70) } });
  await client.bandEvent.create({ data: { artistId: other.artist.id, type: "gig", status: "confirmed", title: "Other band show", startsAt: ago(20) } });

  const before = await client.settlement.count({ where: { artistId } });
  const candidates = (await ctx.today.candidates(artistId, now)).filter((item) => item.kind === "settle_shows");
  assert.deepEqual(candidates.map((item) => [item.key, item.title, item.href]), [
    [`settle_shows:${wrap.id}`, "Wrap up Friday at the Hall", `/operations/events/${wrap.id}`],
    [`settle_shows:${settle.id}`, "Settle Saturday show", `/operations?tab=deals&event=${settle.id}&focus=money`],
    [`settle_shows:${finalize.id}`, "Finalize the settlement for Last week show", `/operations?tab=deals&event=${finalize.id}&focus=money`]
  ]);
  assert.match(candidates[0].detail, /^Example Hall\. Last night's show\./);
  for (const item of candidates) assert.deepEqual(bookingCopyLintViolations(`${item.title} ${item.detail}`), []);
  const list = await ctx.today.today(artistId, now);
  assert.ok(list.items.some((item) => item.key === `settle_shows:${wrap.id}`));
  assert.equal(await client.settlement.count({ where: { artistId } }), before, "Today only links; it creates no settlement");
  assert.equal((await client.bandEvent.findUniqueOrThrow({ where: { id: wrap.id } })).status, "confirmed", "and never closes the gig");
  assert.deepEqual((await other.today.candidates(other.artist.id, now)).filter((item) => item.kind === "settle_shows").map((item) => item.title), ["Wrap up Other band show"]);
});

test("Today links to the missing advance, exact offer and due promotion step", async () => {
  const ctx = await band("show-work");
  const artistId = ctx.artist.id;
  const now = new Date("2030-06-15T18:00:00.000Z");
  const show = await client.bandEvent.create({ data: {
    artistId, status: "confirmed", type: "gig", title: "Example evening show",
    timezone: "America/Chicago", startsAt: new Date("2030-06-16T00:30:00Z")
  } });
  const canceled = await client.bandEvent.create({ data: {
    artistId, status: "cancelled", type: "gig", title: "Example canceled show",
    timezone: "America/Chicago", startsAt: show.startsAt
  } });
  await client.task.create({ data: {
    artistId, eventId: canceled.id, title: "No longer due", dueAt: new Date("2030-06-14T00:00:00Z"),
    sourceKey: showPromotionTaskKey(canceled.id, "remind")
  } });
  const plan = (await ctx.today.candidates(artistId, now)).find(({ kind }) => kind === "promotion_due");
  assert.equal(plan.title, `Prepare promotion · ${show.title}`);
  assert.equal(plan.dueOn, "2030-05-21");

  const promotion = await client.task.create({ data: {
    artistId, eventId: show.id, title: "Share today's reminder",
    dueAt: new Date("2030-06-15T00:00:00Z"), sourceKey: showPromotionTaskKey(show.id, "day-of")
  } });
  const offer = await client.dealOffer.create({ data: {
    artistId, status: "proposed", title: "Example offer", expiresAt: new Date("2030-06-16T02:00:00Z")
  } });
  await client.managerSettings.create({ data: { artistId, timezone: "America/Chicago" } });
  // Nobody is recorded yet, so the advance step is the lineup gap and opens Band profile, not the show.
  const lineupAdvance = (await ctx.today.candidates(artistId, now)).find(({ kind }) => kind === "advance_due");
  assert.equal(lineupAdvance.key, `advance_due:${show.id}:no_active_lineup`);
  assert.equal(lineupAdvance.href, "/band#band-members");
  // Once someone plays in the band, the advance step is a show step again and opens the show.
  await client.bandMember.create({ data: { artistId, name: "Example Player" } });
  const candidates = await ctx.today.candidates(artistId, now);
  const advance = candidates.find(({ kind }) => kind === "advance_due");
  assert.equal(advance.dueOn, "2030-06-15", "the show day is the venue's calendar day");
  assert.match(advance.href, new RegExp(`event=${show.id}`));
  const showTask = candidates.find(({ kind }) => kind === "promotion_due");
  assert.equal(showTask.key, `promotion_due:${promotion.id}`);
  assert.equal(showTask.href, `/operations/events/${show.id}/promotion?step=day-of#day-of`);
  const decision = candidates.find(({ key }) => key === `offer_waiting:deal:${offer.id}`);
  assert.equal(decision.href, `/booking-inbox#deal-${offer.id}`);
  assert.equal(decision.dueOn, "2030-06-15");
  assert.ok(candidates.every((row) => row.dueOn?.match(/^\d{4}-\d{2}-\d{2}$/)));
  assert.ok(candidates.every((row) => !row.title.includes("canceled") && row.title !== "No longer due"));
  assert.deepEqual(ctx.sent, []);
});

test("Today does not offer Prepare until the booking facts are saved", async () => {
  const ctx = await band("pitch-facts");
  const artistId = ctx.artist.id;
  await client.artistBookingProfile.update({
    where: { artistId },
    data: { homeCity: null, genres: [], targetCapacityMin: null, targetCapacityMax: null, bookingPitch: null }
  });
  const campaign = await ctx.campaigns.create(artistId, {
    name: "First booking pitch",
    subjectTemplate: "Hi {{contactName}}",
    bodyTemplate: "{{bookingPitch}}",
    defaultFollowUpDays: 7,
    deliveryMode: "draft_only"
  }, ctx.operator.email, ctx.operator.id);
  await venue(ctx, campaign.id, "Example Hall", { status: "ready" });
  const ready = (await ctx.today.candidates(artistId)).find((item) => item.kind === "campaign_ready");
  assert.ok(ready, "a draft with a ready venue still appears on Today");
  assert.equal(ready.action, undefined);
  assert.match(ready.detail, /Save the home city, genre, venue size, and booking pitch/);
  assert.deepEqual(bookingCopyLintViolations(`${ready.title} ${ready.detail}`), []);
  await assert.rejects(
    () => ctx.today.prepare(artistId, { type: "prepare_campaign", campaignId: campaign.id }, ctx.operator.email, ctx.operator.id),
    (error) => error?.getStatus?.() === 400 && /booking profile/.test(error.message)
  );
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);
  assert.deepEqual(ctx.sent, []);
});

test("Today never offers a follow-up if the original envelope is empty", async () => {
  const ctx = await band("missing-pitch");
  const artistId = ctx.artist.id;
  const campaign = await client.bookingCampaign.create({
    data: { artistId, name: "Missing evidence", status: "active", subjectTemplate: "Booking", bodyTemplate: "Hi", deliveryMode: "send_on_execution" }
  });
  const row = await venue(ctx, campaign.id, "Example Theatre");
  const delivery = await client.bookingCampaignDelivery.findFirstOrThrow({ where: { artistId, recipientId: row.id } });
  await client.approvalRequest.update({ where: { id: delivery.approvalId }, data: { payload: {} } });
  assert.ok(!(await ctx.today.today(artistId)).items.some(item => item.kind === "follow_ups_due"));
  const result = await ctx.today.prepare(artistId, { type: "prepare_follow_ups" }, ctx.operator.email, ctx.operator.id);
  assert.equal(result.prepared, 0);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
  assert.deepEqual(ctx.sent, []);
});
