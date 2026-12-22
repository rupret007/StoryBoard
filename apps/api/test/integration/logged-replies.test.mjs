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
const [prismaMod, auditMod, approvalsMod, triageMod, loggedMod, controllerMod, membershipMod, rolesMod, mailboxMod, mockMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/reply-triage.service.js"),
  load("booking/logged-replies.service.js"),
  load("booking/logged-replies.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js"),
  load("booking-agent/simulated-mailbox.js"),
  load("integrations/adapters/mock/mock-adapters.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const logged = new loggedMod.LoggedRepliesService(prisma, audit);
const controller = new controllerMod.LoggedRepliesController(logged, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const req = {};
const status = (error) => error?.getStatus?.();
const today = bandToday(new Date(), "America/Chicago");
const isoDay = (offset) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const spoken = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com`, name: `Example ${role}` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: row.name };
}

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-logged-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const mailbox = new mailboxMod.SimulatedMailbox();
  const registry = { resolveForArtist: async () => ({ ...mockMod.mockAdapters, gmail: mailbox }), artistHasGoogleConnection: async () => false };
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const campaign = await client.bookingCampaign.create({ data: { artistId: artist.id, name: "Example short-notice run", status: "active", subjectTemplate: "Booking", bodyTemplate: "Hi" } });
  return {
    artistId: artist.id, campaign, mailbox, triage: new triageMod.ReplyTriageService(prisma, approvals, registry),
    owner: await operator(artist.id, "owner"), member: await operator(artist.id, "member"), viewer: await operator(artist.id, "viewer")
  };
}

async function pitched(ctx, name, recipientStatus = "sent", { thread = false } = {}) {
  const { artistId } = ctx;
  const contact = await client.contact.create({ data: { artistId, fullName: `${name} Booker`, email: `${name.toLowerCase().replace(/\W+/g, "-")}@example.com` } });
  const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id } });
  const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: ctx.campaign.id, prospectId: prospect.id, contactId: contact.id, status: recipientStatus } });
  if (thread) {
    const approval = await client.approvalRequest.create({ data: { artistId, title: "Example pitch", actionType: "outbound_email_send_batch", payload: {}, status: "executed" } });
    await client.bookingCampaignDelivery.create({ data: { artistId, approvalId: approval.id, recipientId: recipient.id, status: "sent", providerThreadId: `example-thread-${recipient.id}` } });
  }
  return recipient;
}

test("a member logs a phone reply; it is read, lands in Needs you, and the pitch becomes replied", async () => {
  const ctx = await band("flow");
  const other = await band("flow-other");
  const { artistId } = ctx;
  const hall = await pitched(ctx, "Example Hall");
  const offered = isoDay(8);
  const text = `Talked to the buyer. They can do ${spoken(offered)}, $300 guarantee. Load in at 7?`;

  const list = await controller.recipients(ctx.viewer, req, artistId);
  assert.deepEqual(list.map((row) => [row.venueName, row.status]), [["Example Hall", "sent"]]);
  assert.ok(list.every((row) => Object.keys(row).sort().join() === "campaignName,city,id,status,venueName"), "names only");
  assert.deepEqual(await controller.recipients(other.owner, req, other.artistId), [], "another band sees none");

  await assert.rejects(controller.preview({ text }, ctx.viewer, req, artistId), (error) => status(error) === 403);
  const reading = await controller.preview({ text }, ctx.member, req, artistId);
  assert.deepEqual(reading, { intent: "offer", proposedDate: offered, proposedFeeMinor: 30000, questions: ["Load in at 7?"], repitch: null, optOut: false });

  await assert.rejects(controller.log({ recipientId: hall.id, channel: "phone", text }, ctx.viewer, req, artistId), (error) => status(error) === 403);
  await assert.rejects(controller.log({ recipientId: hall.id, channel: "phone", text }, other.owner, req, other.artistId), (error) => status(error) === 404, "another band's pitch");
  await assert.rejects(controller.log({ recipientId: hall.id, channel: "phone", text, receivedOn: isoDay(2) }, ctx.member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.log({ recipientId: hall.id, channel: "phone", text, send: true }, ctx.member, req, artistId), (error) => status(error) === 400);

  const result = await controller.log({ recipientId: hall.id, channel: "phone", text }, ctx.member, req, artistId);
  assert.equal(result.pendingPitch, false);
  const stored = await client.bookingReply.findUniqueOrThrow({ where: { id: result.reply.id } });
  assert.equal(stored.intent, "offer");
  assert.equal(stored.proposedFeeMinor, 30000);
  assert.equal(stored.proposedCurrency, "USD");
  assert.equal(stored.proposedDate.toISOString().slice(0, 10), offered);
  assert.equal(stored.subject, "Phone call reply");
  assert.equal(stored.summary, text);
  assert.equal(stored.analysisMode, "logged");
  assert.match(stored.providerThreadId, /^logged:/);
  assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: hall.id } })).status, "replied");

  const queue = await ctx.triage.queue(artistId);
  const item = queue.needsYou.find((row) => row.id === stored.id);
  assert.equal(item.category, "offer");
  assert.equal(item.from, "Example Hall");

  const event = await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: stored.id, action: "booking_reply.logged" } });
  assert.deepEqual(event.metadata, { recipientId: hall.id, channel: "phone", intent: "offer", readIntent: "offer", corrected: false, hasDate: true, hasFee: true, repitchOn: null });
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "logging sends nothing");
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("the person's corrections win, and a pitch still waiting in Approvals is left alone", async () => {
  const ctx = await band("correct");
  const { artistId } = ctx;
  const waiting = await pitched(ctx, "Example Room", "approval_requested");
  const result = await controller.log({ recipientId: waiting.id, channel: "text", text: "Can you do Friday? $200", intent: "interested", proposedDate: null, proposedFee: 250 }, ctx.member, req, artistId);
  assert.equal(result.pendingPitch, true, "the UI warns that a pitch to this venue is still waiting");
  assert.equal(result.reading.intent, "offer");
  const stored = await client.bookingReply.findUniqueOrThrow({ where: { id: result.reply.id } });
  assert.deepEqual([stored.intent, stored.proposedDate, stored.proposedFeeMinor], ["interested", null, 25000]);
  assert.equal((await client.bookingCampaignRecipient.findUniqueOrThrow({ where: { id: waiting.id } })).status, "approval_requested");
  const event = await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: stored.id, action: "booking_reply.logged" } });
  assert.equal(event.metadata.corrected, true);
  assert.equal(JSON.stringify(event.metadata).includes("Friday"), false, "audit holds no reply text");

  const past = await controller.log({ recipientId: waiting.id, channel: "instagram", text: "Not a fit for us right now", receivedOn: isoDay(-2) }, ctx.member, req, artistId);
  const old = await client.bookingReply.findUniqueOrThrow({ where: { id: past.reply.id } });
  assert.equal(old.intent, "decline");
  assert.equal(old.receivedAt.toISOString().slice(0, 10), isoDay(-2));
  const needsAll = await pitched(ctx, "Example Unpitched", "needs_contact");
  await assert.rejects(controller.log({ recipientId: needsAll.id, channel: "phone", text: "hi" }, ctx.member, req, artistId), (error) => status(error) === 404, "only venues the band pitched");
});

test("answering a logged reply drafts an email in the pitch's Gmail thread when there is one, and without a thread otherwise", async () => {
  const ctx = await band("answer");
  const { artistId } = ctx;
  const phoned = await pitched(ctx, "Example Phone Bar");
  const threaded = await pitched(ctx, "Example Thread Bar", "sent", { thread: true });
  const a = await controller.log({ recipientId: phoned.id, channel: "phone", text: "We're interested, send dates" }, ctx.member, req, artistId);
  const b = await controller.log({ recipientId: threaded.id, channel: "email", text: "We're interested, send dates" }, ctx.member, req, artistId);
  const first = await ctx.triage.prepareReply(artistId, a.reply.id, { subject: "Dates", body: "Hey,\n\nWe're free Fri or Sat. Either work?\n\nThanks,\nJeff" }, ctx.member.email, ctx.member.id);
  const second = await ctx.triage.prepareReply(artistId, b.reply.id, { subject: "Dates", body: "Hey,\n\nWe're free Fri or Sat. Either work?\n\nThanks,\nJeff" }, ctx.member.email, ctx.member.id);
  const draftOf = async (prepared) => (await client.approvalRequest.findUniqueOrThrow({ where: { id: prepared.approval.id } })).payload.drafts[0].message;
  const one = await draftOf(first);
  assert.equal("threadId" in one, false, "no made-up Gmail thread");
  assert.equal(one.to, "example-phone-bar@example.com");
  assert.equal((await draftOf(second)).threadId, `example-thread-${threaded.id}`);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: first.approval.id } })).status, "pending", "approve-each");
});

test("a logged opt-out blocks the pitched address and does not schedule a re-pitch", async () => {
  const ctx = await band("optout");
  const { artistId } = ctx;
  const quiet = await pitched(ctx, "Example Quiet");
  const pass = await pitched(ctx, "Example Pass");
  const taken = await controller.log({ recipientId: quiet.id, channel: "phone", text: "Take us off. Try again later" }, ctx.member, req, artistId);
  assert.equal(taken.reading.optOut, true);
  assert.equal(taken.reading.repitch, null);
  const blocked = await client.bookingOptOut.findFirstOrThrow({ where: { artistId, kind: "email", value: "example-quiet@example.com" } });
  assert.equal(blocked.source, "reply");
  assert.equal(blocked.reason, "Asked not to be contacted in a reply");
  const audit = await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: blocked.id, action: "booking_reply.address_blocked" } });
  assert.equal(audit.metadata.bookingReplyId, taken.reply.id);
  assert.equal(audit.metadata.source, "reply");
  const declined = await controller.log({ recipientId: pass.id, channel: "phone", text: "Not a fit for us right now" }, ctx.member, req, artistId);
  assert.equal(declined.reading.optOut, false);
  assert.equal(await client.bookingOptOut.count({ where: { artistId, value: "example-pass@example.com" } }), 0, "a plain pass does not block the address");
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "logging an opt-out sends nothing");
  const dotted = await pitched(ctx, "Example Dotted");
  await client.contact.updateMany({ where: { artistId, email: "example-dotted@example.com" }, data: { email: "Example-Dotted@Example.com." } });
  await controller.log({ recipientId: dotted.id, channel: "phone", text: "Take us off." }, ctx.member, req, artistId);
  const cleaned = await client.bookingOptOut.findFirstOrThrow({ where: { artistId, kind: "email", value: "example-dotted@example.com" } });
  assert.equal(cleaned.value.endsWith("."), false);
  assert.equal(await client.bookingOptOut.count({ where: { artistId, value: "example-dotted@example.com." } }), 0);
});

test("a logged mailing-list opt-out still blocks when future shows follow", async () => {
  const ctx = await band("list-future");
  const { artistId } = ctx;
  const phrases = [
    ["Example No Longer", "Take us off your mailing list, we no longer host shows"],
    ["Example Stop", "STOP"],
    ["Example Permanently", "Remove us permanently"],
    ["Example Future Shows", "Please take us off the list for all future shows"],
    ["Example Future Books", "Please take us off your list for future bookings"],
    ["Example Any Future", "Please take us off any future shows"],
    ["Example Forever", "take us off the list for Friday and forever"],
    ["Example Quoted", "On Dec 1 we wrote:\n> please take us off your list"],
    ["Example Venue", "the venue is closed permanently"],
    ["Example Friday Slot", "Never mind the Friday slot, take us off the list"],
    ["Example Austin", "Take us off all future shows, we are moving to Austin next month."],
    ["Example Season", "Remove us from your list. We close for the season on December 20."]
  ];
  const hopes = [
    ["Example Spring Remove", "Please remove me from your list. Try again in spring."],
    ["Example Love Future", "take us off the list for Friday, we'd love future dates though"],
    ["Example Kitchen", "take us off the list for Friday, the kitchen is closed permanently but the stage is open"],
    ["Example Maybe", "Maybe take us off the list"],
    ["Example Weekend", "take us off all shows this weekend"],
    ["Example Kidding", "take us off your list, just kidding"],
    ["Example Upstairs", "take us off the list for Friday, the upstairs bar is closed permanently"],
    ["Example Coming Weekend", "take us off all shows this coming weekend"],
    ["Example Weekend Of", "take us off all shows for the weekend of the 18th"],
    ["Example Apart", "remove us from all future bookings apart from the 18th"],
    ["Example Ha", "take us off all future shows. Ha, kidding."]
  ];
  for (const [name, text] of phrases) {
    const recipient = await pitched(ctx, name);
    const logged = await controller.log({ recipientId: recipient.id, channel: "phone", text }, ctx.member, req, artistId);
    assert.equal(logged.reading.optOut, true, text);
    assert.equal(logged.reading.intent, "decline", text);
    assert.equal(logged.reading.repitch, null, text);
    const email = `${name.toLowerCase().replace(/\W+/g, "-")}@example.com`;
    assert.equal(await client.bookingOptOut.count({ where: { artistId, kind: "email", value: email } }), 1, text);
  }
  for (const [name, text] of hopes) {
    const recipient = await pitched(ctx, name);
    const logged = await controller.log({ recipientId: recipient.id, channel: "phone", text }, ctx.member, req, artistId);
    assert.equal(logged.reading.optOut, false, text);
    assert.notEqual(logged.reading.intent, "interested", text);
    const email = `${name.toLowerCase().replace(/\W+/g, "-")}@example.com`;
    assert.equal(await client.bookingOptOut.count({ where: { artistId, kind: "email", value: email } }), 0, text);
  }
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "logging an opt-out sends nothing");
});

test("a logged reschedule that says take us off does not write an opt-out", async () => {
  const ctx = await band("reschedule");
  const { artistId } = ctx;
  const phrases = [
    "can you take us off the 12th and move us to the 19th?",
    "take us off the hold list for the 18th",
    "Please take us off Friday, we double booked",
    "Take me off the guest list",
    "take us off the roster",
    "TAKE US OFF THE 12TH",
    "take us off Monday",
    "please take me off Dec 12",
    "take us off the calendar for Saturday",
    "take us off the show on the 19th",
    "take us off the booking",
    "can you take us off 12/19?",
    "take us off next Friday",
    "Take us off the bill",
    "please take me off June 8",
    "take us off for a while"
  ];
  for (const text of phrases) {
    const recipient = await pitched(ctx, `Example ${text.replace(/\W+/g, " ").trim().slice(0, 24)}`);
    const logged = await controller.log({ recipientId: recipient.id, channel: "phone", text }, ctx.member, req, artistId);
    assert.equal(logged.reading.optOut, false, text);
    assert.notEqual(logged.reading.intent, "decline", text);
  }
  assert.equal(await client.bookingOptOut.count({ where: { artistId } }), 0);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "logging a reschedule sends nothing");
});

async function heldPitch(ctx, name) {
  const { artistId } = ctx;
  const venue = await client.venue.create({ data: { artistId, name, city: "Example City" } });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: name, stage: "hold" } });
  const email = `${name.toLowerCase().replace(/\W+/g, "-")}@example.com`;
  const contact = await client.contact.create({ data: { artistId, fullName: `${name} Booker`, email, venueId: venue.id } });
  const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id, venueId: venue.id } });
  const recipient = await client.bookingCampaignRecipient.create({
    data: { campaignId: ctx.campaign.id, prospectId: prospect.id, contactId: contact.id, status: "sent", opportunityId: opportunity.id }
  });
  return { recipient, opportunity, email };
}

test("a negated removal writes no opt-out and leaves the hold open", async () => {
  const ctx = await band("negated-hold");
  const { artistId } = ctx;
  const phrases = [
    ["Example Do Not", "Do not take us off your list"],
    ["Example Please Dont", "Please don't take us off your list, we just can't do Friday"]
  ];
  for (const [name, text] of phrases) {
    const held = await heldPitch(ctx, name);
    const logged = await controller.log({ recipientId: held.recipient.id, channel: "phone", text }, ctx.member, req, artistId);
    assert.equal(logged.reading.optOut, false, text);
    assert.notEqual(logged.reading.intent, "decline", text);
    assert.equal(await client.bookingOptOut.count({ where: { artistId, kind: "email", value: held.email } }), 0, text);
    assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: held.opportunity.id } })).stage, "hold", text);
  }
  const closing = await heldPitch(ctx, "Example Closed Saturday");
  const closed = await controller.log({
    recipientId: closing.recipient.id, channel: "phone", text: "take us off the list for Saturday, we closed permanently"
  }, ctx.member, req, artistId);
  assert.equal(closed.reading.optOut, true);
  assert.equal(closed.reading.intent, "decline");
  assert.equal(await client.bookingOptOut.count({ where: { artistId, kind: "email", value: closing.email } }), 1);
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: closing.opportunity.id } })).stage, "closed");
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "logging sends nothing");
});

test("a one-night removal does not read as interest and does not close the hold", async () => {
  const ctx = await band("one-night");
  const { artistId } = ctx;
  const phrases = [
    ["Example Closed Mondays", "we're closed Mondays, take us off the list for Monday"],
    ["Example Kitchen Friday", "take us off the list for Friday, the kitchen is closed that night"],
    ["Example Closed Sundays", "We're closed Sundays, take us off the list for Sunday night"],
    ["Example Not Booking Friday", "We are not booking right now, take us off the list for Friday"],
    ["Example Just Friday", "take us off the list for good?\nNo, just Friday."],
    ["Example Outlook Header", "From: The Band\nSent: Tuesday\nSubject: Booking\n\nPlease take us off your list."],
    ["Example Signature Removal", "Thanks for reaching out.\n--\nDana\nBooking Manager\nPlease take us off your list"],
    ["Example Signature Question", "Sure.\n\nDana\nOwner\nRemove me from list? No longer needed"],
    ["Example Friday And Saturday", "take us off the list for good. No, just Friday and Saturday."],
    ["Example Header Mid", "Friday is fine.\n\nFrom: Dana <dana@venue.example>\nSent: Monday\nSubject: Re: Booking\n\nPlease take us off your list."],
    ["Example Love Future", "take us off the list for Friday, we'd love future dates though"],
    ["Example Patio", "Take us off the list for Saturday. We shut down the patio for a private event."],
    ["Example Thanks Dana", "Thanks,\nDana\nPlease take us off your list"],
    ["Example Dont Think", "I don't think you should take us off the list"]
  ];
  for (const [name, text] of phrases) {
    const held = await heldPitch(ctx, name);
    const logged = await controller.log({ recipientId: held.recipient.id, channel: "phone", text }, ctx.member, req, artistId);
    assert.equal(logged.reading.optOut, false, text);
    assert.notEqual(logged.reading.intent, "interested", text);
    assert.notEqual(logged.reading.intent, "decline", text);
    assert.equal(await client.bookingOptOut.count({ where: { artistId, kind: "email", value: held.email } }), 0, text);
    assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: held.opportunity.id } })).stage, "hold", text);
  }
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "logging sends nothing");
});

test("a logged soft pass or show change keeps the current hold and explains what to review", async () => {
  const ctx = await band("review-hold");
  const { artistId } = ctx;
  for (const [name, text, intent, action] of [
    ["Example Hall Pass", "We're passing this time.", "decline", /review any existing booking/],
    ["Example Hall Move", "We have to cancel your March 19 show.", "unknown", /Review the booking/]
  ]) {
    const held = await heldPitch(ctx, name);
    const result = await controller.log({ recipientId: held.recipient.id, channel: "phone", text, intent }, ctx.member, req, artistId);
    const row = await client.bookingReply.findUniqueOrThrow({ where: { id: result.reply.id } });
    assert.match(row.recommendedNextAction, action);
    assert.equal(row.proposedDate, null);
    assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: held.opportunity.id } })).stage, "hold");
  }
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0);
});
