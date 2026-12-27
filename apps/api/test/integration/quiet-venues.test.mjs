import { reviewed as afterReview } from "../helpers/approval-review.mjs";
import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bookingCopyLintViolations, lintReplyVoice } from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, approvalsMod, quietMod, voiceMod, mailboxMod, mockMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/quiet-venues.service.js"),
  load("booking/reply-voice.service.js"),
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

const DAY = 86_400_000;
const now = new Date();
const daysAgo = (days) => new Date(now.getTime() - days * DAY);

async function band(label, { voice = true } = {}) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Stalemate", slug: `example-quiet-${label}-${suffix}` } });
  created.artists.push(artist.id);
  const owner = await client.operator.create({ data: { email: `${randomUUID().slice(0, 8)}@example.com`, name: "Jeff Example" } });
  created.operators.push(owner.id);
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: owner.id, role: "owner" } });
  const mailbox = new mailboxMod.SimulatedMailbox();
  const registry = { resolveForArtist: async () => ({ ...mockMod.mockAdapters, gmailSimulation: true, gmail: mailbox }), artistHasGoogleConnection: async () => false };
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const quiet = new quietMod.QuietVenuesService(prisma, approvals);
  const actor = { actorLabel: owner.email, actorOperatorId: owner.id };
  if (voice) await new voiceMod.ReplyVoiceService(prisma, audit).save(artist.id, { signerOperatorId: owner.id, signerName: "Jeff", signOff: "Thanks", tone: "casual" }, actor);
  const campaign = await client.bookingCampaign.create({
    data: { artistId: artist.id, name: "Example run", status: "active", subjectTemplate: "Booking", bodyTemplate: "Hi" }
  });
  return { artist, owner, mailbox, registry, approvals, quiet, actor, campaign };
}

const { answerSelect, answerEvidence, saveReport } = await load("booking/reply-evidence.js");

async function record(ctx, reply, at, action = "answer") {
  const artistId = ctx.artist.id;
  const row = await client.bookingReply.findFirstOrThrow({ where: { artistId, id: reply.id }, select: answerSelect });
  const { view } = (await answerEvidence(client, artistId, [row])).get(row.id);
  return client.$transaction(tx => saveReport(tx, artistId, row.id,
    { version: view.version, action, ...(action === "undo" ? {} : { channel: "phone" }) },
    ctx.owner.email, ctx.owner.id, at));
}

/** The member reports an answer unless answeredDaysAgo is null. No provider confirmation is implied. */
async function thread(ctx, name, { stage = "conversation", wroteDaysAgo = 12, answeredDaysAgo = 9, threadId } = {}) {
  const artistId = ctx.artist.id;
  const venue = await client.venue.create({ data: { artistId, name, city: "Example City" } });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, venueId: venue.id, title: `${name} show`, stage } });
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  const contact = await client.contact.create({ data: { artistId, fullName: "Casey Booker", email: `${slug}@example.com` } });
  const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id, venueId: venue.id } });
  const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: ctx.campaign.id, prospectId: prospect.id, contactId: contact.id, status: "replied", opportunityId: opportunity.id } });
  const reply = await client.bookingReply.create({
    data: {
      artistId, recipientId: recipient.id, providerMessageId: `example-${randomUUID()}`, providerThreadId: threadId ?? `example-thread-${recipient.id}`,
      fromEmail: contact.email, subject: "Re: Friday nights", snippet: "Sounds good, send dates", receivedAt: daysAgo(wroteDaysAgo),
      intent: "interested", processingStatus: "unread", opportunityId: opportunity.id
    }
  });
  if (answeredDaysAgo !== null) await record(ctx, reply, daysAgo(answeredDaysAgo));
  return { venue, opportunity, contact, reply };
}

test("saving a reply draft never starts the quiet clock or enables a follow-up", async () => {
  const ctx = await band("unsent");
  const artistId = ctx.artist.id;
  const { opportunity, reply, contact } = await thread(ctx, "Example Studio", { answeredDaysAgo: null });
  const { ReplyTriageService } = await load("booking/reply-triage.service.js");
  const triage = new ReplyTriageService(prisma, ctx.approvals, ctx.registry);
  const { approval } = await triage.prepareReply(artistId, reply.id, {
    subject: "Re: Friday nights", body: "Hi Casey, would March 12 work for you?\n\nThanks,\nJeff"
  }, ctx.owner.email, ctx.owner.id);
  const later = new Date(now.getTime() + 9 * DAY);
  assert.deepEqual((await ctx.quiet.list(artistId, later)).quiet, []);
  await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.owner.email, ctx.owner.id);
  const result = await afterReview(ctx.approvals).executeApproved(artistId, approval.id, ctx.owner.email, { actorOperatorId: ctx.owner.id });
  assert.equal(result.status, "executed");
  assert.deepEqual(ctx.mailbox.messagesFor(contact.email).map(item => [item.kind, item.threadId]), [["draft", reply.providerThreadId]]);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
  assert.deepEqual((await ctx.quiet.list(artistId, later)).quiet, [], "the band still owes the venue an answer");
  await assert.rejects(ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, later),
    error => [400, 409].includes(error?.getStatus?.()));
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);
});

