import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { getClient } = require("@sentry/core");
const { AppController } = require("../dist/app.controller.js");
const { apiReleaseName } = require("../dist/health-release.js");
const sentry = require("../dist/observability/sentry.js");

const DSN = "https://publickey@o11.ingest.sentry.io/22";
const CASES = {
  "SENTRY_RELEASE only": { SENTRY_RELEASE: "storyboard@abc123" },
  "GIT_SHA only": { GIT_SHA: "6f8842dd" },
  "COMMIT_SHA only": { COMMIT_SHA: "c0ffee00" },
  "SOURCE_VERSION only": { SOURCE_VERSION: "50urce00" },
  "SENTRY_RELEASE and GIT_SHA": { SENTRY_RELEASE: "storyboard@abc123", GIT_SHA: "6f8842dd" },
  "blank SENTRY_RELEASE and GIT_SHA": { SENTRY_RELEASE: "", GIT_SHA: "6f8842dd" },
  "none set": {}
};
const KEYS = ["SENTRY_RELEASE", "GIT_SHA", "COMMIT_SHA", "SOURCE_VERSION"];

async function withEnv(values, fn) {
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of KEYS) delete process.env[key];
    Object.assign(process.env, values);
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("health release is SENTRY_RELEASE only and omits unsafe values", () => {
  assert.equal(apiReleaseName({ SENTRY_RELEASE: "web@1.2.3", GIT_SHA: "abc" }), "web@1.2.3");
  assert.equal(apiReleaseName({ GIT_SHA: "6f8842dd" }), undefined);
  assert.equal(apiReleaseName({}), undefined);
  assert.equal(apiReleaseName({ SENTRY_RELEASE: "   " }), undefined);
  assert.equal(apiReleaseName({ SENTRY_RELEASE: "bad name", GIT_SHA: "6f8842dd" }), undefined);
  assert.equal(apiReleaseName({ SENTRY_RELEASE: "https://user:pw@example.invalid/x" }), undefined);
});

test("/health reports the release only when SENTRY_RELEASE is set", async () => {
  const controller = new AppController({}, {});
  await withEnv({ GIT_SHA: "6f8842dd" }, async () => assert.deepEqual(await controller.health(), { name: "storyboard-api", status: "ok", queue: null }));
  await withEnv({ SENTRY_RELEASE: "6f8842dd" }, async () => assert.deepEqual(await controller.health(), { name: "storyboard-api", status: "ok", release: "6f8842dd", queue: null }));
  await withEnv({ SENTRY_RELEASE: "6f8842dd" }, async () => assert.deepEqual(await controller.apiHealth(), { name: "storyboard-api", status: "ok", release: "6f8842dd", queue: null }));
});

for (const [label, values] of Object.entries(CASES)) {
  test("health release equals the Sentry client release: " + label, async () => {
    await withEnv(values, async () => {
      const health = await new AppController({}, {}).health();
      assert.equal(sentry.startApiObservability({ SENTRY_DSN: DSN, ...values }), true);
      const clientRelease = getClient().getOptions().release;
      assert.equal(health.release, clientRelease, "health and Sentry must agree");
      assert.equal(health.release, apiReleaseName(values));
      // "health release present, Sentry client release absent" must be impossible.
      assert.equal(Boolean(health.release) && clientRelease === undefined, false);
    });
  });
}
