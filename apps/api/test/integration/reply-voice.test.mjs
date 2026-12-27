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
const [prismaMod, auditMod, approvalsMod, triageMod, voiceMod, mailboxMod, mockMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("approvals/approvals.service.js"),
  load("booking/reply-triage.service.js"),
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

async function operator(name) {
  const op = await client.operator.create({ data: { email: `${randomUUID().slice(0, 8)}@example.com`, name } });
  created.operators.push(op.id);
  return op;
}

async function band(label) {
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Stalemate", slug: `example-voice-${label}-${suffix}` } });
  created.artists.push(artist.id);
  const owner = await operator("Jeff Example");
  const member = await operator("Sam Example");
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: owner.id, role: "owner" } });
  await client.artistMembership.create({ data: { artistId: artist.id, operatorId: member.id, role: "member" } });
  const mailbox = new mailboxMod.SimulatedMailbox();
  const registry = { resolveForArtist: async () => ({ ...mockMod.mockAdapters, gmailSimulation: true, gmail: mailbox }), artistHasGoogleConnection: async () => false };
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => undefined });
  const triage = new triageMod.ReplyTriageService(prisma, approvals, registry);
  const voice = new voiceMod.ReplyVoiceService(prisma, audit);
  const campaign = await client.bookingCampaign.create({
    data: { artistId: artist.id, name: "Example run", status: "active", subjectTemplate: "Booking — {{artistName}}", bodyTemplate: "Hi" }
  });
  return { artist, owner, member, mailbox, approvals, triage, voice, campaign };
}

async function campaignReply(ctx, name, { intent = "interested", proposedDate = null, suggested = null } = {}) {
  const artistId = ctx.artist.id;
  const contact = await client.contact.create({ data: { artistId, fullName: "Casey Booker", email: `${name.toLowerCase().replace(/\W+/g, "-")}@example.com` } });
  const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name, city: "Example City", contactId: contact.id } });
  const recipient = await client.bookingCampaignRecipient.create({ data: { campaignId: ctx.campaign.id, prospectId: prospect.id, contactId: contact.id, status: "replied" } });
  return client.bookingReply.create({
    data: {
      artistId, recipientId: recipient.id, providerMessageId: `example-${randomUUID()}`, providerThreadId: `example-thread-${recipient.id}`,
      fromEmail: contact.email, subject: "Re: Booking", snippet: "Thanks for reaching out.", receivedAt: new Date(), processingStatus: "unread",
      intent, proposedDate, ...(suggested ? { suggestedReplySubject: "Re: Booking", suggestedReplyBody: suggested } : {})
    }
  });
}

const actor = (ctx) => ({ actorLabel: ctx.owner.email, actorOperatorId: ctx.owner.id });

test("an owner picks a member to sign; only that member's own name is allowed", async () => {
  const ctx = await band("a");
  const other = await band("b");
  const artistId = ctx.artist.id;
  let view = await ctx.voice.get(artistId);
  assert.equal(view.settings, null);
  assert.equal(view.active, false);
  assert.deepEqual(view.members.map((m) => m.name).sort(), ["Jeff Example", "Sam Example"]);
  assert.ok(view.members.every((m) => Object.keys(m).sort().join() === "name,operatorId"), "names only, no contact details");

  await assert.rejects(ctx.voice.save(artistId, { signerOperatorId: other.owner.id, signerName: "Jeff", signOff: "vary", tone: "casual" }, actor(ctx)),
    (error) => error?.getStatus?.() === 400 && /member of this band/.test(error.message), "never another band's member");
  await assert.rejects(ctx.voice.save(artistId, { signerOperatorId: ctx.member.id, signerName: "Jeff", signOff: "vary", tone: "casual" }, actor(ctx)),
    (error) => error?.getStatus?.() === 400 && /own name/.test(error.message), "a member cannot sign as someone else");
  const nameless = await operator(null);
  await client.artistMembership.create({ data: { artistId, operatorId: nameless.id, role: "member" } });
  await assert.rejects(ctx.voice.save(artistId, { signerOperatorId: nameless.id, signerName: "Pat", signOff: "vary", tone: "casual" }, actor(ctx)),
    (error) => error?.getStatus?.() === 400 && /no name/.test(error.message));

  view = await ctx.voice.save(artistId, { signerOperatorId: ctx.member.id, signerName: "sam", signOff: "Cheers", tone: "plain" }, actor(ctx));
  assert.equal(view.active, true);
  assert.deepEqual({ ...view.settings, updatedAt: undefined }, { signerOperatorId: ctx.member.id, signerName: "sam", signOff: "Cheers", tone: "plain", updatedAt: undefined });
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "reply_voice.saved" } }), 1);
  assert.equal((await other.voice.get(other.artist.id)).settings, null, "settings are per band");
});

