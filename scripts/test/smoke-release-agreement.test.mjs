import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// End-to-end stub: the real smoke-live.mjs against a stub API /health whose release
// comes from the compiled API resolver, with the browser step shimmed to pass.
const root = fileURLToPath(new URL("../../", import.meta.url));
const apiDist = join(root, "apps/api/dist/health-release.js");
const TOKEN = "stub-token-value";

let tls;
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));

async function runSmoke(apiEnv) {
  const certDir = mkdtempSync(join(tmpdir(), "sb-release-cert-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(certDir, "k.pem"), "-out", join(certDir, "c.pem"), "-days", "1", "-subj", "/CN=127.0.0.1"], { stdio: "ignore" });
  tls = { key: readFileSync(join(certDir, "k.pem")), cert: readFileSync(join(certDir, "c.pem")) };
  const require = createRequire(import.meta.url);
  const { apiReleaseName } = require(apiDist);
  const healthRelease = apiReleaseName(apiEnv);
  const sentryQueries = [];
  const api = createHttpServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ name: "storyboard-api", status: "ok", ...(healthRelease ? { release: healthRelease } : {}) }));
  });
  const sentry = createServer(tls, (req, res) => {
    sentryQueries.push(req.url);
    res.setHeader("content-type", "application/json");
    res.end("[]");
  });
  const apiPort = await listen(api);
  const sentryPort = await listen(sentry);
  const dir = mkdtempSync(join(tmpdir(), "sb-release-"));
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    // Shim pnpm so the Playwright browser step is skipped and reported as passing.
    writeFileSync(join(bin, "pnpm"), "#!/bin/sh\nmkdir -p \"$SMOKE_OUT_DIR\"\ncat > \"$SMOKE_OUT_DIR/playwright-results.json\" <<'JSON'\n{\"suites\":[{\"specs\":[{\"title\":\"A1 signed-out gate\",\"tests\":[{\"projectName\":\"desktop-1280\",\"status\":\"expected\",\"results\":[{\"status\":\"passed\",\"duration\":1}]}]}]}]}\nJSON\nexit 0\n");
    chmodSync(join(bin, "pnpm"), 0o755);
    const env = {
      PATH: bin + ":" + process.env.PATH,
      SMOKE_BASE_URL: "http://127.0.0.1:" + apiPort,
      SMOKE_API_URL: "http://127.0.0.1:" + apiPort,
      SMOKE_OUT_DIR: join(dir, "out"),
      SENTRY_AUTH_TOKEN: TOKEN,
      SENTRY_ORG: "o",
      SENTRY_PROJECT: "p",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      SENTRY_BASE_URL: "https://127.0.0.1:" + sentryPort
    };
    const result = await new Promise((done) => {
      const child = spawn(process.execPath, ["scripts/smoke-live.mjs"], { cwd: root, env });
      let out = "";
      child.stdout.on("data", (c) => { out += c; });
      child.stderr.on("data", (c) => { out += c; });
      child.on("close", (code) => done({ code, out }));
    });
    return { ...result, healthRelease, sentryQueries };
  } finally {
    api.close();
    sentry.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(certDir, { recursive: true, force: true });
  }
}

test("stub smoke: a SHA-only deploy reports no health release, so a token with no SMOKE_RELEASE exits 4", { skip: !existsSync(apiDist) && "build the API first" }, async () => {
  for (const apiEnv of [{ GIT_SHA: "6f8842dd" }, { COMMIT_SHA: "c0ffee00" }, { SOURCE_VERSION: "50urce00" }, { SENTRY_RELEASE: "", GIT_SHA: "6f8842dd" }, {}]) {
    const run = await runSmoke(apiEnv);
    assert.equal(run.healthRelease, undefined);
    assert.equal(run.code, 4, run.out);
    assert.equal(run.sentryQueries.length, 0);
    assert.match(run.out, /smoke: FAIL/);
  }
});

test("stub smoke: with SENTRY_RELEASE set, health reports it and the Sentry check queries that release", { skip: !existsSync(apiDist) && "build the API first" }, async () => {
  const run = await runSmoke({ SENTRY_RELEASE: "storyboard@abc123", GIT_SHA: "6f8842dd" });
  assert.equal(run.healthRelease, "storyboard@abc123");
  assert.equal(run.sentryQueries.length, 1);
  assert.match(decodeURIComponent(run.sentryQueries[0]), /firstRelease:"storyboard@abc123"/);
  assert.notEqual(run.code, 4, run.out);
  assert.equal(run.out.includes(TOKEN), false);
});
