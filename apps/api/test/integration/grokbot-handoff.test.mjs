import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import shared from "@storyboard/shared";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

process.env.DATABASE_URL = requireTestDatabaseUrl();

const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => { const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href); return module.default ?? module; };
const [prismaMod, auditMod, rulesMod, serviceMod, controllerMod, membershipMod, rolesMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("booking/band-rules.service.js"),
  load("grokbot/grokbot-escalations.service.js"),
  load("grokbot/grokbot-escalations.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
// No webhook configured: nothing can leave the app in this test.
const config = { get: (key) => ({ WEB_URL: "https://app.example.com", API_URL: "https://api.example.com" })[key] };
const service = new serviceMod.GrokBotEscalationsService(prisma, config, new auditMod.AuditService(prisma), {}, new rulesMod.BandRulesService(prisma));
const controller = new controllerMod.GrokBotEscalationsController(service, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.bookingCampaign.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const status = (error) => error?.getStatus?.();
const req = {};

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com`, name: `Example ${role}` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: row.name };
}

async function band(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-grok-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const ctx = { artistId: artist.id, owner: await operator(artist.id, "owner"), member: await operator(artist.id, "member"), viewer: await operator(artist.id, "viewer") };
  return ctx;
}

async function venue(artistId, name, { email = false, phone = false, dnc = false, notes = null } = {}) {
  const row = await client.venue.create({ data: { artistId, name, city: "Example City", doNotContact: dnc, notes } });
  if (email || phone) {
    await client.contact.create({ data: { artistId, venueId: row.id, fullName: "Example Booker",
      ...(email ? { email: `booker-${randomUUID().slice(0, 6)}@example.com` } : {}), ...(phone ? { phone: "+1 555 010 0000" } : {}) } });
  }
  return row;
}

async function legacyHandoff({ artistId, member }, { kind, summary, venueId, opportunityId = null }) {
  return client.grokBotEscalation.create({
    data: {
      artistId, kind, summary, status: "awaiting_approval", venueId, opportunityId, requestedByOperatorId: member.id,
      deepLink: "https://app.example.test/grok-bot", payload: {},
      briefing: shared.buildGrokBotBriefing({ kind, summary, bandName: "Example Band", bandFacts: [] })
    }
  });
}

test("a handoff waits for an owner, carries a briefing with no contact details, and only an owner approval moves it", async () => {
  const ctx = await band("flow");
  const { artistId } = ctx;
  await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 30000, setLengthMinutes: 90 } });
  const room = await venue(artistId, "Example Phone Room", { phone: true });

  await assert.rejects(controller.create({ kind: "call", summary: "Ask about spring dates", venueId: room.id }, ctx.viewer, req, artistId), (error) => status(error) === 403);
  const handoff = await controller.create({ kind: "call", summary: "Ask about spring dates", venueId: room.id, suggestedByApp: true }, ctx.member, req, artistId);
  assert.equal(handoff.status, "awaiting_approval");
  assert.equal(handoff.approvedAt, null);
  assert.match(handoff.briefing.text, /^Goal: Call the venue/);
  assert.ok(handoff.briefing.facts.includes("Venue: Example Phone Room, Example City"));
  assert.ok(handoff.briefing.facts.includes("Not contacted before"));
  assert.ok(handoff.briefing.facts.some((fact) => /^Fee floor: \$?300/.test(fact)), "band rules facts are included");
  assert.ok(handoff.briefing.facts.includes("Set length: 90 minutes"));
  assert.ok(handoff.briefing.guardrails.some((rule) => /Do not agree to dates, fees or terms/.test(rule)));
  assert.equal(/555|@example\.com/.test(JSON.stringify(handoff.briefing)), false, "no phone numbers or emails in the briefing");
  const stored = await client.grokBotEscalation.findUniqueOrThrow({ where: { id: handoff.id } });
  assert.deepEqual(stored.payload, {}, "nothing is built for Grok Bot before approval");

  let list = await controller.list(ctx.member, req, artistId);
  assert.deepEqual([list.canRequest, list.canApprove, list.configured], [true, false, false]);
  list = await controller.list(ctx.owner, req, artistId);
  assert.equal(list.canApprove, true);

  await assert.rejects(controller.approve(handoff.id, ctx.member, req, artistId), (error) => status(error) === 403);
  const approved = await controller.approve(handoff.id, ctx.owner, req, artistId);
  assert.equal(approved.status, "not_configured", "with no webhook nothing leaves the app");
  assert.ok(approved.approvedAt);
  await assert.rejects(controller.approve(handoff.id, ctx.owner, req, artistId), (error) => status(error) === 409);

  const actions = (await client.auditEvent.findMany({ where: { artistId, aggregateId: handoff.id }, orderBy: { createdAt: "asc" } })).map((row) => row.action);
  assert.deepEqual(actions, ["grokbot.escalation.requested", "grokbot.escalation.approved", "grokbot.escalation.not_configured"]);
});

test("do-not-contact venues are refused for calls and negotiation, at request and at approval", async () => {
  const ctx = await band("dnc");
  const { artistId } = ctx;
  const closed = await venue(artistId, "Example Closed Door", { phone: true, dnc: true });
  await assert.rejects(controller.create({ kind: "call", summary: "x", venueId: closed.id }, ctx.member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.create({ kind: "negotiate", summary: "x", venueId: closed.id }, ctx.member, req, artistId), (error) => status(error) === 400);
  const research = await controller.create({ kind: "research", summary: "What do they book?", venueId: closed.id }, ctx.member, req, artistId);
  assert.equal(research.status, "awaiting_approval", "research contacts no one");

  const room = await venue(artistId, "Example Room", { phone: true });
  const call = await controller.create({ kind: "call", summary: "x", venueId: room.id }, ctx.member, req, artistId);
  await client.venue.update({ where: { id: room.id }, data: { doNotContact: true } });
  await assert.rejects(controller.approve(call.id, ctx.owner, req, artistId), (error) => status(error) === 409);
  assert.equal((await client.grokBotEscalation.findUniqueOrThrow({ where: { id: call.id } })).status, "awaiting_approval");

  const withdrawn = await controller.cancel(call.id, ctx.member, req, artistId);
  assert.equal(withdrawn.status, "cancelled");
  await assert.rejects(controller.cancel(call.id, ctx.member, req, artistId), (error) => status(error) === 409);
  await assert.rejects(controller.cancel(call.id, ctx.viewer, req, artistId), (error) => status(error) === 403);
});

test("a structured result is recorded only after approval, once, with an optional next-step task; Grok Bot cannot answer an unapproved handoff", async () => {
  const ctx = await band("result");
  const other = await band("result-other");
  const { artistId } = ctx;
  const room = await venue(artistId, "Example Research Room");
  const handoff = await legacyHandoff(ctx, { kind: "research", summary: "Who books here?", venueId: room.id });
  const result = { outcome: "info_found", summary: "They book through a web form.", facts: [{ label: "Capacity", value: "250" }], nextSteps: ["Fill in the web form"], followUpTask: true };

  await assert.rejects(controller.result(handoff.id, result, ctx.member, req, artistId), (error) => status(error) === 409);
  await assert.rejects(service.receiveAnswer({ escalationId: handoff.id, status: "answered", note: "x" }), (error) => status(error) === 409);
  await assert.rejects(controller.approve(handoff.id, other.owner, req, other.artistId), (error) => status(error) === 404);

  await controller.approve(handoff.id, ctx.owner, req, artistId);
  await assert.rejects(controller.result(handoff.id, { ...result, send: true }, ctx.member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.result(handoff.id, result, ctx.viewer, req, artistId), (error) => status(error) === 403);
  const recorded = await controller.result(handoff.id, result, ctx.member, req, artistId);
  assert.equal(recorded.status, "answered");
  assert.deepEqual(JSON.parse(JSON.stringify(recorded.result)), { outcome: "info_found", summary: "They book through a web form.", facts: [{ label: "Capacity", value: "250" }], nextSteps: ["Fill in the web form"] });
  const task = await client.task.findUniqueOrThrow({ where: { id: recorded.taskId } });
  assert.equal(task.title, "Next step from Grok Bot: Fill in the web form");
  await assert.rejects(controller.result(handoff.id, result, ctx.member, req, artistId), (error) => status(error) === 409);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "nothing to send");
});

test("suggestions: offers to weigh, calls for phone-only venues, research for venues with no way in; never DNC or already handed off", async () => {
  const ctx = await band("suggest");
  const other = await band("suggest-other");
  const { artistId } = ctx;
  const phone = await venue(artistId, "Example Phone Only", { phone: true });
  await venue(artistId, "Example Has Email", { email: true, phone: true });
  await venue(artistId, "Example Closed", { phone: true, dnc: true });
  const blank = await venue(artistId, "Example Blank");
  await venue(artistId, "Example Website", { notes: "Website: https://example.com/book" });
  const handedOff = await venue(artistId, "Example Handed Off", { phone: true });
  await controller.create({ kind: "call", summary: "x", venueId: handedOff.id }, ctx.member, req, artistId);
  const offer = await client.bookingOpportunity.create({ data: { artistId, title: "Example offer night", stage: "offer" } });
  await venue(other.artistId, "Other Phone Only", { phone: true });

  const suggestions = await controller.suggestions(ctx.viewer, req, artistId);
  assert.deepEqual(suggestions.map((row) => [row.kind, row.venueId ?? row.opportunityId]), [
    ["negotiate", offer.id], ["call", phone.id], ["research", blank.id]
  ]);
  assert.equal(JSON.stringify(suggestions).includes("Other"), false);
});

const isoDay = (offsetDays) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

test("a call brief carries the band's dates, fee floor, ask and fallback, and Grok Bot is told to be honest it is an AI", async () => {
  const ctx = await band("brief");
  const { artistId } = ctx;
  await client.bandBookingRules.create({ data: { artistId, feeFloorMinor: 30000 } });
  const room = await venue(artistId, "Example Phone Room", { phone: true });
  const [a, b] = [isoDay(9), isoDay(8)];

  await assert.rejects(controller.create({ kind: "call", summary: "x", venueId: room.id, targetDates: [isoDay(-3)] }, ctx.member, req, artistId),
    (error) => status(error) === 400 && /already passed/.test(error.message));
  await assert.rejects(controller.create({ kind: "call", summary: "x", venueId: room.id, targetDates: ["2027-02-30"] }, ctx.member, req, artistId),
    (error) => status(error) === 400 && /not a real date/.test(error.message));
  await assert.rejects(controller.create({ kind: "call", summary: "x", venueId: room.id, targetDates: ["Dec 12"] }, ctx.member, req, artistId), (error) => status(error) === 400);

  const handoff = await controller.create({ kind: "call", summary: "Short-notice OKC dates", venueId: room.id, targetDates: [a, b, a], ask: "Ask if they need an opener." }, ctx.member, req, artistId);
  const { plan } = handoff.briefing;
  assert.equal(plan.dates.length, 2, "deduped");
  assert.match(plan.dates[0], /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2}$/);
  assert.equal(plan.ask, "Ask if they need an opener.");
  assert.match(plan.fee, /^At least \$?300/);
  assert.match(plan.fallback, /next open dates/);
  assert.match(handoff.briefing.text, /\nPlan\n- Ask: Ask if they need an opener\.\n- Dates: [^\n]+\n- Fee: At least[\s\S]*\nQuestions\n/);
  assert.ok(handoff.briefing.guardrails.some((rule) => /booking manager\. If anyone asks whether you are an AI, say yes plainly\. Never claim to be a person/.test(rule)));

  const research = await controller.create({ kind: "research", summary: "Who books here?", venueId: room.id }, ctx.member, req, artistId);
  assert.equal(research.briefing.plan, null, "research has no call plan");

  await controller.approve(handoff.id, ctx.owner, req, artistId);
  const stored = await client.grokBotEscalation.findUniqueOrThrow({ where: { id: handoff.id } });
  assert.deepEqual(stored.payload.brief.plan, plan, "the approved webhook carries the plan");
  assert.ok(stored.payload.brief.guardrails.some((rule) => /AI, say yes plainly/.test(rule)));
  assert.equal(/555|@example\.com/.test(JSON.stringify(stored.payload.brief)), false, "no contact details in the brief");
  const audit = await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: handoff.id, action: "grokbot.escalation.requested" } });
  assert.equal(audit.metadata.targetDates, 2);
  assert.equal(JSON.stringify(audit.metadata).includes(a), false, "audit holds counts, not dates");
});

test("reply chases need a venue and are refused for do-not-contact venues, at request and at approval", async () => {
  const ctx = await band("chase");
  const { artistId } = ctx;
  await assert.rejects(controller.create({ kind: "reply_chase", summary: "x" }, ctx.member, req, artistId), (error) => status(error) === 400);
  const closed = await venue(artistId, "Example Closed Door", { email: true, phone: true, dnc: true });
  await assert.rejects(controller.create({ kind: "reply_chase", summary: "x", venueId: closed.id }, ctx.member, req, artistId), (error) => status(error) === 400);
  const room = await venue(artistId, "Example Quiet Room", { email: true, phone: true });
  const chase = await controller.create({ kind: "reply_chase", summary: "No answer to our pitch", venueId: room.id }, ctx.member, req, artistId);
  assert.match(chase.briefing.goal, /has not answered/);
  assert.match(chase.briefing.plan.ask, /in the next few weeks/);
  assert.match(chase.briefing.plan.fee, /No floor set/);
  await client.venue.update({ where: { id: room.id }, data: { doNotContact: true } });
  await assert.rejects(controller.approve(chase.id, ctx.owner, req, artistId), (error) => status(error) === 409);
});

test("a call outcome flows back: first offered date fills an empty target date and one task holds dates, terms and follow-up", async () => {
  const ctx = await band("outcome");
  const other = await band("outcome-other");
  const { artistId } = ctx;
  const room = await venue(artistId, "Example Phone Room", { phone: true });
  const opportunity = await client.bookingOpportunity.create({ data: { artistId, title: "Example Phone Room", stage: "target", venueId: room.id } });
  const handoff = await legacyHandoff(ctx, { kind: "call", summary: "Ask about dates", venueId: room.id, opportunityId: opportunity.id });
  await controller.approve(handoff.id, ctx.owner, req, artistId);
  const [later, sooner, follow] = [isoDay(12), isoDay(10), isoDay(3)];
  const result = { outcome: "reached", summary: "Talked to the talent buyer.", booking: { reached: true, contactRole: "Talent buyer", interest: "yes", datesOffered: [later, sooner], offerTerms: "$300 guarantee", followUpOn: follow, followUpNote: "send the press kit" } };

  await assert.rejects(controller.result(handoff.id, { ...result, summary: "Call them back at 405 555 0100" }, ctx.member, req, artistId), (error) => status(error) === 400, "no phone numbers in results");
  await assert.rejects(controller.result(handoff.id, { ...result, booking: { ...result.booking, offerTerms: "email talent@example.com" } }, ctx.member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.result(handoff.id, { ...result, booking: { ...result.booking, datesOffered: ["2027-02-30"] } }, ctx.member, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.result(handoff.id, result, other.owner, req, other.artistId), (error) => status(error) === 404);

  const recorded = await controller.result(handoff.id, result, ctx.member, req, artistId);
  assert.equal(recorded.targetDateSet, true);
  const opp = await client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } });
  assert.equal(opp.targetDate.toISOString().slice(0, 10), sooner, "the earliest date offered");
  assert.equal(opp.stage, "target", "nothing is accepted for the band");
  const task = await client.task.findUniqueOrThrow({ where: { id: recorded.outcomeTaskId } });
  assert.match(task.title, /^Example Phone Room: interested\. Dates offered: [^.]+, [^.]+\. Terms: \$300 guarantee\. Follow up [^:]+: send the press kit\.$/);
  assert.equal(task.dueAt.toISOString().slice(0, 10), follow);
  assert.equal(task.opportunityId, opportunity.id);
  const audit = await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: handoff.id, action: "grokbot.escalation.result_recorded" } });
  assert.deepEqual(audit.metadata.booking, { reached: true, interest: "yes", datesOffered: 2, hasTerms: true, followUp: true, outcomeTaskId: task.id, targetDateSet: true });
  // Generated ids are not content; leave them out so a random id containing "300" cannot trip the check.
  const { taskId: _taskId, booking: { outcomeTaskId: _outcomeTaskId, ...bookingCounts }, ...auditCounts } = audit.metadata;
  assert.equal(/300|press kit|Talent buyer/.test(JSON.stringify({ ...auditCounts, booking: bookingCounts })), false, "audit holds counts only");
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "nothing to send");

  // Grok Bot's own signed answer flows the same way, and never overwrites a date the band already set.
  const second = await legacyHandoff(ctx, { kind: "call", summary: "Ask again", venueId: room.id, opportunityId: opportunity.id });
  await controller.approve(second.id, ctx.owner, req, artistId);
  await service.receiveAnswer({ escalationId: second.id, status: "answered", result: { outcome: "reached", summary: "They offered another night.", facts: [], nextSteps: [], booking: { reached: true, interest: "maybe", datesOffered: [isoDay(20)] } } });
  assert.equal((await client.bookingOpportunity.findUniqueOrThrow({ where: { id: opportunity.id } })).targetDate.toISOString().slice(0, 10), sooner);
  const chaseTask = await client.task.findFirstOrThrow({ where: { artistId, sourceKey: `grokbot-outcome:${second.id}` } });
  assert.match(chaseTask.title, /^Example Phone Room: maybe\. Dates offered: /);
  const none = await legacyHandoff(ctx, { kind: "call", summary: "No answer", venueId: room.id });
  await controller.approve(none.id, ctx.owner, req, artistId);
  const empty = await controller.result(none.id, { outcome: "no_answer", summary: "Rang out.", booking: { reached: false } }, ctx.member, req, artistId);
  assert.equal(empty.outcomeTaskId, null, "no dates, terms or follow-up: no task");
});

test("suggestions chase a pitch whose follow-up is due when the venue has a phone", async () => {
  const ctx = await band("chase-suggest");
  const { artistId } = ctx;
  const quiet = await venue(artistId, "Example Quiet Room", { email: true, phone: true });
  const emailOnly = await venue(artistId, "Example Email Room", { email: true });
  const fresh = await venue(artistId, "Example Fresh Room", { email: true, phone: true });
  const campaign = await client.bookingCampaign.create({ data: { artistId, name: "Example run", status: "active", subjectTemplate: "Booking", bodyTemplate: "Hi" } });
  for (const [room, due] of [[quiet, -1], [emailOnly, -1], [fresh, 3]]) {
    const prospect = await client.bookingProspect.create({ data: { artistId, kind: "venue", status: "qualified", name: room.name, city: "Example City", venueId: room.id } });
    await client.bookingCampaignRecipient.create({ data: { campaignId: campaign.id, prospectId: prospect.id, status: "sent", followUpDueAt: new Date(Date.now() + due * 86_400_000) } });
  }
  let suggestions = await service.suggestions(artistId);
  assert.deepEqual(suggestions.map((item) => [item.kind, item.venueId]), [["reply_chase", quiet.id]], "due, unanswered and reachable by phone only");
  await controller.create({ kind: "reply_chase", summary: "x", venueId: quiet.id, suggestedByApp: true }, ctx.member, req, artistId);
  suggestions = await service.suggestions(artistId);
  assert.deepEqual(suggestions, [], "not suggested twice");
});

test("only an owner can retry an approved failed handoff, and the signed webhook can carry a bearer token", async () => {
  const ctx = await band("retry");
  const other = await band("retry-other");
  const { artistId } = ctx;
  const secret = "s".repeat(40);
  const bearer = "integration-bearer-1";
  const sig = await load("grokbot/grokbot-signature.js");
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(null, { status: 204 });
  };
  const webhook = new serviceMod.GrokBotEscalationsService(
    prisma,
    { get: (key) => ({ GROKBOT_WEBHOOK_URL: "https://bot.example.test/hooks/storyboard", GROKBOT_WEBHOOK_SECRET: secret, GROKBOT_WEBHOOK_BEARER_TOKEN: `  ${bearer}  ` })[key] },
    new auditMod.AuditService(prisma),
    {},
    new rulesMod.BandRulesService(prisma)
  );
  const owners = new controllerMod.GrokBotEscalationsController(webhook, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
  try {
    const failed = await client.grokBotEscalation.create({
      data: {
        artistId, kind: "research", summary: "Who books Example Hall?", status: "failed", lastError: "webhook responded 502",
        requestedByOperatorId: ctx.member.id, approvedByOperatorId: ctx.owner.id, approvedAt: new Date(),
        deepLink: "https://app.example.test/grok-bot", payload: { escalationId: "pending" }, briefing: { text: "Research only." }
      }
    });
    await client.grokBotEscalation.update({
      where: { id: failed.id },
      data: { payload: { escalationId: failed.id, version: 1, event: "storyboard.grokbot.escalation", type: "research" } }
    });
    await assert.rejects(owners.retry(failed.id, ctx.member, req, artistId), (error) => status(error) === 403);
    await assert.rejects(owners.retry(failed.id, ctx.viewer, req, artistId), (error) => status(error) === 403);
    await assert.rejects(owners.retry(failed.id, other.owner, req, other.artistId), (error) => status(error) === 404);
    assert.equal(calls.length, 0);

    const waiting = await client.grokBotEscalation.create({
      data: {
        artistId, kind: "research", summary: "Still waiting", status: "awaiting_approval",
        requestedByOperatorId: ctx.member.id, deepLink: "https://app.example.test/grok-bot",
        payload: { escalationId: "waiting" }, briefing: { text: "Research only." }
      }
    });
    await assert.rejects(owners.retry(waiting.id, ctx.owner, req, artistId), (error) => status(error) === 409);
    const answered = await client.grokBotEscalation.create({
      data: {
        artistId, kind: "research", summary: "Already answered", status: "answered", approvedAt: new Date(),
        requestedByOperatorId: ctx.member.id, deepLink: "https://app.example.test/grok-bot",
        payload: { escalationId: "answered" }, result: { outcome: "info_found" }, briefing: { text: "Research only." }
      }
    });
    await assert.rejects(owners.retry(answered.id, ctx.owner, req, artistId), (error) => status(error) === 409);
    assert.equal(calls.length, 0);

    const retried = await owners.retry(failed.id, ctx.owner, req, artistId);
    assert.equal(retried.status, "sent");
    assert.equal(retried.lastError, null);
    assert.ok(retried.dispatchedAt);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${bearer}`);
    const body = calls[0].init.body;
    const ts = Number(calls[0].init.headers["x-storyboard-timestamp"]);
    assert.equal(calls[0].init.headers["x-storyboard-signature"], sig.signGrokBotBody(secret, ts, body));
    assert.equal(calls[0].init.headers["X-Hub-Signature-256"], sig.signGrokBotHubBody(secret, body));
    await assert.rejects(owners.retry(failed.id, ctx.owner, req, artistId), (error) => status(error) === 409);
    const audit = await client.auditEvent.findFirstOrThrow({ where: { artistId, aggregateId: failed.id, action: "grokbot.escalation.retried" } });
    assert.deepEqual(audit.metadata, { kind: "research", dispatchStatus: "sent", httpStatus: 204 });
    assert.equal(JSON.stringify(audit).includes(bearer), false);
    assert.equal(JSON.stringify(retried).includes(bearer), false);

    const parked = await client.grokBotEscalation.create({
      data: {
        artistId, kind: "call", summary: "Hold for later", status: "not_configured", approvedAt: new Date(),
        requestedByOperatorId: ctx.member.id, deepLink: "https://app.example.test/grok-bot",
        payload: { escalationId: "parked", type: "call" }, briefing: { text: "Call notes." }
      }
    });
    const before = calls.length;
    const still = await controller.retry(parked.id, ctx.owner, req, artistId);
    assert.equal(still.status, "not_configured");
    assert.equal(still.lastError, null);
    assert.equal(calls.length, before, "the unconfigured server does not dispatch");
    const parkedAudit = await client.auditEvent.findFirstOrThrow({ where: { aggregateId: parked.id, action: "grokbot.escalation.retried" } });
    assert.deepEqual(parkedAudit.metadata, { kind: "call", dispatchStatus: "not_configured" });

    const quiet = await venue(artistId, "Do Not Call Room", { phone: true });
    await client.venue.update({ where: { id: quiet.id }, data: { doNotContact: true } });
    const blocked = await client.grokBotEscalation.create({
      data: {
        artistId, kind: "call", summary: "Call the room", status: "failed", lastError: "webhook unreachable",
        venueId: quiet.id, requestedByOperatorId: ctx.member.id, approvedByOperatorId: ctx.owner.id, approvedAt: new Date(),
        deepLink: "https://app.example.test/grok-bot",
        payload: { escalationId: "blocked-call", type: "call" },
        briefing: { text: "Call notes." }
      }
    });
    const beforeBlocked = calls.length;
    await assert.rejects(owners.retry(blocked.id, ctx.owner, req, artistId), (error) => status(error) === 409 && /do not contact/.test(error.message));
    assert.equal(calls.length, beforeBlocked, "a do-not-contact venue is not dispatched on retry");
  } finally {
    globalThis.fetch = previous;
  }
});

