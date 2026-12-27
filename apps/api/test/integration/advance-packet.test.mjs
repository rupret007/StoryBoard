import { reviewed as afterReview } from "../helpers/approval-review.mjs";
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
const [prismaMod, auditMod, serviceMod, controllerMod, membershipMod, rolesMod, approvalsMod] = await Promise.all([
  load("lib/prisma.js"),
  load("audit/audit.service.js"),
  load("operations/advance-packet.service.js"),
  load("operations/advance-packet.controller.js"),
  load("auth/membership.service.js"),
  load("auth/role-policy.service.js"),
  load("approvals/approvals.service.js")
]);

const client = prismaMod.createPrismaClient();
const prisma = { client };
const audit = new auditMod.AuditService(prisma);
const draftedEmail = [];
const approvals = new approvalsMod.ApprovalsService(prisma, audit, { resolveForArtist: async () => ({ gmailSimulation: true, gmail: {
  mode: "mock", async draftMessage(message) {
    draftedEmail.push(message);
    return { draftId: "example-draft", preview: "Example Gmail draft" };
  }, async sendMessage() { throw new Error("Email sending must not run on an advance approval"); }
} }) }, { enqueueApprovalNotify: async () => undefined });
const service = new serviceMod.AdvancePacketService(prisma, audit, approvals);
const controller = new controllerMod.AdvancePacketController(service, new membershipMod.MembershipService(prisma), new rolesMod.RolePolicyService(prisma));
const created = { artists: [], operators: [] };
after(async () => {
  await client.auditEvent.deleteMany({ where: { artistId: { in: created.artists } } });
  await client.artist.deleteMany({ where: { id: { in: created.artists } } });
  await client.operator.deleteMany({ where: { id: { in: created.operators } } });
  await client.$disconnect();
});

const status = (error) => error?.getStatus?.();
const req = {};

async function operator(artistId, role) {
  const row = await client.operator.create({ data: { email: `${role}-${randomUUID().slice(0, 8)}@example.com` } });
  created.operators.push(row.id);
  await client.artistMembership.create({ data: { artistId, operatorId: row.id, role } });
  return { id: row.id, email: row.email, name: null };
}

async function show(label) {
  const artist = await client.artist.create({ data: { name: "Example Band", slug: `example-adv-${label}-${randomUUID().slice(0, 8)}` } });
  created.artists.push(artist.id);
  await client.managerSettings.create({ data: { artistId: artist.id, timezone: "America/Chicago" } });
  const owner = await operator(artist.id, "owner");
  const venue = await client.venue.create({ data: { artistId: artist.id, name: "Example Hall", city: "Example City" } });
  await client.contact.create({ data: { artistId: artist.id, venueId: venue.id, fullName: "Example Booker", role: "Booker", email: `booker-${label}@example.com`, phone: "000-0000" } });
  const event = await client.bandEvent.create({ data: {
    artistId: artist.id, venueId: venue.id, title: "Example Night", type: "gig", status: "confirmed", timezone: "America/Chicago",
    startsAt: new Date("2027-01-16T02:00:00.000Z"), loadInAt: new Date("2027-01-15T23:00:00.000Z"), address: "1 Example St"
  } });
  const deal = await client.dealOffer.create({ data: {
    artistId: artist.id, eventId: event.id, title: "Example deal", status: "accepted", acceptedAt: new Date(),
    offerAmountMinor: 80000, depositMinor: 20000, depositDueAt: new Date("2027-01-05T18:00:00.000Z"), balanceDueAt: new Date("2027-01-16T03:00:00.000Z")
  } });
  return { artistId: artist.id, owner, venue, event, deal };
}

