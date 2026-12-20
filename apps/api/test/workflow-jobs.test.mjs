import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import jobs from "../dist/queue/workflow-jobs.js";
import queueModule from "../dist/queue/storyboard-queue.service.js";
import admin from "../dist/queue/admin-jobs.controller.js";
import auth from "../dist/auth/auth.service.js";
import prisma from "../dist/prisma/prisma.service.js";

const { StoryboardQueueService } = queueModule;

test("every repeat scan queues scoped jobs and preserves the run window and Dev login stamp on retry", async () => {
  for (const name of Object.keys(jobs.scanIds)) {
    const batches = [];
    const queue = new StoryboardQueueService({}, { scanTargets: async () => ["a:b", "a_b"] });
    queue.queue = { addBulk: async (batch) => batches.push(batch) };
    const parent = { name, data: { originatedFromDevLogin: true }, opts: { repeat: { every: 1000 }, prevMillis: 1000 } };
    await queue.processJob(parent);
    await queue.processJob({ ...parent, timestamp: 9999 });
    await queue.processJob({ ...parent, opts: { ...parent.opts, prevMillis: 2000 } });
    assert.equal(batches[0].length, 2);
    assert.deepEqual(batches[0], batches[1]);
    const ids = [batches[0], batches[2]].flat().map(({ opts }) => opts.jobId);
    assert.equal(new Set(ids).size, 4);
    assert.ok(ids.every((id) => !id.includes(":")));
    for (const child of batches[0]) {
      assert.equal(child.name, name);
      assert.equal(child.data.originatedFromDevLogin, true);
      assert.equal(child.data.windowMs, 1000);
      assert.equal(child.opts.removeOnFail, 500);
      if (name !== "urgent.telegram.scan") {
        assert.equal(child.opts.attempts, 3);
        assert.equal(child.opts.backoff.type, "exponential");
      }
    }
  }
});

test("a stalled delivery cannot repeat an external write, even if old options permit retries", async () => {
  for (const name of ["booking-agent.run", "approval.notify", "urgent.telegram.scan", "social_post_batch", "outbound_email_send_batch"]) {
    assert.equal(jobs.jobOptions(name).attempts, 1);
    let writes = 0;
    const write = async () => { writes++; throw new Error("Unknown outcome"); };
    const queue = new StoryboardQueueService({ get: () => true }, { process: write });
    queue.bookingAgentRunner = write;
    const job = { name, data: { artistId: "a" }, opts: { attempts: 3 } };
    await assert.rejects(queue.processJob({ ...job, attemptsStarted: 1 }), /Unknown outcome/);
    for (const attemptsStarted of [2, 3]) {
      await assert.rejects(queue.processJob({ ...job, attemptsStarted }), /Refusing to repeat/);
    }
    assert.equal(writes, 1);
  }
});

test("GET /admin/jobs checks the session and platform admin before reading only safe failure fields", async (t) => {
  const config = { PLATFORM_ADMIN_EMAIL: "admin@example.test", BOOTSTRAP_OWNER_EMAIL: "owner@example.test" };
  const queue = new StoryboardQueueService({}, {});
  queue.connection = { status: "ready" };
  let reads = 0;
  queue.queue = { getFailed: async (start, end) => {
    reads++;
    assert.deepEqual([start, end], [0, 99]);
    return [
      { name: "invite.send", id: "secret-id", data: { artistId: "band", acceptUrl: "secret-invite", credentials: "secret-token" },
        attemptsMade: 1, finishedOn: 1000, failedReason: "secret-error", stacktrace: ["secret-stack"] },
      { name: "secret-name", data: { artistId: "secret-data" }, attemptsMade: 2 }
    ];
  } };
  const module = await Test.createTestingModule({
    controllers: [admin.AdminJobsController],
    providers: [
      { provide: ConfigService, useValue: { get: (key) => config[key] } },
      { provide: StoryboardQueueService, useValue: { recentFailures: () => queue.recentFailures() } },
      { provide: auth.AuthService, useValue: {
        parseSessionFromRequest: (req) => req.headers.user && { operatorId: req.headers.user },
        loadOperatorOrThrow: async (id) => ({ email: id }), isDevBypassSession: () => false
      } },
      { provide: prisma.PrismaService, useValue: { client: {
        artist: { findMany: async () => [{ id: "band", name: "Example Band" }] }
      } } }
    ]
  }).compile();
  const app = module.createNestApplication(new FastifyAdapter());
  t.after(() => app.close());
  await app.init();
  const read = (user) => app.inject({ method: "GET", url: "/admin/jobs", headers: user ? { user } : {} });
  assert.equal((await read()).statusCode, 401);
  assert.equal((await read("owner@example.test")).statusCode, 403);
  assert.equal(reads, 0);
  const response = await read("admin@example.test");
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["cache-control"], /no-store/);
  assert.deepEqual(response.json(), [
    { band: "Example Band", job: "invite.send", attempts: 1, failedAt: "1970-01-01T00:00:01.000Z" },
    { band: "Unavailable band", job: "Unknown job", attempts: 2, failedAt: null }
  ]);
  delete config.PLATFORM_ADMIN_EMAIL;
  assert.equal((await read("owner@example.test")).statusCode, 200);
  delete config.BOOTSTRAP_OWNER_EMAIL;
  assert.equal((await read("owner@example.test")).statusCode, 403);
});
