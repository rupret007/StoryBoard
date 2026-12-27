import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { buildE2eEnvironment } from "../../scripts/e2e-environment.mjs";
import { requireTestDatabaseUrl } from "../../scripts/test-database.mjs";

const root = "../..";
const testEnvironment = { ...process.env, DATABASE_URL: requireTestDatabaseUrl() };
const normalizeUrl = (value: string) => value.replace(/\/$/, "");
const webUrl = normalizeUrl(process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000");
const apiUrl = normalizeUrl(process.env.E2E_API_URL ?? "http://127.0.0.1:4000");
const webPort = new URL(webUrl).port || (webUrl.startsWith("https:") ? "443" : "80");
const apiPort = new URL(apiUrl).port || (apiUrl.startsWith("https:") ? "443" : "80");

export default defineConfig({
  testDir: "./e2e",
  // Manager journeys deliberately exercise several audited API transitions.
  // Keep one real attempt, but allow slower developer and shared CI machines
  // enough time to finish the workflow instead of failing mid-assertion.
  timeout: 60_000,
  reporter: [["list"], ["json", { outputFile: "test-results/results.json" }]],
  // Specs share the seeded operator and its calendar. Parallel workspace
  // creation can conflict even when each spec creates a separate band.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  preserveOutput: "always",
  // Each focused case creates its own domain prerequisites, but every case
  // still shares the same reset database. Fail the real attempt so a retry
  // cannot hide state leakage or an idempotency regression.
  retries: 0,
  expect: { timeout: process.env.CI ? 10_000 : 5_000 },
  use: {
    baseURL: webUrl,
    screenshot: "only-on-failure",
    trace: "retain-on-failure"
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "pnpm --filter @storyboard/api exec node --require ./test/fixtures/register-e2e-venue-pack.cjs --require ./test/fixtures/home-automation-outage.cjs --require ./test/fixtures/connected-calendar.cjs --require ./test/fixtures/no-llm-egress.cjs dist/main.js",
      cwd: root,
      url: `${apiUrl}/health`,
      env: {
        ...buildE2eEnvironment({
          ...testEnvironment,
          NODE_ENV: "development",
          AUTH_DEV_BYPASS: "true",
          API_PORT: apiPort,
          WEB_URL: webUrl,
          // Keep the dev session host-only. A developer .env commonly scopes it
          // to localhost, which browsers correctly refuse on the 127.0.0.1 E2E origin.
          COOKIE_DOMAIN: ""
        }),
        // Never inherit encryption material from the developer environment.
        INTEGRATION_SECRETS_ENCRYPTION_KEY: randomBytes(32).toString("base64")
      },
      reuseExistingServer: false
    },
    {
      command: `pnpm --filter @storyboard/web exec next start --port ${webPort}`,
      cwd: root,
      url: webUrl,
      env: buildE2eEnvironment({ ...testEnvironment, NODE_ENV: "production" }),
      reuseExistingServer: false
    }
  ]
});
