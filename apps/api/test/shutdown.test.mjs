import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { buildE2eEnvironment } from "../../../scripts/e2e-environment.mjs";

const load = async (path) => {
  const module = await import(new URL(`../dist/${path}`, import.meta.url).href);
  return module.default ?? module;
};
const [{ closeRedisQuietly, withDeadline, armShutdownDeadline }, { StoryboardQueueService }] = await Promise.all([
  load("common/shutdown.js"), load("queue/storyboard-queue.service.js")
]);

const never = () => new Promise(() => {});
function redisStub(status, quit = async () => "OK") {
  const calls = [];
  return {
    calls, status,
    quit: () => { calls.push("quit"); return quit(); },
    disconnect: () => { calls.push("disconnect"); }
  };
}

test("a Redis client that is not ready is disconnected and never sent QUIT", async () => {
  for (const status of ["wait", "connecting", "connect", "reconnecting", "close", "end"]) {
    const client = redisStub(status, never);
    await closeRedisQuietly(client);
    assert.deepEqual(client.calls, ["disconnect"], status);
  }
  await closeRedisQuietly(undefined);
});

test("a ready client quits, and is disconnected when QUIT hangs or fails", async () => {
  const ready = redisStub("ready");
  await closeRedisQuietly(ready);
  assert.deepEqual(ready.calls, ["quit"]);

  const hung = redisStub("ready", never);
  const started = Date.now();
  await closeRedisQuietly(hung, 50);
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(hung.calls, ["quit", "disconnect"]);

  const failed = redisStub("ready", async () => { throw new Error("closed"); });
  await closeRedisQuietly(failed);
  assert.deepEqual(failed.calls, ["quit", "disconnect"]);
});

test("closing never throws", async () => {
  await assert.doesNotReject(closeRedisQuietly({
    status: "ready",
    quit: () => { throw new Error("sync"); },
    disconnect: () => { throw new Error("sync"); }
  }));
});

test("withDeadline resolves for settled, rejected and stuck work", async () => {
  assert.equal(await withDeadline(Promise.resolve(), 50), true);
  assert.equal(await withDeadline(Promise.reject(new Error("no")), 50), true);
  assert.equal(await withDeadline(never(), 20), false);
});

test("the backstop arms once, and leaves a re-raised signal to the default handler", async () => {
  const signals = new EventEmitter();
  let expired = 0;
  armShutdownDeadline(() => { expired += 1; }, 20, signals);
  assert.equal(expired, 0);
  signals.emit("SIGTERM");
  assert.equal(signals.listenerCount("SIGTERM"), 0);
  signals.emit("SIGINT");
  // The timer is unref'd, so this delay is what keeps the loop alive.
  await delay(100);
  assert.equal(expired, 1);
});

function queueService({ status, close = async () => {} }) {
  const service = new StoryboardQueueService({ get: () => undefined }, {});
  const connection = redisStub(status);
  const forced = [];
  service.connection = connection;
  service.worker = { close: (force) => { forced.push(force); return close(); } };
  service.queue = { close };
  return { service, connection, forced };
}

test("the queue hook force closes without Redis and closes gracefully with it", async () => {
  const down = queueService({ status: "reconnecting" });
  await down.service.onModuleDestroy();
  assert.deepEqual(down.forced, [true]);
  assert.deepEqual(down.connection.calls, ["disconnect"]);

  const up = queueService({ status: "ready" });
  await up.service.onModuleDestroy();
  assert.deepEqual(up.forced, [false]);
  assert.deepEqual(up.connection.calls, ["quit"]);
});

test("the queue hook gives up on a close that never returns", { timeout: 10_000 }, async () => {
  const stuck = queueService({ status: "ready", close: never });
  const started = Date.now();
  await stuck.service.onModuleDestroy();
  assert.ok(Date.now() - started < 3500);
  assert.deepEqual(stuck.connection.calls, ["quit"]);
});

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  server.close();
  await once(server, "close");
  return port;
}

/** Enough of Redis for ioredis to report ready. `stop` takes it away mid-run. */
async function fakeRedis() {
  const sockets = new Set();
  let ready;
  const connected = new Promise((resolve) => { ready = resolve; });
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("data", (chunk) => {
      // Commands arrive as RESP arrays; answer each one in order.
      for (const command of chunk.toString("latin1").split(/(?<=\r\n)(?=\*\d+\r\n)/)) {
        const name = command.split("\r\n")[2]?.toLowerCase();
        if (name === "info") {
          const info = "redis_version:7.2.0\r\nmaxmemory_policy:noeviction\r\nloading:0\r\n";
          socket.write(`$${info.length}\r\n${info}\r\n`);
          ready();
        } else if (name !== "bzpopmin") {
          socket.write("+OK\r\n");
        }
      }
    });
  });
  const port = await listen(server);
  const stop = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  return { port, connected, stop };
}

/** Boots the built API with the queue worker on and times its exit after SIGTERM. */
async function exitAfterSigterm(t, redisPort, beforeSignal = async () => {}) {
  const apiPort = await freePort();
  const child = spawn(process.execPath, ["dist/main.js"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      // Blank provider keys, so a developer's .env cannot reach the child.
      ...buildE2eEnvironment(),
      NODE_ENV: "test",
      SENTRY_DSN: "",
      ENABLE_QUEUE_WORKER: "true",
      API_PORT: String(apiPort),
      API_LISTEN_HOST: "127.0.0.1",
      REDIS_URL: `redis://127.0.0.1:${redisPort}`,
      // Prisma connects on first query, and boot makes none that must succeed.
      DATABASE_URL: "postgresql://storyboard:storyboard@127.0.0.1:1/storyboard_test",
      SESSION_SECRET: "browser-test-session-secret"
    }
  });
  t.after(() => child.kill("SIGKILL"));
  const exited = once(child, "exit");
  let bootLog = "";
  child.stderr?.on("data", (chunk) => { bootLog += chunk; });

  let listening = false;
  for (let attempt = 0; attempt < 250 && !listening && child.exitCode === null; attempt += 1) {
    listening = await fetch(`http://127.0.0.1:${apiPort}/health`).then((r) => r.ok, () => false);
    if (!listening) await delay(100);
  }
  assert.ok(listening, `the API did not start${bootLog ? `: ${bootLog.slice(-2000)}` : ""}`);
  await beforeSignal();

  child.kill("SIGTERM");
  const result = await Promise.race([exited, delay(5000, null, { ref: false })]);
  assert.ok(result, "the API was still running 5 s after SIGTERM");
}

test("SIGTERM exits within 5 s when Redis was never reachable", { timeout: 40_000 }, async (t) => {
  await exitAfterSigterm(t, await freePort());
});

test("SIGTERM exits within 5 s when Redis goes away while the API is up", { timeout: 40_000 }, async (t) => {
  const redis = await fakeRedis();
  t.after(redis.stop);
  await exitAfterSigterm(t, redis.port, async () => {
    await redis.connected;
    await delay(500);
    redis.stop();
    await delay(500);
  });
});
