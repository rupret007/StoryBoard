#!/usr/bin/env node
/**
 * Exercise the post-deploy smoke against a locally started stack (CI and local
 * proof). Needs the production build from `pnpm test:e2e`, built with the same
 * E2E_API_URL, because NEXT_PUBLIC_API_URL is baked into the web bundle.
 */
import { execFileSync, spawn } from "node:child_process";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { buildE2eEnvironment } from "./e2e-environment.mjs";
import { requireTestDatabaseUrl } from "./test-database.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const webUrl = (process.env.E2E_WEB_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const apiUrl = (process.env.E2E_API_URL || "http://127.0.0.1:4000").replace(/\/+$/, "");
for (const value of [webUrl, apiUrl]) {
  if (!["127.0.0.1", "localhost"].includes(new URL(value).hostname)) {
    throw new Error("smoke:local only starts servers on localhost");
  }
}
const testDatabaseUrl = requireTestDatabaseUrl();
const testDbHost = new URL(testDatabaseUrl).hostname.replace(/^\[|\]$/g, "");
if (!["127.0.0.1", "localhost", "::1"].includes(testDbHost) && process.env.SMOKE_LOCAL_ALLOW_REMOTE_DB !== "1") {
  throw new Error("smoke:local refuses a test database that is not on localhost; set SMOKE_LOCAL_ALLOW_REMOTE_DB=1 to allow it");
}
const inherited = { ...process.env, DATABASE_URL: testDatabaseUrl };
delete inherited.SENTRY_AUTH_TOKEN;
const portOf = (value) => new URL(value).port || "80";

const children = [];
const stopServers = () => {
  for (const child of children.splice(0)) {
    try {
      // The group covers pnpm and the node process underneath it.
      process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
};
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopServers();
    process.exit(1);
  });
}

function startServer(args, env) {
  const child = spawn("pnpm", args, {
    cwd: root,
    env,
    stdio: ["ignore", "ignore", "inherit"],
    detached: process.platform !== "win32",
    shell: process.platform === "win32"
  });
  children.push(child);
  return child;
}

async function waitFor(url, child) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server for ${url} exited with ${child.exitCode}`);
    const ok = await fetch(url, { signal: AbortSignal.timeout(5_000) }).then((r) => r.ok).catch(() => false);
    if (ok) return;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function assertFree(url) {
  const answered = await fetch(url, { signal: AbortSignal.timeout(2_000) }).then(() => true).catch(() => false);
  if (answered) throw new Error(`${url} is already in use; set E2E_WEB_URL and E2E_API_URL to free ports`);
}

try {
  await assertFree(`${apiUrl}/health`);
  await assertFree(webUrl);
  // Start from freshly seeded data so results do not depend on earlier suites.
  // Both steps refuse anything but an explicit test database.
  // The demo setlist gives Stage mode something to open.
  const seedEnv = buildE2eEnvironment({ ...inherited, SEED_DFW_VENUE_PACKS: "false", SEED_DEMO_OPS: "true" });
  for (const script of ["scripts/prepare-test-database.mjs", "scripts/reset-test-database.mjs", "prisma/seed.mjs"]) {
    execFileSync(process.execPath, [script], { cwd: root, env: seedEnv, stdio: "inherit" });
  }
  const api = startServer(
    ["--filter", "@storyboard/api", "exec", "node", "--require", "./test/fixtures/register-e2e-venue-pack.cjs", "dist/main.js"],
    buildE2eEnvironment({
      ...inherited,
      NODE_ENV: "development",
      AUTH_DEV_BYPASS: "true",
      API_PORT: portOf(apiUrl),
      WEB_URL: webUrl,
      COOKIE_DOMAIN: ""
    })
  );
  const web = startServer(
    ["--filter", "@storyboard/web", "exec", "next", "start", "--port", portOf(webUrl)],
    buildE2eEnvironment({ ...inherited, NODE_ENV: "production" })
  );
  await waitFor(`${apiUrl}/health`, api);
  await waitFor(webUrl, web);

  const smoke = spawn(process.execPath, ["scripts/smoke-live.mjs"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, SMOKE_BASE_URL: webUrl, SMOKE_API_URL: apiUrl, SMOKE_REQUIRE_LOGIN: "1" }
  });
  process.exitCode = await new Promise((resolve) => smoke.on("close", (code) => resolve(code ?? 1)));
} finally {
  stopServers();
}
