import assert from "node:assert/strict";
import test from "node:test";
import { buildSentryIssuesRequest, interpretSentryResponse, runSentryCheck } from "../smoke/sentry-check.mjs";

const TOKEN = "fake-token-value";
const env = { SENTRY_AUTH_TOKEN: TOKEN, SENTRY_ORG: "example", SENTRY_PROJECT: "web" };

function fakeFetch(status, body) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { status, json: async () => body };
  };
  return { calls, fetchImpl };
}

async function check(options, fake = fakeFetch(200, [])) {
  const result = await runSentryCheck({ env, release: "web@1.2.3", fetchImpl: fake.fetchImpl, ...options });
  assert.equal(JSON.stringify(result).includes(TOKEN), false, "the token must not leave the request header");
  return { result, calls: fake.calls };
}

test("without a token the check is skipped and nothing is queried", async () => {
  const { result, calls } = await check({ env: { SENTRY_ORG: "example", SENTRY_PROJECT: "web" } });
  assert.deepEqual(result, { status: "skipped", line: "sentry: skipped (no token)", issues: [] });
  assert.equal(calls.length, 0);
});

test("with a token, a missing org, project or release is a config error, not a skip", async () => {
  const noOrg = await check({ env: { SENTRY_AUTH_TOKEN: TOKEN } });
  assert.equal(noOrg.result.status, "config");
  assert.equal(noOrg.result.line, "sentry: config error (token set but missing SENTRY_ORG, SENTRY_PROJECT)");
  const noProject = await check({ env: { SENTRY_AUTH_TOKEN: TOKEN, SENTRY_ORG: "example" } });
  assert.equal(noProject.result.line, "sentry: config error (token set but missing SENTRY_PROJECT)");
  const noRelease = await check({ release: null });
  assert.equal(noRelease.result.status, "config");
  assert.match(noRelease.result.line, /missing a release/);
  const emptyRelease = await check({ release: "" });
  assert.equal(emptyRelease.result.status, "config");
  assert.equal(noOrg.calls.length + noProject.calls.length + noRelease.calls.length + emptyRelease.calls.length, 0);
});

test("a malformed release name or org is a config error, and http base URLs are refused", async () => {
  for (const release of ["a b", 'x" OR is:resolved', "r".repeat(201)]) {
    const { result, calls } = await check({ release });
    assert.equal(result.status, "config", release);
    assert.equal(calls.length, 0);
  }
  const badOrg = await check({ env: { ...env, SENTRY_ORG: "a/b" } });
  assert.equal(badOrg.result.status, "config");
  const http = await check({ env: { ...env, SENTRY_BASE_URL: "http://sentry.example.com" } });
  assert.equal(http.result.status, "config");
  assert.equal(http.calls.length, 0);
});

test("without a token, missing settings still skip", async () => {
  const { result } = await check({ env: {}, release: null });
  assert.equal(result.status, "skipped");
});

test("the request asks for unresolved issues first seen in the release", () => {
  const request = buildSentryIssuesRequest({ org: "example", project: "web", release: "web@1.2.3", token: TOKEN });
  const url = new URL(request.url);
  assert.equal(url.origin + url.pathname, "https://sentry.io/api/0/projects/example/web/issues/");
  assert.equal(url.searchParams.get("query"), 'is:unresolved firstRelease:"web@1.2.3"');
  assert.equal(url.searchParams.get("statsPeriod"), "14d");
  assert.equal(request.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(request.url.includes(TOKEN), false);
});

test("SENTRY_BASE_URL points at a self-hosted server", async () => {
  const { calls } = await check({ env: { ...env, SENTRY_BASE_URL: "https://sentry.example.com/" } });
  assert.match(calls[0].url, /^https:\/\/sentry\.example\.com\/api\/0\/projects\/example\/web\/issues\/\?/);
  assert.equal(calls[0].init.redirect, "error");
});

test("no new issues passes", async () => {
  const { result } = await check({});
  assert.deepEqual(result, { status: "pass", line: "sentry: 0 new issues in web@1.2.3", issues: [] });
});

test("new issues fail the gate with only the fields worth printing", async () => {
  const issue = (id) => ({ id, shortId: `WEB-${id}`, title: "Example error", count: "3", permalink: `https://sentry.example.com/${id}`, metadata: { secret: true } });
  const { result } = await check({}, fakeFetch(200, [issue("1"), issue("2")]));
  assert.equal(result.status, "fail");
  assert.equal(result.line, "sentry: 2 new issue(s) in web@1.2.3");
  assert.deepEqual(Object.keys(result.issues[0]), ["id", "shortId", "title", "count", "permalink"]);
});

test("an HTTP error is reported without the response body", async () => {
  const { result } = await check({}, fakeFetch(401, { detail: "account-detail" }));
  assert.deepEqual(result, { status: "error", line: "sentry: query failed (HTTP 401)", issues: [] });
  assert.deepEqual(interpretSentryResponse(200, { detail: "x" }), { ok: false, error: "unexpected response" });
});

test("a transport error never forwards its message", async () => {
  const fetchImpl = async () => {
    throw new Error(`connect failed with Bearer ${TOKEN}`);
  };
  const { result } = await check({}, { fetchImpl, calls: [] });
  assert.deepEqual(result, { status: "error", line: "sentry: query failed (network)", issues: [] });
});

test("bad names are refused without the token in the message", async () => {
  for (const patch of [{ org: "a/b" }, { project: "" }, { release: 'x" OR is:resolved' }, { release: "a b" }, { baseUrl: "file:///x" }]) {
    assert.throws(
      () => buildSentryIssuesRequest({ org: "example", project: "web", release: "v1", token: TOKEN, ...patch }),
      (error) => /invalid/.test(error.message) && !error.message.includes(TOKEN)
    );
  }
  const { result, calls } = await check({ release: "a b" });
  assert.equal(result.status, "config");
  assert.equal(calls.length, 0);
});