test("with a voice set, answers sound like the member, use the venue's details and pass the lint", async () => {
  const ctx = await band("c");
  const artistId = ctx.artist.id;
  await client.managerSettings.create({ data: { artistId, timezone: "America/Chicago" } });
  await ctx.voice.save(artistId, { signerOperatorId: ctx.owner.id, signerName: "Jeff", signOff: "Thanks", tone: "casual" }, actor(ctx));

  const dated = await campaignReply(ctx, "Example Hall", { intent: "offer", proposedDate: new Date("2026-12-12T20:00:00.000Z") });
  const prepared = await ctx.triage.prepareReply(artistId, dated.id, {}, ctx.owner.email, ctx.owner.id);
  assert.equal(prepared.voice, "member");
  assert.deepEqual(prepared.voiceFlags, []);
  assert.match(prepared.preview.body, /^(?:Hey|Hi) Casey,\n\n|^Casey,\n\n/);
  assert.match(prepared.preview.body, /\n\nThanks,\nJeff$/);
  assert.doesNotMatch(prepared.preview.body, /Stalemate/, "signs as the member, not the band");
  assert.deepEqual(lintReplyVoice(prepared.preview.body), []);
  assert.deepEqual(bookingCopyLintViolations(prepared.preview.body), []);
  const approval = await client.approvalRequest.findUniqueOrThrow({ where: { id: prepared.approval.id } });
  assert.equal(approval.status, "pending", "still approve-each");
  assert.equal(approval.actionType, "outbound_email_batch", "a Gmail draft, never a direct send");
  assert.equal(approval.payload.voiceFlags, undefined);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
  assert.deepEqual(ctx.mailbox.messagesFor("example-hall@example.com"), []);

  const date = await campaignReply(ctx, "Example Room", { intent: "interested", proposedDate: new Date("2026-12-12T20:00:00.000Z") });
  const answered = await ctx.triage.prepareReply(artistId, date.id, {}, ctx.owner.email, ctx.owner.id);
  assert.match(answered.preview.body, /Sat Dec 12/, "names the date they suggested, in the band's time zone");

  const stiff = await campaignReply(ctx, "Example Bar", { suggested: "Dear Casey,\n\nI hope this email finds you well — we are thrilled.\n\nBest regards,\nStalemate" });
  const replaced = await ctx.triage.prepareReply(artistId, stiff.id, {}, ctx.owner.email, ctx.owner.id);
  assert.doesNotMatch(replaced.preview.body, /finds you well|thrilled|Best regards/, "a stored suggestion with tells is not used");
  assert.match(replaced.preview.body, /\nJeff$/);
  const plain = await campaignReply(ctx, "Example Club", { suggested: "Hi Casey,\n\nFriday works. What's load-in?\n\nThanks,\nJeff" });
  assert.equal((await ctx.triage.prepareReply(artistId, plain.id, {}, ctx.owner.email, ctx.owner.id)).preview.body, "Hi Casey,\n\nFriday works. What's load-in?\n\nThanks,\nJeff");
});

