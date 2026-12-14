import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { AppController } = require("../dist/app.controller.js");
const { apiReleaseName } = require("../dist/health-release.js");

test("health release prefers SENTRY_RELEASE, then a build SHA, and omits unsafe values", () => {
  assert.equal(apiReleaseName({ SENTRY_RELEASE: "web@1.2.3", GIT_SHA: "abc" }), "web@1.2.3");
  assert.equal(apiReleaseName({ GIT_SHA: "6f8842dd" }), "6f8842dd");
  assert.equal(apiReleaseName({ COMMIT_SHA: "c0ffee" }), "c0ffee");
  assert.equal(apiReleaseName({}), undefined);
  assert.equal(apiReleaseName({ SENTRY_RELEASE: "   " }), undefined);
  assert.equal(apiReleaseName({ SENTRY_RELEASE: "bad name", GIT_SHA: "6f8842dd" }), "6f8842dd");
  assert.equal(apiReleaseName({ SENTRY_RELEASE: "https://user:pw@example.invalid/x" }), undefined);
});

test("/health reports the release only when one is known", () => {
  const controller = new AppController({}, {});
  const saved = { SENTRY_RELEASE: process.env.SENTRY_RELEASE, GIT_SHA: process.env.GIT_SHA, COMMIT_SHA: process.env.COMMIT_SHA, SOURCE_VERSION: process.env.SOURCE_VERSION };
  try {
    for (const key of Object.keys(saved)) delete process.env[key];
    assert.deepEqual(controller.health(), { name: "storyboard-api", status: "ok" });
    process.env.SENTRY_RELEASE = "6f8842dd";
    assert.deepEqual(controller.health(), { name: "storyboard-api", status: "ok", release: "6f8842dd" });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