test("only venues that went quiet after our answer are listed, with no addresses", async () => {
  const ctx = await band("list");
  const other = await band("list-other");
  const artistId = ctx.artist.id;
  const quiet = await thread(ctx, "Example Hall", { answeredDaysAgo: 9 });
  const offer = await thread(ctx, "Example Room", { stage: "offer", wroteDaysAgo: 8, answeredDaysAgo: 5 });
  await thread(ctx, "Example Soon", { answeredDaysAgo: 3 });
  await thread(ctx, "Example Owed", { answeredDaysAgo: null });
  await thread(ctx, "Example Hold", { stage: "hold" });
  const blocked = await thread(ctx, "Example Blocked");
  await client.venue.update({ where: { id: blocked.venue.id }, data: { doNotContact: true } });
  await thread(other, "Example Elsewhere");

  const view = await ctx.quiet.list(artistId, now);
  assert.equal(view.voice, "member");
  assert.equal(view.waiting, 0);
  assert.deepEqual(view.quiet.map((row) => [row.opportunityId, row.stage, row.daysQuiet, row.step]), [
    [quiet.opportunity.id, "conversation", 9, 1],
    [offer.opportunity.id, "offer", 5, 1]
  ]);
  const json = JSON.stringify(view);
  assert.doesNotMatch(json, /@|example-thread/, "no addresses or thread ids in the list");
  assert.deepEqual((await other.quiet.list(other.artist.id, now)).quiet.map((row) => row.venueName), ["Example Elsewhere"]);
});

test("preparing makes one pending Gmail draft in the member's voice, on the same thread, and nothing is sent", async () => {
  const ctx = await band("prep");
  const artistId = ctx.artist.id;
  const { opportunity, reply, contact } = await thread(ctx, "Example Hall");
  const prepared = await ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now);
  assert.equal(prepared.step, 1);
  assert.deepEqual(lintReplyVoice(prepared.preview.body), []);
  assert.deepEqual(bookingCopyLintViolations(prepared.preview.body), []);
  assert.match(prepared.preview.body, /^(Hey|Hi) Casey,|^Casey,/);
  assert.match(prepared.preview.body, /Thanks,\nJeff$/);
  assert.equal(prepared.preview.subject, "Re: Friday nights");
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: prepared.approval.id } });
  assert.equal(approval.status, "pending", "approve-each");
  assert.equal(approval.actionType, "outbound_email_batch");
  assert.equal(approval.sourceKey, `quiet-nudge:${opportunity.id}:1`);
  assert.equal(approval.opportunityId, opportunity.id);
  assert.equal(approval.payload.bookingReplyId, undefined, "not an answer to a reply");
  assert.equal(approval.payload.quietNudgeFor, opportunity.id);
  assert.deepEqual(approval.payload.drafts.map((draft) => draft.message), [{ to: contact.email, subject: "Re: Friday nights", body: prepared.preview.body, threadId: reply.providerThreadId }]);
  assert.equal(ctx.mailbox.outbound.size, 0, "nothing reached the mailbox");
  const auditRow = await client.auditEvent.findFirstOrThrow({ where: { artistId, action: "booking.quiet_nudge_prepared" } });
  assert.doesNotMatch(JSON.stringify(auditRow.metadata), /@|Casey|Jeff/, "audit keeps counts only");

  await assert.rejects(ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now), (error) => error?.getStatus?.() === 409 && /already waiting/.test(error.message));
  const view = await ctx.quiet.list(artistId, now);
  assert.equal(view.quiet.length, 0);
  assert.equal(view.waiting, 1);

  // Rejected: the venue is quiet again and a fresh attempt gets its own key.
  await client.approvalRequest.update({ where: { id: approval.id }, data: { status: "rejected" } });
  const again = await ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: again.approval.id } })).sourceKey, `quiet-nudge:${opportunity.id}:2`);
  assert.equal(again.step, 1, "still the first follow-up the venue would see");
});