test("machine-sounding answers are refused before approval and nothing is created", async () => {
  const ctx = await band("d");
  const artistId = ctx.artist.id;
  const reply = await campaignReply(ctx, "Example Hall");
  const before = await client.approvalRequest.count({ where: { artistId } });
  await assert.rejects(
    ctx.triage.prepareReply(artistId, reply.id, { subject: "Re: Booking", body: "Hi Casey,\n\nI hope this email finds you well. We're excited to play — here are our dates:\n- Fri\n- Sat\n\nBest regards,\nJeff" }, ctx.owner.email, ctx.owner.id),
    (error) => {
      if (error?.getStatus?.() !== 400) return false;
      const codes = error.getResponse().flags.map((flag) => flag.code).sort();
      assert.deepEqual(codes, ["ai_word", "dash", "list", "stiff_sign_off", "stock_opener"]);
      return true;
    }
  );
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), before, "nothing waits in Approvals");
  const fixed = await ctx.triage.prepareReply(artistId, reply.id, { subject: "Re: Booking", body: "Hey Casey,\n\nWe're free Fri the 11th or Sat the 12th. Either work?\n\nThanks,\nJeff" }, ctx.owner.email, ctx.owner.id);
  assert.deepEqual(fixed.voiceFlags, []);

  const question = await campaignReply(ctx, "Example Room", { intent: "needs_info" });
  await ctx.voice.save(artistId, { signerOperatorId: ctx.owner.id, signerName: "Jeff", signOff: "vary", tone: "plain" }, actor(ctx));
  await assert.rejects(ctx.triage.prepareReply(artistId, question.id, {}, ctx.owner.email, ctx.owner.id),
    (error) => error?.getStatus?.() === 400 && error.getResponse().flags.some((flag) => flag.code === "placeholder"), "a question needs a real answer first");
});

test("the band-signed starter stays until a member signs, and stops when the signer leaves", async () => {
  const ctx = await band("e");
  const artistId = ctx.artist.id;
  const first = await campaignReply(ctx, "Example Hall");
  const legacy = await ctx.triage.prepareReply(artistId, first.id, {}, ctx.owner.email, ctx.owner.id);
  assert.equal(legacy.voice, "not_set");
  assert.match(legacy.preview.body, /\nStalemate$/);
  assert.deepEqual(legacy.voiceFlags.map((flag) => flag.code), ["placeholder"], "the old starter's gaps are shown, not hidden");
  const legacyApproval = await client.approvalRequest.findUniqueOrThrow({ where: { id: legacy.approval.id } });
  assert.deepEqual(legacyApproval.payload.voiceFlags.map((flag) => flag.code), ["placeholder"]);

  await ctx.voice.save(artistId, { signerOperatorId: ctx.member.id, signerName: "Sam", signOff: "Cheers", tone: "casual" }, actor(ctx));
  await client.artistMembership.deleteMany({ where: { artistId, operatorId: ctx.member.id } });
  assert.equal((await ctx.voice.get(artistId)).active, false, "a former member never signs");
  const second = await campaignReply(ctx, "Example Room");
  const after = await ctx.triage.prepareReply(artistId, second.id, {}, ctx.owner.email, ctx.owner.id);
  assert.equal(after.voice, "not_set");
  assert.doesNotMatch(after.preview.body, /Sam/);
});

