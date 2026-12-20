import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Queue } from "bullmq";
import Redis from "ioredis";
import queueModule from "../../dist/queue/storyboard-queue.service.js";
import processorModule from "../../dist/workflow-automation/workflow-job-processor.service.js";
import tokens from "../../dist/booking/booking-replies.tokens.js";

const url = process.env.STORYBOARD_TEST_REDIS_URL;

test("BullMQ completes the other band's sync while one band is stuck and then retries only the failed read", {
  skip: !url && "Set STORYBOARD_TEST_REDIS_URL to disposable Redis",
  timeout: 20000
}, async (t) => {
  const connection = new Redis(url, { maxRetriesPerRequest: null });
  const queue = new Queue(`test-${randomUUID()}`, { connection });
  const calls = [];
  const started = Promise.withResolvers();
  const blocked = Promise.withResolvers();
  const healthy = Promise.withResolvers();
  const recovered = Promise.withResolvers();
  const sync = {
    async sync(artistId) {
      calls.push(artistId);
      if (artistId === "healthy") await started.promise;
      if (artistId === "slow" && calls.filter((id) => id === artistId).length === 1) {
        started.resolve();
        await blocked.promise;
        throw new Error("Forced read failure");
      }
      return { created: 0, failed: 0 };
    }
  };
  const settings = {
    findMany: async () => [{ artistId: "slow" }, { artistId: "healthy" }],
    findFirst: async ({ where }) => where
  };
  const config = { get: () => true };
  const processor = new processorModule.WorkflowJobProcessorService(
    { client: { artistBookingReplySettings: settings } }, null, config, null, null, null, null, null, null, null, null,
    { get: (token) => token === tokens.BOOKING_REPLIES_SYNC ? sync : { prepareScheduled: async () => ({ prepared: 0 }) } }
  );
  const service = new queueModule.StoryboardQueueService(config, processor);
  service.queue = queue;
  const worker = service.createWorker(queue.name, connection);
  t.after(async () => {
    blocked.resolve();
    await worker.close(true);
    await queue.obliterate({ force: true });
    await queue.close();
    await connection.quit();
  });
  worker.on("completed", (job) => (job.data.artistId === "healthy" ? healthy : recovered).resolve(job));
  const parent = { name: "booking-replies.sync", opts: { repeat: { every: 1000 }, prevMillis: 1000 }, data: {} };
  await service.processJob(parent);
  await healthy.promise;
  assert.deepEqual(calls.slice().sort(), ["healthy", "slow"]);
  blocked.resolve();
  const retried = await recovered.promise;
  assert.equal(retried.attemptsMade, 2);
  assert.equal(retried.opts.backoff.type, "exponential");
  await service.processJob(parent);
  assert.equal(await queue.getCompletedCount(), 2);
  assert.equal(await queue.getWaitingCount(), 0);
  assert.deepEqual(calls.sort(), ["healthy", "slow", "slow"]);
});