test("after two sent follow-ups the band decides by hand, and the second waits its own window", async () => {
  const ctx = await band("cap");
  const artistId = ctx.artist.id;
  const { opportunity, reply } = await thread(ctx, "Example Hall", { wroteDaysAgo: 30, answeredDaysAgo: 25 });
  const first = await ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now);
  const run = async id => {
    await afterReview(ctx.approvals).approve(artistId, id, ctx.owner.email, ctx.owner.id);
    const draft = await afterReview(ctx.approvals).executeApproved(artistId, id, ctx.owner.email, { actorOperatorId: ctx.owner.id });
    assert.equal(draft.status, "executed");
  };
  await run(first.approval.id);
  assert.equal((await ctx.quiet.list(artistId, daysAgo(-20))).quiet.length, 0, "an unconfirmed draft never advances the step");
  await record(ctx, reply, daysAgo(8), "follow_up");
  await assert.rejects(ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, daysAgo(5)), /too soon/);
  const second = await ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now);
  assert.equal(second.step, 2);
  assert.match(second.preview.body, /[Ll]ast/);
  await run(second.approval.id);
  await record(ctx, reply, daysAgo(-1), "follow_up");
  await assert.rejects(ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, daysAgo(-15)), /most follow-ups/);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
  assert.equal((await ctx.quiet.list(artistId, now)).quiet.length, 0);
});

test("refusals: no voice, do not contact, opt-out, venue wrote last, another band, machine wording", async () => {
  const silent = await band("novoice", { voice: false });
  const a = await thread(silent, "Example Hall");
  assert.equal((await silent.quiet.list(silent.artist.id, now)).voice, "not_set");
  await assert.rejects(silent.quiet.prepare(silent.artist.id, a.opportunity.id, {}, silent.actor, now), (error) => error?.getStatus?.() === 400 && /Set who signs replies first/.test(error.message));

  const ctx = await band("refuse");
  const other = await band("refuse-other");
  const artistId = ctx.artist.id;
  const dnc = await thread(ctx, "Example Blocked");
  await client.venue.update({ where: { id: dnc.venue.id }, data: { doNotContact: true } });
  await assert.rejects(ctx.quiet.prepare(artistId, dnc.opportunity.id, {}, ctx.actor, now), (error) => error?.getStatus?.() === 400 && /do not contact/.test(error.message));

  const opted = await thread(ctx, "Example Opted");
  await client.bookingOptOut.create({ data: { artistId, kind: "email", value: opted.contact.email, source: "manual" } });
  await assert.rejects(ctx.quiet.prepare(artistId, opted.opportunity.id, {}, ctx.actor, now), (error) => error?.getStatus?.() === 400 && /opted out/.test(error.message));

  const owed = await thread(ctx, "Example Owed");
  await client.bookingReply.create({ data: {
    artistId, recipientId: owed.reply.recipientId, opportunityId: owed.opportunity.id, providerMessageId: randomUUID(),
    providerThreadId: owed.reply.providerThreadId, fromEmail: owed.contact.email, receivedAt: daysAgo(2)
  } });
  await assert.rejects(ctx.quiet.prepare(artistId, owed.opportunity.id, {}, ctx.actor, now), (error) => error?.getStatus?.() === 400 && /venue wrote last/.test(error.message));

  const fine = await thread(ctx, "Example Hall");
  await assert.rejects(other.quiet.prepare(other.artist.id, fine.opportunity.id, {}, other.actor, now), (error) => error?.getStatus?.() === 404);
  await assert.rejects(ctx.quiet.prepare(artistId, fine.opportunity.id, { subject: "Re: Friday", body: "Hi Casey,\n\nI hope this email finds you well — just circling back!\n\nThanks,\nJeff" }, ctx.actor, now),
    (error) => error?.getStatus?.() === 400 && /machine written/.test(error.message));
  assert.equal(await client.approvalRequest.count({ where: { artistId, sourceKey: { startsWith: "quiet-nudge:" } } }), 0, "nothing was prepared");

  const written = await ctx.quiet.prepare(artistId, fine.opportunity.id, { subject: "Re: Friday nights", body: "Hi Casey,\n\nAny word on March? We can be flexible.\n\nThanks,\nJeff" }, ctx.actor, now);
  assert.equal(written.preview.body, "Hi Casey,\n\nAny word on March? We can be flexible.\n\nThanks,\nJeff");
});

