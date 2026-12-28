import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";
import prismaMod from "../../dist/lib/prisma.js";
import auditMod from "../../dist/audit/audit.service.js";
import approvalsMod from "../../dist/approvals/approvals.service.js";
import operationsMod from "../../dist/operations/operations.service.js";
import promotionMod from "../../dist/operations/show-promotion.service.js";
import commandsMod from "../../dist/commands/commands.service.js";
import weeklyMod from "../../dist/manager/social-weekly-plan.service.js";
import weeklyControllerMod from "../../dist/manager/social-weekly-plan.controller.js";
import analyticsMod from "../../dist/observability/analytics.service.js";
import adaptersMod from "../../dist/integrations/adapters/mock/mock-adapters.js";

process.env.DATABASE_URL = requireTestDatabaseUrl();
const { mockAdapters } = adaptersMod;
const MIGRATION = new URL("../../../../prisma/migrations/20261227190000_band_progress_saved_drafts/migration.sql", import.meta.url);

async function setup(t) {
  const client = prismaMod.createPrismaClient();
  const prisma = { client };
  const suffix = randomUUID().slice(0, 8);
  const artist = await client.artist.create({ data: { name: "Midnight Pines", slug: `example-progress-${suffix}` } });
  const people = [];
  for (const name of ["Jo", "Sam"]) {
    const row = await client.operator.create({ data: { name, email: `${name.toLowerCase()}-${suffix}@example.test` } });
    await client.artistMembership.create({ data: { artistId: artist.id, operatorId: row.id, role: "owner" } });
    people.push(row);
  }
  t.after(async () => {
    await client.auditEvent.deleteMany({ where: { artistId: artist.id } });
    await client.artist.delete({ where: { id: artist.id } });
    await client.operator.deleteMany({ where: { id: { in: people.map(({ id }) => id) } } });
    await client.$disconnect();
  });
  const sent = [];
  const analytics = new analyticsMod.AnalyticsService(
    { get: (key) => key === "POSTHOG_KEY" ? "test" : undefined }, prisma,
    () => ({ capture: (message) => sent.push(message), shutdown: async () => {} })
  );
  const audit = new auditMod.AuditService(prisma);
  const registry = { resolveForArtist: async () => mockAdapters };
  const approvals = new approvalsMod.ApprovalsService(prisma, audit, registry, { enqueueApprovalNotify: async () => {} },
    undefined, undefined, analytics);
  const settle = async () => { while (analytics.inFlight.size) await Promise.all([...analytics.inFlight]); return sent; };
  const message = (event, person) => ({ distinctId: person.id, event, properties: { band_id: artist.id, is_demo: false } });
  return { client, prisma, artistId: artist.id, people, audit, approvals, analytics, registry, settle, message };
}

const show = (title, day) => ({
  type: "gig", status: "confirmed", title, currency: "USD", timezone: "America/Chicago",
  startsAt: `2030-06-${day}T00:30:00.000Z`, locationName: "Example Hall"
});

test("drafts saved for a confirmed show are the band's first social draft, once", async (t) => {
  const f = await setup(t);
  const [jo, sam] = f.people;
  const operations = new operationsMod.OperationsService(f.prisma, f.audit, f.approvals);
  await operations.createEvent(f.artistId, { ...show("Hold night", 16), status: "hold" }, jo.email, jo.id);
  assert.deepEqual(await f.settle(), [], "a hold has no drafts");
  await operations.createEvent(f.artistId, show("Kazoo night", 17), jo.email, jo.id);
  assert.deepEqual(await f.settle(), [f.message("first_social_draft", jo)]);
  await operations.createEvent(f.artistId, show("Second night", 18), sam.email, sam.id);
  assert.deepEqual(await f.settle(), [f.message("first_social_draft", jo)]);
});

test("Request approval on Promote this show records the first social draft when nothing was prepared", async (t) => {
  const f = await setup(t);
  const [jo, sam] = f.people;
  const promotion = new promotionMod.ShowPromotionService(f.prisma, f.approvals, f.audit);
  const event = await f.client.bandEvent.create({ data: { artistId: f.artistId, ...show("Quiet night", 19) } });
  const now = new Date("2030-05-01T12:00:00Z");
  await assert.rejects(promotion.prepare(f.artistId, event.id, { expectedRevision: "0".repeat(64), details: {} }, jo, now), { status: 409 });
  assert.deepEqual(await f.settle(), [], "a refused save is not a draft");
  for (const person of [jo, sam]) {
    const { revision } = await promotion.get(f.artistId, event.id, now);
    await promotion.prepare(f.artistId, event.id, { expectedRevision: revision, details: { venueHandle: person === jo ? "@one" : "@two" } }, person, now);
  }
  assert.deepEqual(await f.settle(), [f.message("first_social_draft", jo)]);
});

