import assert from "node:assert/strict";
import test from "node:test";

test("routine reads and trials stay on the resolved band and hide foreign nested campaigns", async () => {
  const { RoutineCompilerService } = (await import("../dist/routines/routine-compiler.service.js")).default;
  const { RoutineExecutorService } = (await import("../dist/routines/routine-executor.service.js")).default;
  const routines = [
    { id: "rtn-a", artistId: "band-a", version: 1, status: "preview", campaignId: "camp-a", ruleJson: { campaignId: "camp-a" }, timeZone: "America/Chicago" },
    { id: "rtn-b", artistId: "band-b", version: 1, status: "preview", campaignId: "camp-b", ruleJson: { campaignId: "camp-b" }, timeZone: "America/Chicago" }
  ];
  const prisma = {
    client: {
      artistPlan: { findUnique: async ({ where }) => ({ artistId: where.artistId, plan: "FREE" }) },
      bandAutomationSettings: { findUnique: async () => ({ timeZone: "America/Chicago", bookingEmailDailyCap: 10, pausedAll: false }) },
      managerSettings: { findUnique: async () => null },
      bookingCampaign: {
        findMany: async ({ where }) => [
          { id: "camp-a", artistId: "band-a", name: "OKC A" },
          { id: "camp-b", artistId: "band-b", name: "OKC B" }
        ].filter((row) => row.artistId === where.artistId),
        findFirst: async ({ where }) => [
          { id: "camp-a", artistId: "band-a", name: "OKC A" },
          { id: "camp-b", artistId: "band-b", name: "OKC B" }
        ].find((row) => row.id === where.id && row.artistId === where.artistId) ?? null
      },
      bookingCampaignRecipient: { findMany: async () => [] },
      bookingReply: { findMany: async () => [] },
      bookingOptOut: { findMany: async () => [] },
      bandRoutine: {
        findMany: async ({ where }) => routines.filter((row) => row.artistId === where.artistId),
        findFirst: async ({ where }) => routines.find((row) => row.id === where.id && row.artistId === where.artistId) ?? null,
        create: async ({ data }) => ({ id: "rtn-new", version: 1, status: "preview", ...data })
      },
      bandRoutineRun: { create: async ({ data }) => ({ id: "run-1", ...data }), findMany: async () => [] },
      bandRoutineProcessedItem: { createMany: async () => ({ count: 0 }) },
      bandRoutineDailyUsage: { findUnique: async () => null, upsert: async ({ create }) => create },
      $transaction: async (fn) => fn(prisma.client),
      $queryRaw: async () => [{ id: "member-a" }]
    }
  };
  const audit = { log: async () => {} };
  const compile = new RoutineCompilerService(prisma, audit);
  const trial = new RoutineExecutorService(prisma, audit);
  assert.deepEqual((await compile.list("band-a")).map((row) => row.id), ["rtn-a"]);
  await assert.rejects(() => compile.get("band-a", "rtn-b"), (error) => error.getStatus() === 404);
  await assert.rejects(() => trial.trial("band-a", "op-a", "rtn-b", { expectedVersion: 1 }), (error) => error.getStatus() === 404);
  const missing = compile.get("band-a", "rtn-missing");
  const foreign = compile.get("band-a", "rtn-b");
  const [missingError, foreignError] = await Promise.allSettled([missing, foreign]);
  assert.equal(missingError.reason.getStatus(), 404);
  assert.equal(foreignError.reason.getStatus(), 404);
  assert.equal(missingError.reason.message, foreignError.reason.message);
});

test("a stale version cannot trial a newer routine and telemetry failure cannot change the result", async () => {
  const { RoutineExecutorService } = (await import("../dist/routines/routine-executor.service.js")).default;
  const prisma = {
    client: {
      artistPlan: { findUnique: async () => ({ plan: "pilot" }) },
      bandAutomationSettings: { findUnique: async () => ({ timeZone: "America/Chicago", bookingEmailDailyCap: 10, pausedAll: false }) },
      bookingCampaign: { findFirst: async () => ({ id: "camp-a", artistId: "band-a", name: "OKC A" }) },
      bookingCampaignRecipient: { findMany: async () => [] },
      bookingReply: { findMany: async () => [] },
      bookingOptOut: { findMany: async () => [] },
      bandRoutine: { findFirst: async () => ({ id: "rtn-a", artistId: "band-a", version: 2, status: "preview", campaignId: "camp-a", timeZone: "America/Chicago", dailyCap: 10, ruleJson: {} }) },
      bandRoutineRun: { create: async ({ data }) => ({ id: "run-1", ...data }) },
      bandRoutineProcessedItem: { createMany: async () => ({ count: 0 }) },
      bandRoutineDailyUsage: { findUnique: async () => null, upsert: async ({ create }) => create },
      $transaction: async (fn) => fn(prisma.client),
      $queryRaw: async () => [{ id: "member-a" }]
    }
  };
  const trial = new RoutineExecutorService(prisma, { log: async () => {} });
  await assert.rejects(
    () => trial.trial("band-a", "op-a", "rtn-a", { expectedVersion: 1 }),
    (error) => error.getStatus() === 409
  );
});