test("a logged thread (phone or text) drafts a fresh email instead of replying in a thread", async () => {
  const ctx = await band("logged");
  const { opportunity } = await thread(ctx, "Example Hall", { threadId: `logged:${randomUUID()}` });
  const prepared = await ctx.quiet.prepare(ctx.artist.id, opportunity.id, {}, ctx.actor, now);
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: prepared.approval.id } });
  assert.equal("threadId" in approval.payload.drafts[0].message, false);
});

test("quiet nudges stop when the original reply mailbox changes", async () => {
  const ctx = await band("sender");
  const artistId = ctx.artist.id;
  const { opportunity, reply } = await thread(ctx, "Example Sender Hall", { answeredDaysAgo: null });
  const { createHash } = await import("node:crypto");
  const mailboxId = (email) => createHash("sha256").update(email).digest("hex");
  const original = "original@example.test";
  const other = "other@example.test";
  const deliveryApproval = await client.approvalRequest.create({ data: {
    artistId, title: "Original pitch", status: "executed", actionType: "outbound_email_send_batch",
    payload: { executionResult: { gmailReplyTracking: { kind: "band", mailboxId: mailboxId(original) } } }
  } });
  const delivery = await client.bookingCampaignDelivery.create({ data: {
    artistId, approvalId: deliveryApproval.id, recipientId: reply.recipientId, status: "sent",
    providerThreadId: reply.providerThreadId, sentAt: daysAgo(15)
  } });
  await client.bookingReply.update({ where: { id: reply.id }, data: { deliveryId: delivery.id } });
  await record(ctx, reply, daysAgo(9));
  const connection = await client.integrationConnection.create({ data: {
    artistId, provider: "google", status: "active", accountLabel: other, scopes: []
  } });
  await assert.rejects(ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now), /original reply mailbox cannot be verified/);
  await client.integrationConnection.update({ where: { id: connection.id }, data: { accountLabel: original } });
  const prepared = await ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now);
  await afterReview(ctx.approvals).approve(artistId, prepared.approval.id, ctx.owner.email, ctx.owner.id);
  await client.bookingReply.create({ data: {
    artistId, recipientId: reply.recipientId, opportunityId: opportunity.id,
    providerMessageId: `logged-${randomUUID()}`, providerThreadId: `logged:${randomUUID()}`,
    fromEmail: reply.fromEmail, receivedAt: new Date(), analysisMode: "logged"
  } });
  ctx.registry.resolveForArtist = async () => ({
    ...mockMod.mockAdapters, gmailSimulation: true, gmail: ctx.mailbox, gmailReplyTracking: { kind: "band", mailboxId: mailboxId(other) }
  });
  await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, prepared.approval.id, ctx.owner.email, { actorOperatorId: ctx.owner.id }),
    /original reply mailbox cannot be verified/);
  assert.equal((await client.approvalRequest.findUniqueOrThrow({ where: { id: prepared.approval.id } })).executionAttemptedAt, null);
});

test("a reported answer can be corrected and a later inbound invalidates a pending nudge before execution", async () => {
  const ctx = await band("stale");
  const artistId = ctx.artist.id;
  for (const change of ["undo", "inbound", "contact", "booking"]) {
    const { reply, opportunity, contact } = await thread(ctx, "Example " + change);
    const { approval } = await ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now);
    await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.owner.email, ctx.owner.id);
    if (change === "undo") await record(ctx, reply, now, "undo");
    if (change === "inbound") await client.bookingReply.create({ data: {
      artistId, recipientId: reply.recipientId, opportunityId: opportunity.id,
      providerThreadId: reply.providerThreadId, providerMessageId: randomUUID(),
      fromEmail: reply.fromEmail, receivedAt: daysAgo(1)
    } });
    if (change === "contact") await client.contact.update({ where: { id: contact.id }, data: { email: "changed@example.test" } });
    if (change === "booking") await client.bookingOpportunity.update({ where: { id: opportunity.id }, data: { stage: "hold" } });
    for (const dryRun of [true, false]) {
      await assert.rejects(afterReview(ctx.approvals).executeApproved(artistId, approval.id, ctx.owner.email,
        { actorOperatorId: ctx.owner.id, dryRun }), /booking or answer changed/);
    }
    const row = await client.approvalRequest.findUniqueOrThrow({ where: { id: approval.id } });
    assert.equal(row.executionAttemptedAt, null, change);
  }
  assert.equal(ctx.mailbox.outbound.size, 0);
});

