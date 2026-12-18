import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const { MetricoolAdapter } = createRequire(import.meta.url)("../dist/social/metricool-adapter.js");

const payload = {
  date: "2026-12-19T01:00:00-06:00",
  blogId: "7600605",
  info: JSON.stringify({ text: "Friday.", providers: [{ network: "facebook" }] })
};

test("the paid Metricool adapter does not call the network while it is disabled", async () => {
  let calls = 0;
  const adapter = new MetricoolAdapter({ enabled: false, fetchImpl: async () => { calls += 1; throw new Error("network"); } });
  const result = await adapter.createScheduledPost(payload);
  assert.equal(result.enabled, false);
  assert.equal(result.sent, false);
  assert.equal(calls, 0);
});

test("the paid Metricool adapter posts the validated payload only when enabled", async () => {
  const calls = [];
  const adapter = new MetricoolAdapter({
    enabled: true,
    token: "synthetic-token",
    baseUrl: "https://metricool.example/api",
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), authorization: init.headers.Authorization, body: JSON.parse(init.body) });
      return { ok: true, status: 201, json: async () => ({ id: "mc-99" }) };
    }
  });
  const result = await adapter.createScheduledPost(payload);
  assert.equal(result.sent, true);
  assert.equal(result.id, "mc-99");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].authorization, "Bearer synthetic-token");
  assert.equal(calls[0].body.blogId, "7600605");
  assert.match(calls[0].url, /\/v2\/scheduler\/posts$/);
});
