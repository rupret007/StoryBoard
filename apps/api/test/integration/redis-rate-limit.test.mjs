import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import limits from "../../dist/common/fixed-window-rate-limiter.js";

test("Redis shares an atomic window across processes and replacement clients", async (t) => {
  if (!process.env.REDIS_URL) { t.skip("REDIS_URL not set in this CI job"); return; }
  const namespace = randomUUID();
  const start = () => {
    const limiter = new limits.RedisFixedWindowRateLimiter(namespace, {
      limit: 5, windowMs: 10000, maxKeys: 100
    }, process.env.REDIS_URL);
    t.after(() => limiter.onModuleDestroy());
    return limiter;
  };
  const clients = [start(), start()];
  const hits = await Promise.all(Array.from({ length: 20 }, (_, i) => clients[i % 2].allow("band-a")));
  assert.equal(hits.filter(Boolean).length, 5);
  for (const client of clients) client.onModuleDestroy();
  const restarted = start();
  assert.equal(await restarted.allow("band-a"), false);
  assert.equal(await restarted.allow("band-b"), true);
  const retry = await restarted.retryAfterSeconds("band-a");
  assert.ok(retry >= 1 && retry <= 10);
});