test("answer report review: an unrelated counter draft cannot block a reported answer", async () => {
  const ctx = await band("counter");
  const artistId = ctx.artist.id;
  const { opportunity } = await thread(ctx, "Example Room", { stage: "offer", answeredDaysAgo: 5 });
  await client.approvalRequest.create({ data: {
    artistId, title: "Counter", status: "executed", actionType: "outbound_email_batch", opportunityId: opportunity.id,
    payload: { dealCounterFor: "separate", drafts: [], executionResult: { gmailMode: "mock", drafts: [{ providerMode: "mock", draftId: "example" }] } }
  } });
  const list = await ctx.quiet.list(artistId, now);
  assert.equal(list.quiet.length, 1);
  assert.equal(list.quiet[0].daysQuiet, 5);
  assert.equal((await ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now)).step, 1);
});

test("reply claim: a subsequent deal counter on the same inbound does not count as a nudge", async () => {
  const ctx = await band("later");
  const artistId = ctx.artist.id;
  const { opportunity, reply } = await thread(ctx, "Example Room", { stage: "offer", answeredDaysAgo: 5 });
  await client.approvalRequest.create({ data: {
    artistId, title: "Counter", status: "executed", actionType: "outbound_email_batch", opportunityId: opportunity.id,
    payload: { dealCounterFor: "later", bookingReplyId: reply.id, drafts: [],
      executionResult: { gmailMode: "mock", drafts: [{ providerMode: "mock", draftId: "example" }] } }
  } });
  const list = await ctx.quiet.list(artistId, now);
  assert.equal(list.quiet.length, 1);
  assert.equal(list.quiet[0].daysQuiet, 5);
  const row = await client.bookingReply.findFirstOrThrow({ where: { artistId, id: reply.id }, select: answerSelect });
  assert.equal((await answerEvidence(client, artistId, [row])).get(reply.id).view.state, "answered");
  const { approval, step } = await ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now);
  assert.equal(step, 1);
  await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.owner.email, ctx.owner.id);
  await afterReview(ctx.approvals).executeApproved(artistId, approval.id, ctx.owner.email, { actorOperatorId: ctx.owner.id });
  await record(ctx, reply, new Date(), "follow_up");
  const next = await ctx.quiet.list(artistId, new Date(now.getTime() + 6 * DAY));
  assert.deepEqual(next.quiet.map(item => item.step), [2]);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

for (const mode of ["one", "two", "other thread", "other contact", "older", "pending"]) {
  test(`upgrade: reconcile pre-report quiet drafts for the exact question only · ${mode}`, async () => {
    const ctx = await band("upgrade");
    const artistId = ctx.artist.id;
    const { reply, opportunity } = await thread(ctx, "Example Room", { answeredDaysAgo: null });
    const view = async () => {
      const row = await client.bookingReply.findFirstOrThrow({ where: { id: reply.id, artistId }, select: answerSelect });
      return (await answerEvidence(client, artistId, [row])).get(reply.id).view;
    };
    for (let step = 1; step <= (mode === "two" ? 2 : 1); step++) {
      await client.approvalRequest.create({ data: {
        artistId, title: "Follow up", actionType: "outbound_email_batch", opportunityId: opportunity.id,
        status: mode === "pending" ? "pending" : "executed", sourceKey: `quiet-nudge:${opportunity.id}:${step}`,
        createdAt: mode === "older" ? daysAgo(16) : daysAgo(11 - step),
        payload: { quietNudgeFor: opportunity.id, step, drafts: [{ message: {
          to: mode === "other contact" ? "separate@example.test" : reply.fromEmail,
          threadId: mode === "other thread" ? "other" : reply.providerThreadId, subject: "Re: Friday", body: "Hi"
        } }], ...(mode === "pending" ? {} : { executionResult: { gmailMode: "mock",
          drafts: [{ providerMode: "mock", draftId: "example" + step }] } }) }
      } });
    }
    assert.equal((await view()).report, "answer");
    assert.equal((await ctx.quiet.list(artistId, now)).quiet.length, 0);
    await record(ctx, reply, daysAgo(9));
    if (mode === "older") {
      assert.equal((await view()).report, null);
      assert.equal((await ctx.quiet.list(artistId, now)).quiet.length, 1);
    } else if (mode === "one" || mode === "two") {
      for (let step = 1; step <= (mode === "two" ? 2 : 1); step++) {
        assert.equal((await view()).report, "follow_up");
        assert.equal((await ctx.quiet.list(artistId, now)).quiet.length, 0);
        await record(ctx, reply, daysAgo(9 - step), "follow_up");
      }
      assert.equal((await view()).report, null);
      const later = daysAgo(-10);
      assert.deepEqual((await ctx.quiet.list(artistId, later)).quiet.map(item => item.step), mode === "two" ? [] : [2]);
      await record(ctx, reply, now, "undo");
      assert.equal((await view()).report, "follow_up");
    } else {
      assert.equal((await view()).state, mode === "pending" ? "waiting" : "uncertain");
      assert.equal((await view()).report, null);
      assert.equal((await ctx.quiet.list(artistId, now)).quiet.length, 0);
    }
    assert.equal(ctx.mailbox.outbound.size, 0);
  });
}

