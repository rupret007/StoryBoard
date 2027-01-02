import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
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
const [prismaMod, auditMod, approvalsMod, triageMod, mailboxMod, mockMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/reply-triage.service.js"),
  load("booking-agent/simulated-mailbox.js"),
  load("integrations/adapters/mock/mock-adapters.js")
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

async function band(label) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Stalemate", slug: `example-triage-${label}-${suffix}` } });
  created.artists.push(artist.id);
  const operator = await client.operator.create({ data: { email: `owner-${suffix}@example.com` } });
  created.operators.push(operator.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: operator.id, role: "owner" } });
  // The simulated mailbox stands in for Gmail: it records drafts and rejects any real provider call.
  const mailbox = new mailboxMod.SimulatedMailbox();
  const registry = { resolveForArtist: async () => ({ ...mockMod.mockAdapters, gmailSimulation: true, gmail: mailbox }), artistHasGoogleConnection: async () => false };
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const triage = new triageMod.ReplyTriageService(prisma, approvals, registry);
  const campaign = await client.bookingCampaign.create({
    data: { artistId: artist.id, name: "Example spring run", status: "active", subjectTemplate: "Booking — {{artistName}}", bodyTemplate: "Hi" }
  });
  return { artist, operator, mailbox, approvals, triage, campaign };
}

/** A venue that got a pitch and wrote back, stored the way reply sync stores it. */
async function campaignReply(ctx, name, { intent = null, processingStatus = "unread", hoursAgo = 1, proposedDate = null } = {}) {
  const artistId = ctx.artist.id;
  const contact = await client.contact.create({ data: { artistId, fullName: `${name} Booker`, email: `${name.toLowerCase().replace(/\W+/g, "-")}@example.com` } });
  const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id } });
  const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: ctx.campaign.id, prospectId: prospect.id, contactId: contact.id, status: "replied" } });
  return client.bookingReply.create({
    data: {
      artistId, recipientId: recipient.id, providerMessageId: `example-${randomUUID()}`, providerThreadId: `example-thread-${recipient.id}`,
      fromEmail: contact.email, subject: "Re: Booking — Stalemate", snippet: `${name} wrote back`, receivedAt: new Date(Date.now() - hoursAgo * 3_600_000),
      intent, processingStatus, proposedDate
    }
  });
}

async function agentReply(ctx, name, classification, status = "new", hoursAgo = 1) {
  const artistId = ctx.artist.id;
  const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name, city: "Example City" } });
  const action = await client.bookingAgentAction.create({
    data: { artistId, kind: "first_pitch", prospectId: prospect.id, targetEmail: "booker@example.com", venueKey: `example-${prospect.id}`, status: "sent",
      decision: "request_approval", reasons: [], subject: "Booking — Stalemate", body: "Hi", idempotencyKey: `example-${prospect.id}` }
  });
  return client.bookingAgentReply.create({
    data: { artistId, actionId: action.id, providerMessageId: `example-${randomUUID()}`, threadId: `example-agent-thread-${prospect.id}`, fromEmail: "booker@example.com",
      subject: "Re: Booking — Stalemate", snippet: `${name} wrote back`, receivedAt: new Date(Date.now() - hoursAgo * 3_600_000), classification, confidence: 0.9,
      extractedDates: [], status, escalated: status === "escalated" }
  });
}

