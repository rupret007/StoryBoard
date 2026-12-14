// Post-deploy smoke: runs against an already deployed stack, so it starts no
// servers and never touches a database. Launch through `pnpm smoke:live`.
import path from "node:path";
import { defineConfig } from "@playwright/test";
import { resolveSmokeConfig } from "../../scripts/smoke/smoke-lib.mjs";

const { baseUrl, outDir } = resolveSmokeConfig(process.env, { root: path.resolve(process.cwd(), "../..") });

export default defineConfig({
  testDir: "./smoke",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  outputDir: path.join(outDir, "test-output"),
  reporter: [["list"], ["json", { outputFile: path.join(outDir, "playwright-results.json") }]],
  use: {
    baseURL: baseUrl,
    // Traces record cookies, so they stay off against a live deploy.
    trace: "off"
  },
  projects: [
    {
      name: "mobile-390",
      use: {
        browserName: "chromium",
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true
      }
    },
    { name: "desktop-1280", use: { browserName: "chromium", viewport: { width: 1280, height: 800 } } }
  ]
});