test("retry rejects a fresh dispatch pending row and reclaims one older than two minutes", async () => {
  const ctx = await band("retry-stale");
  const { artistId } = ctx;
  const secret = "s".repeat(40);
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async () => {
    calls.push("fetch");
    return new Response(null, { status: 204 });
  };
  const webhook = new serviceMod.GrokBotEscalationsService(
    prisma,
    { get: (key) => ({ GROKBOT_WEBHOOK_URL: "https://bot.example.test/hooks/storyboard", GROKBOT_WEBHOOK_SECRET: secret })[key] },
    new auditMod.AuditService(prisma),
    {},
    new rulesMod.BandRulesService(prisma)
  );
  const owners = new controllerMod.GrokBotEscalationsController(webhook, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
  const seed = (summary) => client.grokBotEscalation.create({
    data: {
      artistId, kind: "research", summary, status: "failed", lastError: "dispatch pending",
      requestedByOperatorId: ctx.member.id, approvedByOperatorId: ctx.owner.id, approvedAt: new Date(),
      deepLink: "https://app.example.test/grok-bot", payload: { escalationId: "pending", type: "research" },
      briefing: { text: "Research only." }
    }
  });
  try {
    const fresh = await seed("Fresh send");
    await client.grokBotEscalation.update({ where: { id: fresh.id }, data: { payload: { escalationId: fresh.id, type: "research" } } });
    await assert.rejects(owners.retry(fresh.id, ctx.owner, req, artistId), (error) => status(error) === 409);
    assert.equal(calls.length, 0);
    const still = await client.grokBotEscalation.findFirstOrThrow({ where: { id: fresh.id } });
    assert.equal(still.lastError, "dispatch pending");
    assert.equal(still.status, "failed");

    const stale = await seed("Stuck send");
    await client.grokBotEscalation.update({ where: { id: stale.id }, data: { payload: { escalationId: stale.id, type: "research" } } });
    const staleAt = new Date(Date.now() - 180_000);
    await client.$executeRaw`UPDATE "GrokBotEscalation" SET "updatedAt" = ${staleAt} WHERE id = ${stale.id}`;
    const [first, second] = await Promise.allSettled([
      owners.retry(stale.id, ctx.owner, req, artistId),
      owners.retry(stale.id, ctx.owner, req, artistId)
    ]);
    const fulfilled = [first, second].filter((item) => item.status === "fulfilled");
    const rejected = [first, second].filter((item) => item.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(status(rejected[0].reason), 409);
    assert.equal(fulfilled[0].value.status, "sent");
    assert.equal(fulfilled[0].value.lastError, null);
    assert.equal(calls.length, 1);
    const saved = await client.grokBotEscalation.findFirstOrThrow({ where: { id: stale.id } });
    assert.equal(saved.status, "sent");
    assert.equal(saved.lastError, null);
  } finally {
    globalThis.fetch = previous;
  }
});