test("both reply sources land in one queue, ordered by what needs a person most", async () => {
  const ctx = await band("a");
  const other = await band("b");
  const question = await campaignReply(ctx, "Example Hall", { intent: "needs_info", hoursAgo: 30 });
  const offer = await campaignReply(ctx, "Example Club", { intent: "offer", hoursAgo: 2 });
  const unclear = await campaignReply(ctx, "Example Room", { hoursAgo: 50 });
  await campaignReply(ctx, "Example Bar", { intent: "out_of_office" });
  await campaignReply(ctx, "Example Lounge", { intent: "interested", processingStatus: "reviewed" });
  const yes = await agentReply(ctx, "Example Theater", "yes", "escalated", 3);
  const optOut = await agentReply(ctx, "Example Cellar", "opt_out", "opted_out");
  const asked = await agentReply(ctx, "Example Patio", "needs_info", "approval_requested");
  await campaignReply(other, "Other Band Venue", { intent: "offer" });

  const queue = await ctx.triage.queue(ctx.artist.id);
  assert.deepEqual(queue.needsYou.map((item) => [item.source, item.id, item.category]), [
    ["agent", yes.id, "yes"],
    ["campaign", offer.id, "offer"],
    ["campaign", question.id, "needs_info"],
    ["campaign", unclear.id, "unknown"]
  ]);
  assert.deepEqual(queue.waiting.map((item) => item.id), [asked.id]);
  assert.equal(queue.handledCount, 3, "out of office, reviewed and opted out are handled");
  assert.equal(queue.hiddenCount, 0);
  assert.equal(queue.mailbox.mode, "mock", "the simulated mailbox is labeled, never passed off as Gmail");
  const byId = new Map(queue.needsYou.map((item) => [item.id, item]));
  assert.equal(byId.get(yes.id).from, "Example Theater");
  assert.equal(byId.get(yes.id).canPrepareReply, false, "agent replies are answered on the booking agent page");
  assert.equal(byId.get(yes.id).href, "/booking-agent?tab=replies");
  assert.equal(byId.get(offer.id).canPrepareReply, true);
  assert.deepEqual([byId.get(unclear.id).route, byId.get(unclear.id).canPrepareReply], ["owner", false], "an unclear reply gets no suggested answer");
  assert.equal(byId.get(offer.id).href, `/booking-inbox#reply-${offer.id}`);
  assert.ok(!queue.needsYou.some((item) => item.id === optOut.id));
  for (const item of queue.needsYou) assert.deepEqual(bookingCopyLintViolations(item.nextStep), []);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("an answer is prepared as one Gmail-draft approval in the thread and nothing is sent", async () => {
  const ctx = await band("c");
  const other = await band("d");
  const reply = await campaignReply(ctx, "Example Hall", { intent: "interested" });
  const artistId = ctx.artist.id;

  const prepared = await ctx.triage.prepareReply(artistId, reply.id, {}, ctx.operator.email, ctx.operator.id);
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: prepared.approval.id } });
  assert.equal(approval.status, "pending", "a person still approves it");
  assert.equal(approval.actionType, "outbound_email_batch", "answers are Gmail drafts, never direct sends");
  assert.equal(approval.executionAttemptedAt, null);
  assert.equal(approval.payload.bookingReplyId, reply.id);
  const message = approval.payload.drafts[0].message;
  assert.equal(message.to, "example-hall@example.com");
  assert.equal(message.threadId, reply.providerThreadId);
  assert.equal(message.subject, "Re: Booking — Stalemate");
  assert.match(message.body, /^Hi Example Hall Booker,/);
  assert.deepEqual(bookingCopyLintViolations(message.body), []);
  assert.deepEqual(ctx.mailbox.messagesFor("example-hall@example.com"), [], "preparing never touches the mailbox");
  assert.equal(await client.auditEvent.count({ where: { artistId, aggregateId: reply.id, action: "booking_reply.answer_prepared" } }), 1);

  let queue = await ctx.triage.queue(artistId);
  assert.deepEqual(queue.waiting.map((item) => item.id), [reply.id]);
  assert.equal(queue.needsYou.length, 0);
  await assert.rejects(
    () => ctx.triage.prepareReply(artistId, reply.id, {}, ctx.operator.email, ctx.operator.id),
    (error) => error?.getStatus?.() === 409, "one open answer per reply"
  );
  await assert.rejects(
    () => other.triage.prepareReply(other.artist.id, reply.id, {}, other.operator.email, other.operator.id),
    (error) => error?.getStatus?.() === 404, "another band cannot answer this band's reply"
  );

  await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.operator.email, ctx.operator.id);
  const executed = await afterReview(ctx.approvals).executeApproved(artistId, approval.id, ctx.operator.email, { actorOperatorId: ctx.operator.id });
  assert.equal(executed.status, "executed");
  const outbound = ctx.mailbox.messagesFor("example-hall@example.com");
  assert.deepEqual(outbound.map((item) => [item.kind, item.threadId]), [["draft", reply.providerThreadId]], "a draft in the venue's thread, not a send");
  assert.equal(ctx.mailbox.realProviderCalls, 0);

  queue = await ctx.triage.queue(artistId);
  assert.equal(queue.handledCount, 0, "saving a draft does not answer the venue");
  assert.equal(queue.waiting.length, 0, "the approval itself is finished");
  assert.deepEqual(queue.needsYou.map(item => [item.id, item.canPrepareReply]), [[reply.id, false]]);
  assert.match(queue.needsYou[0].nextStep, /draft/i);
  assert.match(queue.needsYou[0].nextStep, /test|simulated/i);
  await assert.rejects(
    () => ctx.triage.prepareReply(artistId, reply.id, {}, ctx.operator.email, ctx.operator.id),
    (error) => error?.getStatus?.() === 409 && /draft/i.test(error.message)
  );
});