test("upgrade: correcting the original answer after two draft steps does not strand either report", async () => {
  const ctx = await band("recover");
  const artistId = ctx.artist.id;
  const { opportunity, reply } = await thread(ctx, "Example Room", { wroteDaysAgo: 30, answeredDaysAgo: 25 });
  for (const days of [17, 8]) {
    const { approval } = await ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now);
    await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.owner.email, ctx.owner.id);
    await afterReview(ctx.approvals).executeApproved(artistId, approval.id, ctx.owner.email, { actorOperatorId: ctx.owner.id });
    await record(ctx, reply, daysAgo(days), "follow_up");
  }
  for (let i = 0; i < 3; i++) await record(ctx, reply, now, "undo");
  assert.deepEqual((await ctx.quiet.list(artistId, now)).quiet, []);
  await record(ctx, reply, daysAgo(25));
  await record(ctx, reply, daysAgo(17), "follow_up");
  await record(ctx, reply, daysAgo(8), "follow_up");
  await assert.rejects(ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now), /most follow-ups/);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

for (const extra of ["executed", "pending", "unknown"]) {
  test(`draft history: a counter before reporting an answer · ${extra}`, async () => {
    const ctx = await band("history");
    const artistId = ctx.artist.id;
    const { opportunity, reply } = await thread(ctx, "Example Room", { stage: "offer", answeredDaysAgo: null });
    const { ReplyTriageService } = await load("booking/reply-triage.service.js");
    const triage = new ReplyTriageService(prisma, ctx.approvals, ctx.registry);
    const prepare = () => triage.prepareReply(artistId, reply.id, {
      subject: "Re: Friday nights", body: "Hi Casey, would March 12 work for you?\n\nThanks,\nJeff"
    }, ctx.owner.email, ctx.owner.id);
    const { approval } = await prepare();
    await afterReview(ctx.approvals).approve(artistId, approval.id, ctx.owner.email, ctx.owner.id);
    await afterReview(ctx.approvals).executeApproved(artistId, approval.id, ctx.owner.email, { actorOperatorId: ctx.owner.id });
    await client.approvalRequest.create({ data: {
      artistId, title: "Counter", status: extra === "pending" ? "pending" : "executed", actionType: "outbound_email_batch",
      opportunityId: opportunity.id, executionState: extra === "unknown" ? "unknown" : "none",
      payload: { dealCounterFor: "another", bookingReplyId: reply.id, drafts: [],
        ...(extra === "executed" ? { executionResult: { gmailMode: "mock", drafts: [{ providerMode: "mock", draftId: "example" }] } } : {}) }
    } });
    const row = await client.bookingReply.findFirstOrThrow({ where: { artistId, id: reply.id }, select: answerSelect });
    const result = (await answerEvidence(client, artistId, [row])).get(reply.id);
    assert.deepEqual((await ctx.quiet.list(artistId, now)).quiet, []);
    await assert.rejects(prepare(), error => error.getStatus() === 409);
    assert.equal(result.view.report, extra === "unknown" ? null : "answer");
    if (extra === "unknown") return;
    assert.match(result.view.next, /multiple drafts/i);
    assert.equal(result.draftId, null);
    await record(ctx, reply, now);
    const updated = await client.bookingReply.findFirstOrThrow({ where: { artistId, id: reply.id }, select: answerSelect });
    assert.equal(updated.answerRecord.reports[0].draft, null);
    assert.deepEqual((await ctx.quiet.list(artistId, daysAgo(-6))).quiet.map(item => item.step), [1]);
    assert.equal(ctx.mailbox.realProviderCalls, 0);
  });
}

