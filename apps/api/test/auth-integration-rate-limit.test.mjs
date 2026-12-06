import assert from "node:assert/strict";
import test from "node:test";
import cors from "@fastify/cors";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import rateLimit from "../dist/auth/auth-integration-rate-limit.js";

const origin = "https://app.example.test";
const signIn = "/auth/operator/google/start";
const signInCallback = "/auth/operator/google/callback";
const devLogin = "/auth/dev/login";
const connect = "/integrations/google/authorize";
const status = "/integrations/status";
const session = "/auth/me";
const webhooks = [
  "/integrations/stripe/webhook",
  "/integrations/telegram/webhook",
  "/integrations/grokbot/callback"
];

async function setup(t, { devLoginEnabled = false } = {}) {
  const api = new FastifyAdapter().getInstance();
  t.after(() => api.close());
  const calls = new Map();
  let now = 0;
  await api.register(cors, { origin, credentials: true });
  rateLimit.attachAuthIntegrationRateLimit(api, { now: () => now, devLoginEnabled });
  const serve = (path) => () => {
    calls.set(path, (calls.get(path) ?? 0) + 1);
    return { ok: true };
  };
  for (const path of [signIn, signInCallback, devLogin, connect, status, session, "/auth/google/callback", "/health", "/authentication"]) {
    api.get(path, serve(path));
  }
  for (const path of webhooks) api.post(path, serve(path));
  await api.ready();
  return {
    calls,
    advance: (ms) => { now += ms; },
    request: (url, options = {}) => api.inject({ url, remoteAddress: "192.0.2.1", ...options })
  };
}

test("sign-in and connect have independent per-address limits with browser-readable recovery", async (t) => {
  const { request, calls, advance } = await setup(t);
  for (let i = 0; i < 30; i++) {
    assert.equal((await request(`${signIn}?invite=fictional`)).statusCode, 200);
    assert.equal((await request(`${connect}?artistId=example-band`)).statusCode, 200);
  }
  advance(2499);
  for (const path of [signIn, connect]) {
    const limited = await request(path, { headers: { origin } });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.headers["retry-after"], "58");
    assert.equal(limited.headers["cache-control"], "no-store");
    assert.equal(limited.headers["access-control-allow-origin"], origin);
    assert.equal(limited.headers["access-control-allow-credentials"], "true");
    assert.match(limited.headers["access-control-expose-headers"], /retry-after/i);
    assert.equal(limited.json().message, "Too many requests. Wait a moment and try again.");
    assert.equal(calls.get(path), 30);
    assert.equal((await request(path, { remoteAddress: "192.0.2.2" })).statusCode, 200);
  }
  assert.equal((await request(signInCallback)).statusCode, 200);
  assert.equal((await request("/auth/google/callback")).statusCode, 200);
  assert.equal((await request(signIn, { headers: { "x-forwarded-for": "192.0.2.3" } })).statusCode, 429);
  assert.equal((await request(signIn, { method: "HEAD" })).statusCode, 429);
  advance(57_501);
  assert.equal((await request(signIn)).statusCode, 200);
  assert.equal((await request(connect)).statusCode, 200);
});

test("routine session and integration reads have their own larger budgets", async (t) => {
  const { request, calls } = await setup(t);
  for (const path of [status, session]) {
    for (let i = 0; i < 300; i++) assert.equal((await request(path)).statusCode, 200);
    assert.equal((await request(path)).statusCode, 429);
    assert.equal(calls.get(path), 300);
  }
  assert.equal((await request(signIn)).statusCode, 200);
  assert.equal((await request(connect)).statusCode, 200);
});

test("only enabled Dev login has a larger budget for local browser workflows", async (t) => {
  const standard = await setup(t);
  const development = await setup(t, { devLoginEnabled: true });
  for (let i = 0; i < 30; i++) {
    assert.equal((await standard.request(devLogin)).statusCode, 200);
    assert.equal((await development.request(signIn)).statusCode, 200);
  }
  assert.equal((await standard.request(devLogin)).statusCode, 429);
  assert.equal((await development.request(signIn)).statusCode, 429);
  for (let i = 0; i < 300; i++) {
    assert.equal((await development.request(`${devLogin}?invite=fictional`)).statusCode, 200);
  }
  assert.equal((await development.request(devLogin)).statusCode, 429);
  assert.equal(development.calls.get(devLogin), 300);
});

test("provider webhooks, health, route siblings and CORS preflight stay outside these budgets", async (t) => {
  const { request } = await setup(t);
  for (let i = 0; i < 31; i++) {
    for (const path of webhooks) assert.equal((await request(path, { method: "POST" })).statusCode, 200);
    for (const path of ["/health", "/authentication"]) assert.equal((await request(path)).statusCode, 200);
    const preflight = await request(connect, {
      method: "OPTIONS", headers: { origin, "access-control-request-method": "GET" }
    });
    assert.equal(preflight.statusCode, 204);
  }
  assert.equal((await request(connect)).statusCode, 200);
});
