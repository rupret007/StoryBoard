import "reflect-metadata";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
  const handoff = await controller.create({ kind: "research", summary: "Who books here?", venueId: room.id }, ctx.member, req, artistId);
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
