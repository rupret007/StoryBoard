import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { PLAN_TIERS, buildProRequiredPayload } = require("@storyboard/shared");
const { PlanService } = require("../dist/plan/plan.service.js");
const { PlanController } = require("../dist/plan/plan.controller.js");
const { reserveAiUsage, AI_LIMIT_UNAVAILABLE } = require("../dist/common/artist-ai-usage.js");
const { SocialWeeklyPlanService } = require("../dist/manager/social-weekly-plan.service.js");

function fixture(env = {}) {
  const plans = new Map([["a", "pro"], ["b", "free"], ["c", "pilot"]]);
  const config = { get: key => env[key] };
  const client = {
    artistPlan: { findUnique: async ({ where: { artistId } }) => plans.has(artistId)
      ? { plan: plans.get(artistId), limits: {} } : null },
    artistAiUsageDaily: { findMany: async ({ where: { artistId, day } }) => {
      assert.equal(day.gte.toISOString(), "2026-12-01T00:00:00.000Z");
      assert.equal(day.lte.toISOString(), "2026-12-20T00:00:00.000Z");
      return [
        { day: day.gte, feature: "manager", calls: 1, inputTokens: 8, outputTokens: 2 },
        { day: day.lte, feature: "manager", calls: artistId === "a" ? 12 : 2, inputTokens: 14, outputTokens: 4 },
        { day: day.lte, feature: "social_caption", calls: 1, inputTokens: 3, outputTokens: 1 }
      ];
    } }
  };
  return { client, config, service: new PlanService({ client }, config) };
}

function denied(feature) {
  return error => {
    assert.equal(error.getStatus(), 402);
    assert.deepEqual(error.getResponse(), buildProRequiredPayload(feature));
    assert.equal(error.getResponse().code, "PRO_PLAN_REQUIRED");
    return true;
  };
}

test("each Pro feature checks the selected band, including pilot and missing grants", async () => {
  const { service } = fixture();
  for (const feature of PLAN_TIERS.PRO.features) {
    await service.assertFeatureEnabled("a", feature);
    await assert.rejects(service.assertFeatureEnabled("b", feature), denied(feature));
    await service.assertFeatureEnabled("c", feature);
    await service.assertFeatureEnabled("missing", feature);
  }
});

test("one UTC snapshot per band isolates usage, prices and grants", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T00:01:00Z") });
  const { service } = fixture();
  const [a, b, c, legacy] = await Promise.all(["a", "b", "c", "missing"].map(id => service.getBandPlan(id)));
  assert.deepEqual([a.tier, b.tier, c.tier, legacy.tier], ["PRO", "FREE", "PRO", "PRO"]);
  assert.deepEqual([a.grandfathered, b.grandfathered, c.grandfathered, legacy.grandfathered], [false, false, true, true]);
  assert.deepEqual([a.priceMonthlyUsd, b.priceMonthlyUsd], [10, 0]);
  assert.equal(a.usage.month.managerCalls, 13);
  assert.deepEqual(b.usage.today, { managerCalls: 2, captionCalls: 1, totalTokens: 22, outputTokens: 5 });
  assert.deepEqual(b.usage.month, { managerCalls: 3, captionCalls: 1, totalTokens: 32, outputTokens: 7 });
  assert.deepEqual(b.features, []);
  assert.equal(b.billingStatus, "waitlist_beta");
  assert.equal(b.limits.managerCalls.daily, 5);
});

test("controller uses only the membership result and propagates denial before reading usage", async () => {
  const reads = [];
  const controller = new PlanController({
    resolveArtistId: async (id, session, header) => {
      assert.equal(id, "operator");
      assert.equal(session.artistId, "b");
      if (header === "a") throw new Error("Forbidden");
      return "b";
    }
  }, { getBandPlan: id => reads.push(id) });
  const args = [{ id: "operator" }, { storyboardSession: { artistId: "b" } }];
  await controller.get(...args);
  await assert.rejects(controller.get(...args, "a"), /Forbidden/);
  assert.deepEqual(reads, ["b"]);
});

test("Free weekly plan writes fail before any draft or approval is saved", async () => {
  const { client } = fixture();
  const service = new SocialWeeklyPlanService({ client });
  await assert.rejects(service.draftPlan("b", {}, {}), denied("batch_weekly_plan"));
  await assert.rejects(service.approvePlan("b", "draft", {}), denied("batch_weekly_plan"));
});

test("daily reservations respect tier, stored limits and isolated operator overrides", async () => {
  const { client, config } = fixture({ AI_QUOTA_OVERRIDES: { a: { managerCalls: 7 } } });
  const remaining = [];
  client.$queryRaw = async (_sql, _id, artistId, feature, calls, left) => {
    remaining.push([artistId, feature, left]);
    return [{ id: "usage", calls }];
  };
  await reserveAiUsage({ client }, config, "b", "manager", 2);
  await reserveAiUsage({ client }, config, "b", "social_caption");
  await reserveAiUsage({ client }, config, "a", "manager");
  client.artistPlan.findUnique = async () => ({ plan: "free", limits: { managerCalls: 4, captionCalls: 0 } });
  await reserveAiUsage({ client }, config, "b", "manager");
  await assert.rejects(reserveAiUsage({ client }, config, "b", "social_caption"), /Daily limit/);
  client.artistPlan.findUnique = async () => { throw Object.assign(new Error(), { code: "P2021" }); };
  await reserveAiUsage({ client }, config, "legacy", "manager");
  client.artistPlan.findUnique = async () => { throw new Error("offline"); };
  await assert.rejects(reserveAiUsage({ client }, config, "b", "manager"), { message: AI_LIMIT_UNAVAILABLE });
  assert.deepEqual(remaining, [
    ["b", "manager", 3], ["b", "social_caption", 2], ["a", "manager", 6],
    ["b", "manager", 3], ["legacy", "manager", 199]
  ]);
});
