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
