import "reflect-metadata";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireTestDatabaseUrl } from "../../../../scripts/test-database.mjs";

const databaseUrl = requireTestDatabaseUrl();
process.env.DATABASE_URL = databaseUrl;
const dir = dirname(fileURLToPath(import.meta.url));
const load = async (path) => {
  const module = await import(pathToFileURL(join(dir, "..", "..", "dist", path)).href);
  return module.default ?? module;
};
const [ { SocialCaptionBudgetService }, { createPrismaClient }] = await Promise.all([
  load("social/social-caption-budget.service.js"),
  load("lib/prisma.js")
]);

const band = randomUUID();
const otherBand = randomUUID();
const clients = [];
function newClient() {
  const client = createPrismaClient();
  clients.push(client);
  return client;
}
const first = newClient();
const second = newClient();
function service(client, limit) {
  return new SocialCaptionBudgetService({
    get: (key) => key === "SOCIAL_CAPTION_DAILY_CALL_LIMIT" ? limit : undefined
  }, { client });
}
function isUnavailable(error) {
  return error?.getStatus?.() === 503;
}
async function todayCalls() {
  const rows = await first.$queryRaw`
    SELECT "calls" FROM "ArtistAiUsageDaily"
    WHERE "artistId" = ${band} AND "feature" = 'social_caption' AND "day" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date
  `;
  return rows[0]?.calls ?? 0;
}

const where = { artistId: { in: [band, otherBand] } };
before(async () => {
  for (const id of [band, otherBand]) {
    await first.artist.create({ data: { id, slug: id, name: "Test band", managerSettings: { create: { aiEnabled: true } } } });
  }
});
beforeEach(async () => {
  await first.artistAiUsageDaily.deleteMany({ where });
});
after(async () => {
  await first.auditEvent.deleteMany({ where });
  await first.artist.deleteMany({ where: { id: where.artistId } });
  await Promise.all(clients.map((client) => client.$disconnect()));
});

test("database integration: concurrent caption reservations across instances cannot exceed the daily cap", async () => {
  const services = [service(first, 7), service(second, 7)];
  const attempts = await Promise.allSettled(Array.from({ length: 40 }, (_, index) => services[index % 2].reserve(band)));
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 7);
  const rejected = attempts.filter((result) => result.status === "rejected");
  assert.equal(rejected.length, 33);
  assert.ok(rejected.every((result) => isUnavailable(result.reason)));
  assert.equal(await todayCalls(), 7);
  await assert.rejects(services[0].reserve(band), isUnavailable);
  await assert.rejects(services[1].reserve(band), isUnavailable);
  assert.equal(await todayCalls(), 7);
});

test("database integration: an exhausted caption allowance persists across new clients and service instances", async () => {
  await service(first, 2).reserve(band);
  await service(second, 2).reserve(band);
  const restarted = newClient();
  await assert.rejects(service(restarted, 2).reserve(band), isUnavailable);
  assert.equal(await todayCalls(), 2);
});

test("database integration: a zero caption cap fails closed without creating usage", async () => {
  await assert.rejects(service(first, 0).reserve(band), isUnavailable);
  await assert.rejects(service(second, "0").reserve(band), isUnavailable);
  assert.equal(await first.artistAiUsageDaily.count({ where }), 0);
});

test("database integration: yesterday's caption calls cannot consume today's UTC allowance", async () => {
  await first.$executeRaw`
    INSERT INTO "ArtistAiUsageDaily" ("id", "artistId", "day", "feature", "calls", "updatedAt")
    VALUES (${randomUUID()}, ${band}, (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 1, 'social_caption', 1000000, CURRENT_TIMESTAMP)
  `;
  const budget = service(first, 2);
  await budget.reserve(band);
  await budget.reserve(band);
  await assert.rejects(budget.reserve(band), isUnavailable);
  assert.equal(await todayCalls(), 2);
  const rows = await first.artistAiUsageDaily.findMany({ where, orderBy: { day: "asc" } });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].calls, 1000000, "past usage remains immutable");
});

test("database integration: the default caption allowance permits exactly 100 daily calls", async () => {
  const budget = service(first, undefined);
  const attempts = await Promise.allSettled(Array.from({ length: 101 }, () => budget.reserve(band)));
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 100);
  const rejected = attempts.filter((result) => result.status === "rejected");
  assert.equal(rejected.length, 1);
  assert.ok(isUnavailable(rejected[0].reason));
  assert.equal(await todayCalls(), 100);
});

test("a capped band cannot call the caption provider or spend another band's slots", async (t) => {
  const { SocialCaptionService } = await load("social/social-caption.service.js");
  const captions = new SocialCaptionService({ get: () => undefined }, service(second, 1));
  const create = t.mock.fn(async () => { throw new Error("offline provider"); });
  const draft = (artistId) => captions.draft({
    artistId, voice: "stalemate", note: "Friday at Example Hall.", mediaKind: "photo"
  }, { responses: { create } });
  await service(first, 1).reserve(band);
  await assert.rejects(draft(band), /Daily limit reached/);
  assert.equal(create.mock.callCount(), 0);
  await assert.rejects(draft(otherBand), /No draft was created/);
  assert.equal(create.mock.callCount(), 1);
  for (const artistId of [band, otherBand]) {
    const rows = await first.artistAiUsageDaily.findMany({ where: { artistId } });
    assert.deepEqual(rows.map(row => [row.artistId, row.feature, row.calls]), [[artistId, "social_caption", 1]]);
  }
});