test("draft history: tied questions show no report or undo controls", async () => {
  const ctx = await band("same");
  const artistId = ctx.artist.id;
  const { opportunity, reply } = await thread(ctx, "Example Room");
  await client.bookingReply.create({ data: {
    artistId, recipientId: reply.recipientId, opportunityId: opportunity.id, providerMessageId: randomUUID(),
    providerThreadId: reply.providerThreadId, fromEmail: reply.fromEmail, receivedAt: reply.receivedAt
  } });
  const replies = await client.bookingReply.findMany({ where: { artistId }, select: answerSelect });
  for (const { view } of (await answerEvidence(client, artistId, replies)).values()) {
    assert.equal(view.report, null);
    assert.equal(view.canUndo, false);
    assert.match(view.next, /same time/i);
  }
  assert.deepEqual((await ctx.quiet.list(artistId, now)).quiet, []);
});

for (const nudge of [false, true]) for (const found of [false, true]) {
  test(`mailbox check: ${nudge ? "follow-up" : "reply"} timeout, draft ${found ? "found" : "absent"}`, async () => {
    const ctx = await band("receipt");
    const artistId = ctx.artist.id;
    const { reply, opportunity } = await thread(ctx, "Example Room", { answeredDaysAgo: nudge ? 9 : null });
    const { ReplyTriageService } = await load("booking/reply-triage.service.js");
    const triage = new ReplyTriageService(prisma, ctx.approvals, ctx.registry);
    const prepare = () => nudge ? ctx.quiet.prepare(artistId, opportunity.id, {}, ctx.actor, now)
      : triage.prepareReply(artistId, reply.id, { subject: "Re: Friday", body: "Would March 12 work?" }, ctx.owner.email, ctx.owner.id);
    const view = async () => {
      const row = await client.bookingReply.findFirstOrThrow({ where: { artistId, id: reply.id }, select: answerSelect });
      return (await answerEvidence(client, artistId, [row])).get(reply.id).view;
    };
    const { approval } = await prepare();
    let attempts = 0;
    ctx.mailbox.draftMessage = async () => { attempts++; throw new Error("timeout"); };
    const review = afterReview(ctx.approvals, ctx.owner.id);
    await review.approve(artistId, approval.id, ctx.owner.email);
    const failed = await review.executeApproved(artistId, approval.id, ctx.owner.email);
    assert.equal(failed.executionState, "unknown");
    assert.equal(failed.status, "failed");
    const receipt = outcome => ctx.approvals.recordReconciliation(artistId, approval.id, {
      outcome, observedAt: new Date().toISOString(), idempotencyKey: randomUUID(),
      note: "Reviewed the simulated folder", checkedLocation: "Test folder",
      providerReference: found ? "private-example-reference" : null
    }, ctx.owner.email, ctx.owner.id);
    await receipt("still_unknown");
    const blocked = await view();
    assert.equal(blocked.state, "uncertain");
    assert.equal(blocked.report, null);
    await assert.rejects(prepare(), e => e.getStatus() === 409);
    await receipt(found ? "external_effect_observed" : "no_external_effect_observed");
    const checked = await view();
    assert.equal(checked.state, found ? "saved" : nudge ? "answered" : "none");
    assert.notEqual(checked.version, blocked.version);
    assert.doesNotMatch(JSON.stringify(checked), /private-example-reference|Test folder/);
    if (found) {
      assert.match(checked.next, /reported a draft/i);
      await assert.rejects(prepare(), e => e.getStatus() === 409);
      assert.equal(checked.report, nudge ? "follow_up" : "answer");
      await record(ctx, reply, new Date(), checked.report);
    } else {
      const next = await prepare();
      assert.notEqual(next.approval.id, approval.id);
      if (nudge) assert.equal(next.step, 1);
    }
    assert.equal(attempts, 1);
    assert.equal(ctx.mailbox.realProviderCalls, 0);
  });
}