test("a written answer is used as-is; replies with nothing to answer are refused", async () => {
  const ctx = await band("e");
  const artistId = ctx.artist.id;
  const question = await campaignReply(ctx, "Example Hall", { intent: "needs_info" });
  const written = await ctx.triage.prepareReply(artistId, question.id, { subject: "Re: Live video", body: "Here is a live clip: https://example.com/clip" }, ctx.operator.email, ctx.operator.id);
  assert.deepEqual(written.preview, { subject: "Re: Live video", body: "Here is a live clip: https://example.com/clip" });
  const away = await campaignReply(ctx, "Example Bar", { intent: "out_of_office" });
  await assert.rejects(() => ctx.triage.prepareReply(artistId, away.id, {}, ctx.operator.email, ctx.operator.id), (error) => error?.getStatus?.() === 400);
  const reviewed = await campaignReply(ctx, "Example Room", { intent: "interested", processingStatus: "reviewed" });
  await assert.rejects(() => ctx.triage.prepareReply(artistId, reviewed.id, {}, ctx.operator.email, ctx.operator.id), (error) => error?.getStatus?.() === 400);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
});

test("a low-confidence or contradicted read goes to the owner: no suggested answer, and prepare needs a written one", async () => {
  const ctx = await band("route");
  const artistId = ctx.artist.id;
  const unsure = await campaignReply(ctx, "Example Unsure Hall", { intent: "offer" });
  await client.bookingReply.update({ where: { id: unsure.id }, data: { confidence: 0.42, analysisMode: "openai" } });
  const contradicted = await campaignReply(ctx, "Example Mixed Room", { intent: "interested" });
  await client.bookingReply.update({ where: { id: contradicted.id }, data: { confidence: 0.95, analysisMode: "openai", snippet: "Thanks, but we'll pass this time." } });
  const sure = await campaignReply(ctx, "Example Sure Club", { intent: "needs_info" });
  await client.bookingReply.update({ where: { id: sure.id }, data: { confidence: 0.9, analysisMode: "openai", snippet: "What is your draw?" } });
  const lowAgent = await agentReply(ctx, "Example Agent Bar", "counter_offer");
  await client.bookingAgentReply.update({ where: { id: lowAgent.id }, data: { confidence: 0.3 } });

  const queue = await ctx.triage.queue(artistId);
  const byId = new Map(queue.needsYou.map((item) => [item.id, item]));
  const a = byId.get(unsure.id);
  assert.deepEqual([a.route, a.intent, a.confidence, a.canPrepareReply], ["owner", "counter", 0.42, false]);
  assert.match(a.nextStep, /Read as a counter or offer at 42% confidence\..*Read it yourself and decide\./);
  const b = byId.get(contradicted.id);
  assert.deepEqual([b.route, b.confidence], ["owner", 0.4]);
  assert.match(b.routeReasons.join(" "), /The wording reads more like a no/);
  const c = byId.get(sure.id);
  assert.deepEqual([c.route, c.intent, c.canPrepareReply], ["suggest", "question", true]);
  assert.equal(c.nextStep, "Send what they asked for.");
  assert.equal(byId.get(lowAgent.id).route, "owner");
  for (const item of queue.needsYou) assert.deepEqual(bookingCopyLintViolations(item.nextStep), []);

  await assert.rejects(
    ctx.triage.prepareReply(artistId, unsure.id, {}, "owner@example.com", ctx.operator.id),
    (error) => error?.getStatus?.() === 400 && /Not sure enough to suggest an answer\..*Write your answer/.test(error.message)
  );
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "no guessed answer was prepared");
  const written = await ctx.triage.prepareReply(artistId, unsure.id, { subject: "Re: Booking — Stalemate", body: "Hi, thanks for the offer. Can you tell me more about the night?\n\nThanks,\nJeff" }, "owner@example.com", ctx.operator.id);
  assert.ok(written);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1, "a person's own answer still only waits for approval");
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("unclear and contradicted replies go to the owner, and the server refuses to prepare a suggested answer for them", async () => {
  const ctx = await band("unclear");
  const artistId = ctx.artist.id;
  const unclear = await campaignReply(ctx, "Example Unclear Hall");
  // Analysis stored a suggested answer; it must still not be used for an unclear reply.
  await client.bookingReply.update({ where: { id: unclear.id }, data: { intent: "unknown", confidence: 0.9, analysisMode: "openai", suggestedReplySubject: "Re: Booking", suggestedReplyBody: "Hi, we would love to play. Thanks, Jeff" } });
  const passQuestion = await campaignReply(ctx, "Example Pass Room", { intent: "needs_info" });
  await client.bookingReply.update({ where: { id: passQuestion.id }, data: { confidence: 0.9, analysisMode: "openai", snippet: "Thanks, but we'll pass." } });
  const offerNo = await campaignReply(ctx, "Example Offer Club", { intent: "decline" });
  await client.bookingReply.update({ where: { id: offerNo.id }, data: { confidence: 0.9, analysisMode: "openai", snippet: "We can offer $400." } });

  const queue = await ctx.triage.queue(artistId);
  const byId = new Map(queue.needsYou.map((item) => [item.id, item]));
  for (const id of [unclear.id, passQuestion.id, offerNo.id]) {
    const item = byId.get(id);
    assert.deepEqual([item.route, item.canPrepareReply], ["owner", false], id);
    assert.match(item.nextStep, /^Not sure enough to suggest a step\./);
    assert.deepEqual(bookingCopyLintViolations(item.nextStep), []);
  }
  assert.match(byId.get(passQuestion.id).routeReasons.join(" "), /more like a no/);
  assert.match(byId.get(offerNo.id).routeReasons.join(" "), /more like a counter or offer/);

  for (const id of [unclear.id, passQuestion.id, offerNo.id]) {
    await assert.rejects(
      ctx.triage.prepareReply(artistId, id, {}, "owner@example.com", ctx.operator.id),
      (error) => error?.getStatus?.() === 400 && /Not sure enough to suggest an answer\..*Write your answer/.test(error.message),
      id
    );
  }
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "no suggested answer was prepared");
  const written = await ctx.triage.prepareReply(artistId, unclear.id, { subject: "Re: Booking — Stalemate", body: "Hi, thanks for writing. Could you say a bit more about what you have in mind?\n\nThanks,\nJeff" }, "owner@example.com", ctx.operator.id);
  assert.ok(written);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1, "a person's own answer only waits for approval");
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("both inbox entry points share one lock and cannot duplicate a pending or simulated draft", async () => {
  const ctx = await band("race");
  const { BookingRepliesService } = await load("booking/booking-replies.service.js");
  const inbox = new BookingRepliesService(prisma, {}, {}, audit, ctx.approvals);
  const reply = await campaignReply(ctx, "Race Room", { intent: "interested" });
  const artistId = ctx.artist.id;
  const input = { subject: "Re: March", body: "Hi Casey, could we open on March 12?\n\nThanks,\nJeff" };
  const args = [artistId, reply.id, input, ctx.operator.email, ctx.operator.id];
  const results = await Promise.allSettled([ctx.triage.prepareReply(...args), inbox.prepareApproval(...args)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.getStatus(), 409);
  const [approval] = await client.approvalRequest.findMany({ where: { artistId } });
  await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.operator.email, ctx.operator.id);
  await afterReview(ctx.approvals).executeApproved(artistId, approval.id, ctx.operator.email, { actorOperatorId: ctx.operator.id });
  await assert.rejects(inbox.prepareApproval(...args), /draft/i);
  await assert.rejects(ctx.triage.prepareReply(...args), /draft/i);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("an external answer is explicit, reversible, scoped to one message and guarded against stale or read-only changes", async () => {
  const ctx = await band("report");
  const { BookingRepliesService } = await load("booking/booking-replies.service.js");
  const inbox = new BookingRepliesService(prisma, {}, {}, audit, ctx.approvals);
  const r = await campaignReply(ctx, "First Hall", { intent: "needs_info" });
  const artistId = ctx.artist.id;
  const [first] = await inbox.list(artistId);
  assert.equal(first.answer.state, "none");
  assert.equal(first.answerRecord, undefined);
  assert.equal((await inbox.get(artistId, r.id)).answerRecord, undefined);
  const submit = (version, action = "answer") => inbox.recordAnswer(artistId, r.id,
    { version, action, ...(action === "undo" ? {} : { channel: "text" }) }, ctx.operator.email, ctx.operator.id);
  const version = first.answer.version;
  const changeRole = role => client.artistMembership.updateMany({ where: { artistId, operatorId: ctx.operator.id }, data: { role } });
  await changeRole("viewer");
  await assert.rejects(submit(version), e => e.getStatus() === 403);
  await changeRole("member");
  await submit(version);
  await assert.rejects(submit(version), e => e.getStatus() === 409);
  const [marked] = await inbox.list(artistId);
  assert.equal(marked.answer.last.channel, "text");
  assert.equal(marked.answer.state, "answered");
  assert.equal((await ctx.triage.queue(artistId)).handledCount, 1);
  await submit(marked.answer.version, "undo");
  await assert.rejects(submit(version), e => e.getStatus() === 409);
  assert.equal((await ctx.triage.queue(artistId)).needsYou[0].id, r.id);
  const [before] = await inbox.list(artistId);
  await client.bookingReply.create({ data: {
    artistId, providerMessageId: randomUUID(), providerThreadId: r.providerThreadId, recipientId: r.recipientId,
    receivedAt: new Date(), fromEmail: r.fromEmail, intent: "needs_info"
  } });
  await assert.rejects(submit(before.answer.version), e => e.getStatus() === 409);
  const latest = await inbox.list(artistId);
  assert.equal(latest[0].answer.report, "answer");
  assert.equal(latest[1].answer.report, null);
  assert.equal(latest[1].answer.state, "newer");
  await assert.rejects(ctx.triage.prepareReply(artistId, r.id, {}, ctx.operator.email, ctx.operator.id), /conversation changed/);
  const auditRows = await client.auditEvent.findMany({ where: { artistId, aggregateId: r.id } });
  assert.deepEqual(auditRows.map(row => row.action).sort(), ["booking_reply.answer_reported", "booking_reply.report_corrected"]);
  assert.doesNotMatch(JSON.stringify(auditRows.map(row => row.metadata)), /@|First Hall/);
  assert.equal(ctx.mailbox.outbound.size, 0);
});

test("a reply with another band's recipient cannot be reported or used to prepare a draft", async () => {
  const a = await band("scope-a");
  const b = await band("scope-b");
  const foreign = await campaignReply(b, "Private Hall", { intent: "interested" });
  const { BookingRepliesService } = await load("booking/booking-replies.service.js");
  const inbox = new BookingRepliesService(prisma, {}, {}, audit, a.approvals);
  const row = await client.bookingReply.create({ data: {
    artistId: a.artist.id, recipientId: foreign.recipientId, providerMessageId: randomUUID(), providerThreadId: randomUUID(),
    fromEmail: "test@example.test", intent: "interested", receivedAt: new Date()
  } });
  const args = [a.artist.id, row.id];
  assert.deepEqual(await inbox.list(a.artist.id), []);
  assert.deepEqual(await a.triage.items(a.artist.id), []);
  await assert.rejects(inbox.get(...args), e => e.getStatus() === 404);
  await assert.rejects(inbox.recordAnswer(...args, { action: "answer", channel: "text", version: "a".repeat(64) },
    a.operator.email, a.operator.id), e => e.getStatus() === 404);
  await assert.rejects(a.triage.prepareReply(...args, {}, a.operator.email, a.operator.id), e => e.getStatus() === 404);
  assert.equal(await client.approvalRequest.count({ where: { artistId: a.artist.id } }), 0);
  assert.equal(await client.auditEvent.count({ where: { artistId: a.artist.id, aggregateId: row.id } }), 0);
});

test("report limits separate actors and bands, and telemetry never includes the conversation or changes the result", async () => {
  const { BookingRepliesController } = await load("booking/booking-replies.controller.js");
  const events = [];
  let count = 0;
  const controller = new BookingRepliesController(
    { async recordAnswer() { count++; return { recorded: true }; } },
    { async resolveArtistId(_op, _session, h) { return h; } },
    { async assertCanMutateWorkflow() {} },
    { captureFor(_actor, _band, event, props) { events.push([event, props]); throw new Error("telemetry failed"); } }
  );
  const report = (band, id) => controller.reportAnswer("private-reply", { version: "v".repeat(64), action: "answer", channel: "phone" },
    { id, email: "private@example.test" }, {}, band);
  try {
    for (let i = 0; i < 60; i++) assert.equal((await report("a", "one")).recorded, true);
    await assert.rejects(report("a", "one"), e => e.getStatus() === 429);
    await report("b", "one");
    await report("a", "two");
    assert.equal(count, 62);
    assert.deepEqual(events.slice(0, 2), [["booking_answer_started", {}], ["booking_answer_outcome", { outcome: "recorded" }]]);
    assert.doesNotMatch(JSON.stringify(events), /private|phone|vvvv|@/);
  } finally { controller.onModuleDestroy(); }
});

for (const operation of ["patch", "analyze", "stale undo", "stale draft"]) {
  test("answer report review: " + operation, async () => {
    const ctx = await band("review");
    const artistId = ctx.artist.id;
    const reply = await campaignReply(ctx, "Sample Room", { intent: "needs_info" });
    const { BookingRepliesService } = await load("booking/booking-replies.service.js");
    const inbox = new BookingRepliesService(prisma, { get: () => false }, {
      resolveForArtist: async () => ({ gmail: { getTrackedThread: async () => [{
        messageId: reply.providerMessageId, threadId: reply.providerThreadId, fromEmail: reply.fromEmail,
        subject: reply.subject, bodyText: "Can you send a video?", receivedAt: reply.receivedAt.toISOString()
      }] } })
    }, audit, ctx.approvals);
    const actor = [ctx.operator.email, ctx.operator.id];
    const target = [artistId, reply.id];
    const view = async () => (await inbox.list(artistId))[0].answer;
    let approval;
    if (operation === "stale draft") {
      approval = (await ctx.triage.prepareReply(...target, { subject: "Re: Friday", body: "Hi Casey, can we open on March 12?\n\nThanks,\nJeff" }, ...actor)).approval;
      await afterReview(ctx.approvals).approve(artistId, approval.id, ...actor);
    } else {
      await inbox.recordAnswer(...target, { version: (await view()).version, action: "answer", channel: "phone" }, ...actor);
    }
    if (operation === "patch") {
      const row = await inbox.patch(...target, { processingStatus: "reviewed" }, ...actor);
      assert.equal("answerRecord" in row, false);
      return;
    }
    if (operation === "analyze") {
      await client.artistBookingReplySettings.create({ data: { artistId, aiAnalysisEnabled: true } });
      const row = await inbox.analyze(...target, ...actor);
      assert.equal("answerRecord" in row, false);
      return;
    }
    const version = (await view()).version;
    await client.bookingReply.create({ data: {
      artistId, providerMessageId: randomUUID(), providerThreadId: reply.providerThreadId, recipientId: reply.recipientId,
      receivedAt: new Date(), fromEmail: reply.fromEmail, intent: "needs_info"
    } });
    if (approval) {
      for (const dryRun of [true, false]) {
        await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, approval.id, ctx.operator.email,
          { actorOperatorId: ctx.operator.id, dryRun }), /conversation changed/);
      }
      const row = await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
      assert.equal(row.executionAttemptedAt, null);
      assert.equal(ctx.mailbox.outbound.size, 0);
    } else {
      await assert.rejects(inbox.recordAnswer(...target, { version, action: "undo" }, ...actor), e => e.getStatus() === 409);
      const rows = await inbox.list(artistId);
      assert.equal(rows[0].answer.report, "answer");
      assert.equal(rows[1].answer.last.channel, "phone");
      assert.equal(rows[1].answer.canUndo, false);
    }
  });
}