test("networking isolates identical artist names and preserves pending copy after the signer leaves", async () => {
  const { NetworkingService } = await load("networking/networking.service.js");
  const left = await band("network-left");
  const right = await band("network-right");
  const fixture = async (ctx, person, signerName) => {
    const id = ctx.artist.id;
    await ctx.voice.save(id, { signerOperatorId: person.id, signerName, signOff: "vary", tone: "plain" }, actor(ctx));
    const service = new NetworkingService(prisma, ctx.approvals, { get: () => undefined });
    const row = await service.create(id, {
      kind: "band", name: "Example Group", contact: { fullName: "Sam", email: "sam@example.test" }
    }, actor(ctx));
    assert.equal(row.draftFacts.signerName, signerName);
    return { id, service, row, expectedIdentityKey: row.draftFacts.identityKey };
  };
  const a = await fixture(left, left.member, "Sam");
  const b = await fixture(right, right.owner, "Jeff");
  assert.notEqual(a.expectedIdentityKey, b.expectedIdentityKey);
  const prepare = (item, key) => item.service.prepare(item.id, item.row.id, { expectedIdentityKey: key }, actor(item === a ? left : right));
  await assert.rejects(prepare(a, b.expectedIdentityKey), /signer changed/);
  assert.equal(await client.networkTouch.count({ where: { artistId: a.id } }), 0);
  const pending = await prepare(a, a.expectedIdentityKey);
  assert.match(pending.preview.body, /I'm Sam with Stalemate/);
  assert.doesNotMatch(pending.preview.body, /Rad Dad|DFW|Jeff/);
  await afterReview(left.approvals).approve(a.id, pending.approval.id, "Owner", left.owner.id);
  await client.artistMembership.deleteMany({ where: { artistId: a.id, operatorId: left.member.id } });
  const current = await a.service.get(a.id, a.row.id);
  assert.equal(current.draftFacts.signerName, null);
  assert.notEqual(current.draftFacts.identityKey, a.expectedIdentityKey);
  const saved = await client.approvalRequest.findUniqueOrThrow({ where: { id: pending.approval.id } });
  assert.equal(saved.status, "approved");
  assert.equal(saved.actionType, "outbound_email_batch");
  assert.equal(saved.payload.drafts[0].message.body, pending.preview.body);
  await assert.rejects(afterReview(left.approvals).executeApproved(a.id, saved.id, "Owner", { actorOperatorId: left.owner.id }), /signer changed/i);
  const refused = await client.approvalRequest.findUniqueOrThrow({ where: { id: saved.id } });
  assert.equal(refused.executionAttemptedAt, null);
  assert.deepEqual(refused.payload, saved.payload);
  assert.equal(refused.status, "expired");
  assert.equal((await a.service.get(a.id, a.row.id)).nextStep.state, "starter");
  assert.equal(await client.auditEvent.count({ where: { artistId: a.id, aggregateId: saved.id, action: "approval.expired" } }), 1);
  assert.equal(left.mailbox.messagesFor("sam@example.test").length, 0);
  await client.operator.update({ where: { id: right.owner.id }, data: { name: "Renamed Owner" } });
  await assert.rejects(prepare(b, b.expectedIdentityKey), /signer changed/);
  const fallback = await b.service.get(b.id, b.row.id);
  const fresh = await prepare(b, fallback.draftFacts.identityKey);
  assert.match(fresh.preview.body, /\n\nStalemate$/);
  assert.doesNotMatch(fresh.preview.body, /Rad Dad|DFW|Jeff|Renamed Owner/);
  await client.operator.update({ where: { id: right.owner.id }, data: { name: "Jeff Example" } });
  await assert.rejects(afterReview(right.approvals).approve(b.id, fresh.approval.id, "Owner", right.owner.id), /signer changed/i);
  const beforeApproval = await client.approvalRequest.findUniqueOrThrow({ where: { id: fresh.approval.id } });
  assert.equal(beforeApproval.status, "expired");
  assert.equal(beforeApproval.approvedAt, null);
  assert.equal(right.mailbox.messagesFor("sam@example.test").length, 0);
});

test("generated replies use the band's closing once and retain the member signature", async () => {
  const ctx = await band("preferences");
  const artistId = ctx.artist.id;
  await ctx.voice.save(artistId, { signerOperatorId: ctx.owner.id, signerName: "Jeff", signOff: "Thanks", tone: "plain" }, actor(ctx));
  await client.bandVoicePreferences.create({ data: { artistId, defaultSignOff: "See-you soon," } });
  const reply = await campaignReply(ctx, "Example Room");
  const result = await ctx.triage.prepareReply(artistId, reply.id, {}, ctx.owner.email, ctx.owner.id);
  assert.match(result.preview.body, /\n\nSee you soon,\nJeff$/);
  assert.doesNotMatch(result.preview.body, /[-—]|\nThanks,/);
  assert.equal(ctx.mailbox.realProviderCalls, 0);
});