test("members draft, owners approve the exact draft, a change sends it back to draft, and nothing is sent", async () => {
  const ctx = await show("flow");
  const { artistId, owner, event } = ctx;
  const viewer = await operator(artistId, "viewer");
  const member = await operator(artistId, "member");

  let view = await controller.get(event.id, viewer, req, artistId);
  assert.equal(view.packet, null);
  assert.equal(view.preview.title, "Advance: Example Night");
  assert.ok(view.preview.text.includes("Booker: Example Booker"));
  assert.equal(JSON.stringify(view).includes("@example.com") || JSON.stringify(view).includes("000-0000"), false, "names and roles only");

  await assert.rejects(controller.generate(event.id, viewer, req, artistId), (error) => status(error) === 403);
  view = await controller.generate(event.id, member, req, artistId);
  assert.equal(view.packet.status, "draft");
  assert.equal(view.packet.stale, false, "a saved packet matches a fresh build after the JSONB round trip");
  const draftAt = view.packet.updatedAt;

  await assert.rejects(controller.approve(event.id, { expectedUpdatedAt: draftAt }, member, req, artistId), (error) => status(error) === 403);
  await assert.rejects(controller.approve(event.id, {}, owner, req, artistId), (error) => status(error) === 400);
  await assert.rejects(controller.approve(event.id, { expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }, owner, req, artistId), (error) => status(error) === 409);
  view = await controller.approve(event.id, { expectedUpdatedAt: draftAt }, owner, req, artistId);
  assert.equal(view.packet.status, "approved");

  view = await controller.generate(event.id, member, req, artistId);
  assert.equal(view.packet.status, "approved", "regenerating an unchanged packet keeps the approval");

  await client.bandEvent.update({ where: { id: event.id }, data: { parkingNotes: "Alley behind the room" } });
  view = await controller.get(event.id, viewer, req, artistId);
  assert.equal(view.packet.stale, true);
  await assert.rejects(controller.approve(event.id, { expectedUpdatedAt: view.packet.updatedAt }, owner, req, artistId), (error) => status(error) === 409);
  view = await controller.generate(event.id, member, req, artistId);
  assert.deepEqual([view.packet.status, view.packet.stale, view.packet.approvedAt], ["draft", false, null]);
  assert.ok(view.packet.content.text.includes("Parking: Alley behind the room"));

  const actions = (await client.auditEvent.findMany({ where: { artistId, aggregateId: event.id }, orderBy: { createdAt: "asc" } })).map((row) => row.action);
  assert.deepEqual(actions, ["advance_packet.generated", "advance_packet.approved", "advance_packet.generated"]);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 0, "no approval request, draft or send is created");
});

test("payment reminders reuse the deal's deposit task, follow date changes while open, and are idempotent", async () => {
  const ctx = await show("pay");
  const { artistId, event, deal } = ctx;
  const member = await operator(artistId, "member");
  const viewer = await operator(artistId, "viewer");
  const deposit = await client.task.create({ data: { artistId, eventId: event.id, title: "Check the deposit arrived", sourceKey: `deal-flow:${deal.id}:deposit`, dueAt: deal.depositDueAt } });

  await assert.rejects(controller.reminders(event.id, viewer, req, artistId), (error) => status(error) === 403);
  let result = await controller.reminders(event.id, member, req, artistId);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.tasks.map((task) => [task.kind, task.created, task.updated]), [["deposit", false, true], ["balance", true, false]]);
  assert.equal(result.tasks[0].taskId, deposit.id, "the deposit task from accepting the deal is reused");
  assert.equal(result.tasks[0].title, "Check the deposit arrived: $200.00 due Tue, Jan 5, 2027 (Example Night)");
  assert.equal(result.tasks[1].title, "Check the balance arrived: $600.00 due Fri, Jan 15, 2027 (Example Night)");

  result = await controller.reminders(event.id, member, req, artistId);
  assert.deepEqual(result.tasks.map((task) => [task.created, task.updated]), [[false, false], [false, false]]);

  await client.task.update({ where: { id: deposit.id }, data: { status: "done" } });
  await client.dealOffer.update({ where: { id: deal.id }, data: { depositDueAt: new Date("2027-01-07T18:00:00.000Z"), balanceDueAt: new Date("2027-01-17T03:00:00.000Z") } });
  result = await controller.reminders(event.id, member, req, artistId);
  assert.deepEqual(result.tasks.map((task) => [task.kind, task.updated, task.status]), [["deposit", false, "done"], ["balance", true, "todo"]], "a done task is left alone");
  assert.equal(result.tasks[1].dueAt, "2027-01-17T03:00:00.000Z");

  const [a, b] = await Promise.all([controller.reminders(event.id, member, req, artistId), controller.reminders(event.id, member, req, artistId)]);
  assert.deepEqual(a.tasks.map((task) => task.taskId), b.tasks.map((task) => task.taskId));
  assert.equal(await client.task.count({ where: { artistId } }), 2);
  assert.equal(await client.auditEvent.count({ where: { artistId, action: "advance_packet.payment_reminders" } }), 2);
});

test("another band's show is not found, and a cancelled show refuses changes", async () => {
  const ctx = await show("iso");
  const other = await show("iso-other");
  await assert.rejects(controller.get(other.event.id, ctx.owner, req, ctx.artistId), (error) => status(error) === 404);
  await assert.rejects(controller.generate(other.event.id, ctx.owner, req, ctx.artistId), (error) => status(error) === 404);
  await assert.rejects(controller.reminders(other.event.id, ctx.owner, req, ctx.artistId), (error) => status(error) === 404);
  await client.bandEvent.update({ where: { id: ctx.event.id }, data: { status: "cancelled" } });
  await assert.rejects(controller.generate(ctx.event.id, ctx.owner, req, ctx.artistId), (error) => status(error) === 400);
  await assert.rejects(controller.reminders(ctx.event.id, ctx.owner, req, ctx.artistId), (error) => status(error) === 400);
  assert.equal(await client.advancePacket.count({ where: { artistId: { in: [ctx.artistId, other.artistId] } } }), 0);
  assert.equal(await client.task.count({ where: { artistId: { in: [ctx.artistId, other.artistId] } } }), 0);
});

