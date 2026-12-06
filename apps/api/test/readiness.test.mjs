import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const controllerMod = await import(
  pathToFileURL(join(dir, "..", "dist", "app.controller.js")).href
);
const { default: { StoryboardQueueService } } = await import(
  pathToFileURL(join(dir, "..", "dist", "queue", "storyboard-queue.service.js")).href
);

function queueService(getJobCounts, redisStatus = "ready") {
  const service = new StoryboardQueueService({ get: () => "false" });
  service.connection = { status: redisStatus };
  service.queue = { getJobCounts };
  return service;
}

test("readiness reports dependency status and queue totals even when the worker is disabled", async () => {
  const queueCounts = {
    waiting: 2, active: 0, delayed: 1, failed: 1, completed: 4,
    paused: 0, prioritized: 0, "waiting-children": 0
  };
  const controller = new controllerMod.AppController(
    { client: { $queryRawUnsafe: async () => [{ "?column?": 1 }] } },
    queueService(async () => queueCounts)
  );

  assert.deepEqual(await controller.ready(), {
    name: "storyboard-api",
    status: "ready",
    database: true,
    redis: true,
    workerEnabled: false,
    workerRunning: false,
    queueCounts
  });
});

test("readiness keeps the existing 503 status for either unavailable dependency", async () => {
  for (const database of [false, true]) {
    let countReads = 0;
    const redis = !database;
    const controller = new controllerMod.AppController(
      { client: { $queryRawUnsafe: async () => {
        if (!database) throw new Error("database offline");
      } } },
      queueService(async () => { countReads += 1; }, redis ? "ready" : "reconnecting")
    );

    await assert.rejects(
      () => controller.ready(),
      (error) => {
        assert.equal(error.getStatus(), 503);
        assert.deepEqual(error.getResponse(), {
          status: "not_ready", database, redis, workerEnabled: false, workerRunning: false, queueCounts: null
        });
        return true;
      }
    );
    assert.equal(countReads, 0);
  }
});

test("a failed count read has a null result and the next readiness request can recover", async (t) => {
  const getJobCounts = t.mock.fn(async () => ({ waiting: 0 }));
  getJobCounts.mock.mockImplementationOnce(async () => {
    throw new Error("queue count error");
  });
  const controller = new controllerMod.AppController(
    { client: { $queryRawUnsafe: async () => [] } },
    queueService(getJobCounts)
  );

  const unavailable = await controller.ready();
  assert.equal(unavailable.status, "ready");
  assert.equal(unavailable.queueCounts, null);
  assert.deepEqual((await controller.ready()).queueCounts, { waiting: 0 });
  assert.equal(getJobCounts.mock.callCount(), 2);
});

test("a stalled queue read has a deadline and polls share the outstanding read", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Promise.withResolvers();
  const getJobCounts = t.mock.fn(async () => ({ waiting: 1 }));
  getJobCounts.mock.mockImplementationOnce(() => pending.promise);
  const service = queueService(getJobCounts);

  const first = service.jobCounts();
  const second = service.jobCounts();
  t.mock.timers.tick(1000);
  assert.deepEqual(await Promise.all([first, second]), [null, null]);
  assert.equal(await service.jobCounts(), null);
  assert.equal(getJobCounts.mock.callCount(), 1);

  pending.resolve({ waiting: 0 });
  await new Promise(setImmediate);

  assert.deepEqual(await service.jobCounts(), { waiting: 1 });
  assert.equal(getJobCounts.mock.callCount(), 2);
});