test("Manager bills both tool turns to the run's band, with call and token caps checked before the SDK", async (t) => {
  const { ManagerService } = await load("manager/manager.service.js");
  const env = {
    OPENAI_ENABLED: true, MANAGER_DAILY_CALL_LIMIT: 2, MANAGER_DAILY_TOKEN_LIMIT: 100,
    AI_QUOTA_OVERRIDES: JSON.stringify({ [otherBand]: { managerCalls: 10, managerTokens: 18 } })
  };
  const manager = new ManagerService({ client: first }, { log: async () => {} }, { get: key => env[key] });
  const create = t.mock.fn(async ({ tools }) => tools ? {
    output: [{ type: "function_call", name: "read_manager_snapshot", call_id: "test" }],
    usage: { input_tokens: 3, output_tokens: 2 }
  } : { output_text: "{}", usage: { input_tokens: 9, output_tokens: 4 } });
  manager.openAiClient = () => ({ responses: { create } });
  for (const artistId of [band, otherBand]) {
    const brief = () => manager.generateBrief(artistId, "daily", "test", null);
    const run = await brief();
    assert.equal(run.artistId, artistId);
    assert.deepEqual([run.inputTokens, run.outputTokens], [12, 6]);
    const rows = await second.artistAiUsageDaily.findMany({ where: { artistId } });
    assert.deepEqual(rows.map(row => [row.artistId, row.feature, row.calls, row.inputTokens, row.outputTokens]),
      [[artistId, "manager", 2, run.inputTokens, run.outputTokens]]);
    create.mock.resetCalls();
    await assert.rejects(brief(), /Daily limit reached/);
    await assert.rejects(manager.answerRecordedQuestion(artistId, "Anything?", []), /Daily limit reached/);
    assert.equal(create.mock.callCount(), 0);
  }
});

test("plan limits, replay-safe token receipts and monthly exports stay with the active band", async () => {
  const { reserveAiUsage } = await load("common/artist-ai-usage.js");
  const { UsageController } = await load("usage.controller.js");
  const { MembershipService } = await load("auth/membership.service.js");
  const { RolePolicyService } = await load("auth/role-policy.service.js");
  const { appendUsage } = await load("common/usage-event.js");
  const prisma = { client: first };
  const controller = new UsageController(prisma, new MembershipService(prisma), new RolePolicyService(prisma));
  const operator = await first.operator.create({ data: { email: `${band}@example.test` } });
  try {
    const plan = await first.artistPlan.create({ data: { artistId: band, limits: { managerTokens: 5, captionCalls: 0 } } });
    assert.equal(plan.plan, "pilot");
    await assert.rejects(service(first, 10).reserve(band), /Daily limit reached/);
    await service(first, 10).reserve(otherBand);
    const reserve = (artistId) => reserveAiUsage(prisma, { get: () => undefined }, artistId, "manager");
    const record = await reserve(band);
    await Promise.all([record({ input_tokens: 3, output_tokens: 2 }), record({ input_tokens: 3, output_tokens: 2 })]);
    await assert.rejects(reserve(band), /Daily limit reached/);
    await (await reserve(otherBand))({ input_tokens: 8, output_tokens: 3 });
    const counters = await first.artistAiUsageDaily.findMany({ where: { artistId: band } });
    assert.deepEqual(counters.map(r => [r.feature, r.calls, r.inputTokens, r.outputTokens]), [["manager", 1, 3, 2]]);
    const event = await first.usageEvent.findFirstOrThrow({ where: { artistId: band, kind: "ai_tokens", quantity: 5 } });
    await assert.rejects(first.usageEvent.update({ where: { id: event.id }, data: { quantity: 6 } }), /append-only/);
    await assert.rejects(first.usageEvent.delete({ where: { id: event.id } }), /append-only/);

    // Identical source keys in separate bands must not suppress each other.
    const draft = { kind: "draft_created", feature: "=test", quantity: 1, idempotencyKey: "same-key", occurredAt: new Date("2025-06-01Z") };
    const write = (artistId) => first.$transaction(tx => appendUsage(tx, { ...draft, artistId }));
    assert.equal(await write(band), true);
    assert.equal(await write(band), false);
    assert.equal(await write(otherBand), true);
    const csv = (artistId) => controller.export({ artistId, month: "2025-06" }, operator, {});
    await first.artistMembership.createMany({ data: [
      { operatorId: operator.id, artistId: band, role: "owner" },
      { operatorId: operator.id, artistId: otherBand, role: "member" }
    ] });
    assert.equal(await csv(band), `artistId,occurredAt,kind,feature,quantity\r\n"${band}","2025-06-01T00:00:00.000Z","draft_created","'=test","1"\r\n`);
    await assert.rejects(csv(otherBand), /Owner only/);
    await assert.rejects(csv(randomUUID()), /Not a member/);
  } finally {
    await first.operator.delete({ where: { id: operator.id } });
    await first.artistPlan.deleteMany({ where: { artistId: band } });
  }
});