test("order review: a superseded draft stays in history and never crowds the action queue", async () => {
  const ctx = await band("history");
  const artistId = ctx.artist.id;
  const { reply, opportunity } = await thread(ctx, "Example Hall", { answeredDaysAgo: null });
  const { ReplyTriageService } = await load("booking/reply-triage.service.js");
  const triage = new ReplyTriageService(prisma, ctx.approvals, ctx.registry);
  const { approval } = await triage.prepareReply(artistId, reply.id,
    { subject: "Re: Friday", body: "Would March 12 work?" }, ctx.owner.email, ctx.owner.id);
  const review = afterReview(ctx.approvals, ctx.owner.id);
  await review.approve(artistId, approval.id, ctx.owner.email);
  await review.executeApproved(artistId, approval.id, ctx.owner.email);
  const current = await client.bookingReply.create({ data: {
    artistId, recipientId: reply.recipientId, opportunityId: opportunity.id, providerMessageId: randomUUID(),
    providerThreadId: reply.providerThreadId, fromEmail: reply.fromEmail, receivedAt: daysAgo(1),
    intent: "interested", snippet: "Could you do Saturday?"
  } });
  const queue = async () => (await triage.items(artistId)).map(item => [item.id, item.state]);
  assert.deepEqual(await queue(), [[current.id, "needs_you"]]);
  await record(ctx, current, now);
  assert.deepEqual(await queue(), [[current.id, "handled"]]);
  const history = await client.bookingReply.findMany({ where: { artistId }, select: answerSelect });
  const older = (await answerEvidence(client, artistId, history)).get(reply.id).view;
  assert.equal(older.state, "newer");
  assert.equal(older.last, null);
  assert.equal(older.report, null);
  await assert.rejects(record(ctx, reply, now), e => e.getStatus() === 409);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("order review: two date-only entries use logging order for reporting, reminders and undo", async () => {
  const ctx = await band("backdate");
  const artistId = ctx.artist.id;
  const { reply } = await thread(ctx, "Example East", { wroteDaysAgo: 30, answeredDaysAgo: null });
  const { LoggedRepliesService } = await load("booking/logged-replies.service.js");
  const log = new LoggedRepliesService(prisma, audit);
  const add = async (channel, text) => (await log.log(artistId, {
    recipientId: reply.recipientId, receivedOn: daysAgo(12).toISOString().slice(0, 10), intent: "interested", channel, text
  }, ctx.actor)).reply;
  const first = await add("phone", "Do you have dates?");
  const second = await add("text", "Would Friday work?");
  const history = await client.bookingReply.findMany({ where: { artistId }, select: answerSelect });
  const views = await answerEvidence(client, artistId, history);
  assert.equal(views.get(second.id).view.report, "answer");
  assert.equal(views.get(first.id).view.state, "newer");
  await assert.rejects(record(ctx, first, now), e => e.getStatus() === 409);
  await record(ctx, second, daysAgo(8));
  assert.equal((await ctx.quiet.list(artistId, now)).quiet.length, 1);
  await record(ctx, second, now, "undo");
  assert.deepEqual((await ctx.quiet.list(artistId, now)).quiet, []);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});

test("away notice: preserve the question for manual reporting while drafts and reminders stay paused", async () => {
  const ctx = await band("away");
  const artistId = ctx.artist.id;
  const { reply, opportunity } = await thread(ctx, "Example Hall", { wroteDaysAgo: 20, answeredDaysAgo: null });
  const { ReplyTriageService } = await load("booking/reply-triage.service.js");
  const triage = new ReplyTriageService(prisma, ctx.approvals, ctx.registry);
  const inbound = (intent, days, snippet) => client.bookingReply.create({ data: {
    artistId, recipientId: reply.recipientId, opportunityId: opportunity.id, providerMessageId: randomUUID(),
    providerThreadId: randomUUID(), fromEmail: reply.fromEmail, receivedAt: daysAgo(days), intent, snippet
  } });
  const away = await inbound("out_of_office", 14, "Automatic reply. I am away.");
  const queue = async () => (await triage.items(artistId)).filter(item => item.state === "needs_you");
  assert.deepEqual((await queue()).map(item => [item.id, item.canPrepareReply]), [[reply.id, false]]);
  assert.match((await queue())[0].nextStep, /automatic/i);
  const history = await client.bookingReply.findMany({ where: { artistId }, select: answerSelect });
  const answers = await answerEvidence(client, artistId, history);
  assert.equal(answers.get(away.id).view.report, null);
  assert.equal(answers.get(reply.id).view.report, "answer");
  await assert.rejects(record(ctx, away, now), e => e.getStatus() === 409);
  await assert.rejects(triage.prepareReply(artistId, reply.id, {}, ctx.owner.email, ctx.owner.id), e => e.getStatus() === 409);
  await record(ctx, reply, daysAgo(10));
  assert.deepEqual(await queue(), []);
  assert.deepEqual((await ctx.quiet.list(artistId, now)).quiet, []);
  await record(ctx, reply, now, "undo");
  assert.deepEqual((await queue()).map(item => item.id), [reply.id]);
  const person = await inbound("needs_info", 2, "Can you send a clip?");
  assert.deepEqual((await queue()).map(item => item.id), [person.id]);
  await assert.rejects(record(ctx, reply, now), e => e.getStatus() === 409);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});
