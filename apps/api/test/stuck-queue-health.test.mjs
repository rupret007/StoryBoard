import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const health = require("../dist/health-release.js");

const { AppController } = require("../dist/app.controller.js");
const { StoryboardQueueService } = require("../dist/queue/storyboard-queue.service.js");

for (const workerEnabled of [false, true]) {
  test(`/api/health with old waiting jobs and ENABLE_QUEUE_WORKER=${workerEnabled}`, async () => {
    const env = { ENABLE_QUEUE_WORKER: String(workerEnabled), STUCK_QUEUE_THRESHOLD_MS: "300000" };
    const service = new StoryboardQueueService({ get: (key) => env[key] }, {});
    service.connection = { status: "ready" };
    if (workerEnabled) service.worker = {};
    service.queue = {
      getJobCounts: async () => ({ waiting: 2 }),
      getJobs: async ([state]) => state === "waiting" ? [{ timestamp: Date.now() - 600_000 }] : []
    };

    const { queue } = await new AppController({}, service).apiHealth();
    assert.equal(queue.waiting, 2);
    assert.equal(queue.stuck, workerEnabled);
    assert.equal(queue.reason, workerEnabled ? "waiting_too_long" : "worker_disabled");
    assert.equal(queue.workerEnabled, workerEnabled);
  });
}

test("stuck queue detection fires within the configured 5 minute threshold", () => {
  const thresholdMs = health.stuckQueueThresholdMs(300000);
  assert.equal(thresholdMs, 300000);
  const started = 1_000_000;
  const healthy = health.detectStuckQueue({
    nowMs: started + 60_000,
    thresholdMs,
    waiting: 2,
    delayed: 0,
    active: 0,
    oldestWaitingAtMs: started,
    oldestActiveAtMs: null,
    lastCompletedAtMs: started,
    workerEnabled: true,
    workerRunning: true
  });
  assert.equal(healthy.stuck, false);

  const stuck = health.detectStuckQueue({
    nowMs: started + thresholdMs,
    thresholdMs,
    waiting: 2,
    delayed: 0,
    active: 0,
    oldestWaitingAtMs: started,
    oldestActiveAtMs: null,
    lastCompletedAtMs: started,
    workerEnabled: true,
    workerRunning: true
  });
  assert.equal(stuck.stuck, true);
  assert.equal(stuck.reason, "waiting_too_long");
});

test("stuck queue alert fires once per episode and stays quiet after recovery", () => {
  let state = { firing: false, lastFiredAtMs: null };
  const first = health.nextStuckQueueAlert(state, true, 1000);
  assert.equal(first.fire, true);
  state = first.state;
  const again = health.nextStuckQueueAlert(state, true, 2000);
  assert.equal(again.fire, false);
  const recovered = health.nextStuckQueueAlert(again.state, false, 3000);
  assert.equal(recovered.fire, false);
  const secondEpisode = health.nextStuckQueueAlert(recovered.state, true, 4000);
  assert.equal(secondEpisode.fire, true);
});

test("queue health snapshot reports depth and failed jobs without payloads", () => {
  const snapshot = health.buildQueueHealthSnapshot({
    workerEnabled: true,
    counts: { waiting: 3, delayed: 1, active: 2, paused: 0, failed: 4, completed: 9 },
    stuck: { stuck: false, reason: null },
    thresholdMs: 300000
  });
  assert.deepEqual(snapshot, {
    workerEnabled: true,
    depth: 6,
    failed: 4,
    waiting: 3,
    active: 2,
    delayed: 1,
    stuck: false,
    thresholdMs: 300000,
    reason: null
  });
  assert.equal(JSON.stringify(snapshot).includes("artistId"), false);
});