test("confirmed shows can print the packet, draft only missing logistics, and apply reviewed reply details", async () => {
  const { artistId, owner, event } = await show("reply");
  const member = await operator(artistId, "member");
  const viewer = await operator(artistId, "viewer");
  const pdf = await service.pdf(artistId, event.id);
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.match(pdf.toString(), /\/Count 1/);
  await assert.rejects(controller.prepareEmail(event.id, viewer, req, artistId), (error) => status(error) === 403);
  const prepared = await controller.prepareEmail(event.id, member, req, artistId);
  assert.equal(prepared.status, "pending");
  assert.deepEqual(await controller.prepareEmail(event.id, member, req, artistId), prepared);
  const row = await client.approvalRequest.findUniqueOrThrow({ where: { id: prepared.id } });
  assert.match(row.payload.drafts[0].message.body, /What time is soundcheck\?/);
  assert.doesNotMatch(row.payload.drafts[0].message.body, /load-in|address|deposit|fee|merch split/i);
  assert.equal(draftedEmail.length, 0);
  await assert.rejects(afterReview(approvals, owner.id).executeApproved(artistId, prepared.id, owner.email));
  await afterReview(approvals, owner.id).approve(artistId, prepared.id, owner.email, owner.id);
  await afterReview(approvals, owner.id).executeApproved(artistId, prepared.id, owner.email, { actorOperatorId: owner.id });
  assert.equal(draftedEmail.length, 1);

  const body = "Soundcheck: 6 PM\nGuest list: 4 names\nMerch split: 80/20";
  const preview = await controller.previewReply(event.id, { body }, member, req, artistId);
  assert.equal(preview.updates.soundcheckAt, "2027-01-16T00:00:00.000Z");
  assert.deepEqual(preview.manual, ["Merch split: 80/20"]);
  assert.equal((await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } })).soundcheckAt, null);
  await assert.rejects(controller.applyReply(event.id, { body: body.replace("4 names", "5 names"), review: preview.review }, member, req, artistId), (error) => status(error) === 409);
  const result = await controller.applyReply(event.id, { body, review: preview.review }, member, req, artistId);
  assert.deepEqual(result, { applied: 2 });
  const saved = await client.bandEvent.findUniqueOrThrow({ where: { id: event.id } });
  assert.equal(saved.guestListNotes, "4 names");
  assert.equal(saved.soundcheckAt.toISOString(), "2027-01-16T00:00:00.000Z");
  assert.equal(saved.guaranteeMinor, null);
  await assert.rejects(controller.applyReply(event.id, { body, review: preview.review }, member, req, artistId), (error) => status(error) === 409);

  const fresh = await controller.prepareEmail(event.id, member, req, artistId);
  assert.notEqual(fresh.id, prepared.id);
  await afterReview(approvals, owner.id).approve(artistId, fresh.id, owner.email, owner.id);
  await client.venue.updateMany({ where: { artistId, id: saved.venueId }, data: { doNotContact: true } });
  await assert.rejects(afterReview(approvals, owner.id).executeApproved(artistId, fresh.id, owner.email, { actorOperatorId: owner.id }));
  assert.equal(draftedEmail.length, 1);
});

test("explicit preparation replaces a rejected advance email with one new pending approval", async () => {
  const { artistId, owner, event } = await show("replacement");
  const prepare = () => controller.prepareEmail(event.id, owner, req, artistId);
  const draftCount = draftedEmail.length;
  const original = await prepare();
  await afterReview(approvals, owner.id).reject(artistId, original.id, owner.email, "Review again", owner.id);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 1);

  const replacements = await Promise.all([prepare(), prepare()]);
  const [replacement] = replacements;
  assert.notEqual(replacement.id, original.id);
  assert.equal(replacement.status, "pending");
  assert.deepEqual(replacements[1], replacement);
  const rejected = await client.approvalRequest.findUniqueOrThrow({ where: { id: original.id } });
  const pending = await client.approvalRequest.findUniqueOrThrow({ where: { id: replacement.id } });
  assert.equal(rejected.status, "rejected");
  assert.deepEqual(pending.payload.drafts, rejected.payload.drafts);
  await assert.rejects(afterReview(approvals, owner.id).executeApproved(artistId, replacement.id, owner.email));
  assert.equal(draftedEmail.length, draftCount);

  await afterReview(approvals, owner.id).reject(artistId, replacement.id, owner.email, "Review again", owner.id);
  const next = await prepare();
  assert.notEqual(next.id, replacement.id);
  assert.deepEqual(await prepare(), next);
  await afterReview(approvals, owner.id).approve(artistId, next.id, owner.email, owner.id);
  await afterReview(approvals, owner.id).executeApproved(artistId, next.id, owner.email, { actorOperatorId: owner.id });
  assert.equal(draftedEmail.length, draftCount + 1);
  assert.equal(await client.approvalRequest.count({ where: { artistId } }), 3);
});