test("venue emails Duder drafts are the first booking draft, but not when there was no venue", async (t) => {
  const f = await setup(t);
  const [jo, sam] = f.people;
  const commands = new commandsMod.CommandsService(f.prisma, f.audit, f.approvals, {}, f.registry, {});
  const ask = (person) => commands.execute(f.artistId, { intent: "draft_venue_outreach" }, person.email, person.id);
  await ask(jo);
  assert.deepEqual(await f.settle(), []);
  const venue = await f.client.venue.create({ data: { artistId: f.artistId, name: "Example Hall", city: "Austin" } });
  await f.client.contact.create({ data: { artistId: f.artistId, venueId: venue.id, fullName: "Robin", email: "robin@example.test" } });
  await ask(jo);
  await ask(sam);
  assert.deepEqual(await f.settle(), [f.message("first_booking_draft", jo)]);
});

test("an empty week is not a campaign plan; the first week with something in it is", async (t) => {
  const f = await setup(t);
  const [jo, sam] = f.people;
  const plans = new weeklyMod.SocialWeeklyPlanService(f.prisma, f.audit);
  const controller = new weeklyControllerMod.SocialWeeklyPlanController(
    { resolveArtistId: async () => f.artistId }, { assertCanMutateWorkflow: async () => {} }, plans, f.analytics);
  const draft = (person) => controller.draft({}, person, { storyboardSession: null }, f.artistId);
  const empty = await draft(jo);
  assert.deepEqual(empty.plans.map((plan) => plan.items.length), [0]);
  assert.deepEqual(await f.settle(), []);
  await f.client.bandEvent.create({ data: { artistId: f.artistId, ...show("Soon", 20), startsAt: new Date(Date.now() + 3 * 86_400_000) } });
  const filled = await draft(jo);
  assert.ok(filled.plans.some((plan) => plan.items.length > 0), "the plan has something in it");
  await draft(sam);
  assert.deepEqual(await f.settle(), [f.message("first_campaign_plan", jo)]);
});

test("the migration marks bands that already have such drafts, and no others", async (t) => {
  const f = await setup(t);
  const add = (actionType, payload) => f.client.approvalRequest.create({
    data: { artistId: f.artistId, title: "Example", actionType, payload, status: "pending", proposedBy: "jo@example.test" }
  });
  const run = async () => {
    const insert = readFileSync(MIGRATION, "utf8").match(/INSERT INTO[\s\S]*?;/)[0];
    await f.client.$executeRawUnsafe(insert);
    return (await f.client.bandProgressEvent.findMany({ where: { artistId: f.artistId }, orderBy: { event: "asc" } })).map(({ event }) => event);
  };
  await add("outbound_email_batch", { drafts: [], proposedInCommand: true });
  await add("outbound_email_batch", { drafts: [{ message: {} }] });
  assert.deepEqual(await run(), []);
  await add("outbound_email_batch", { drafts: [{ message: {} }], proposedInCommand: true });
  await add("show_promotion_review", {});
  assert.deepEqual(await run(), ["first_booking_draft", "first_social_draft"]);
  assert.deepEqual(await run(), ["first_booking_draft", "first_social_draft"]);
});

test("two members asking Duder together leave one pending draft for the same venue", async (t) => {
  const f = await setup(t);
  const { artistId, client } = f;
  const commands = new commandsMod.CommandsService(f.prisma, f.audit, f.approvals, {}, f.registry, {});
  const venue = await client.venue.create({ data: { artistId, name: "River Hall", city: "Austin" } });
  await client.contact.create({ data: { artistId, venueId: venue.id, fullName: "Robin", email: "robin@river.test" } });
  const replies = await Promise.all(f.people.map(person =>
    commands.execute(artistId, { intent: "draft_venue_outreach" }, person.email, person.id)));
  const pending = await client.approvalRequest.findMany({ where: { artistId, status: "pending", actionType: "outbound_email_batch" } });
  assert.deepEqual(pending.flatMap(row => row.payload.drafts.map(draft => draft.venueId)), [venue.id]);
  assert.deepEqual(replies.flatMap(({ result }) => result.approvalId ? [result.approvalId] : []), [pending[0].id]);
  assert.equal((await f.settle()).length, 1);
});
