import assert from "node:assert/strict";
import test from "node:test";
import providerProbe from "../dist/llm/provider-probe.js";
const { probe } = providerProbe;

test("probes use only allowlisted model GETs and discard provider diagnostics", async t => {
  const key = "synthetic-sentinel-4321";
  let status = 200;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    return new Response(key, { status });
  });
  assert.equal(await probe("openai", "https://elsewhere.invalid", key), "unsupported");
  assert.equal(calls.length, 0);
  for (const [provider, model, origin] of [
    ["openai", "gpt-5.4-mini", "https://api.openai.com"],
    ["anthropic", "claude-sonnet-4-6", "https://api.anthropic.com"]
  ]) {
    for (const [code, result] of [[200, "connected"], [401, "denied"], [403, "denied"], [404, "unsupported"], [429, "unavailable"], [500, "unavailable"]]) {
      status = code;
      assert.equal(await probe(provider, model, key), result);
      const { url, options } = calls.at(-1);
      assert.equal(url, `${origin}/v1/models/${model}`);
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      assert.equal(options.body, undefined);
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.headers.Authorization, `Bearer ${key}`);
      if (provider === "anthropic") assert.equal(options.headers["anthropic-version"], "2026-10-21");
    }
  }
});
