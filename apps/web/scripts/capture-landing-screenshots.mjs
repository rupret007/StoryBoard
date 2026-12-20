#!/usr/bin/env node
/**
 * Capture BandDuder Demo Band screenshots for the landing page.
 *
 * Usage:
 *   node apps/web/scripts/capture-landing-screenshots.mjs
 *
 * Requires:
 *   - Local API + web running (AUTH_DEV_BYPASS=true)
 *   - Demo Band seeded
 *   - Playwright installed (npx playwright install chromium)
 *
 * Output: apps/web/public/landing/*.png
 */

import { chromium } from "@playwright/test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = join(__dirname, "..", "public", "landing");
mkdirSync(OUTPUT_DIR, { recursive: true });

const API_BASE = process.env.API_URL || "http://localhost:4000";
const WEB_BASE = process.env.WEB_URL || "http://localhost:3000";

async function run() {
  const browser = await chromium.launch();

  try {
    const context = await browser.newContext();
    const page = await context.newPage();

    // Dev login
    console.log("Logging in via dev login...");
    await page.goto(`${API_BASE}/auth/dev/login`);
    await page.waitForURL(`${WEB_BASE}/**`);

    // Verify active band is Demo Band
    console.log("Verifying Demo Band is active...");
    await page.goto(`${WEB_BASE}/dashboard`);
    await page.waitForLoadState("networkidle");

    const bodyText = await page.textContent("body");
    assert.ok(bodyText, "Page body must have text content");
    assert.ok(
      bodyText.includes("Demo Band") || bodyText.includes("demo"),
      "Active band must be Demo Band"
    );
    assert.ok(
      !bodyText.includes("Stalemate") && !bodyText.includes("Rad Dad"),
      "Must NOT show Stalemate or Rad Dad"
    );

    // Hide the Demo workspace banner
    await page.evaluate(() => {
      const banner = document.querySelector('[aria-label="Demo workspace"]');
      if (banner instanceof HTMLElement) banner.style.display = "none";
    });

    // Capture booking view — desktop
    console.log("Capturing booking desktop screenshot...");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${WEB_BASE}/booking`);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => {
      const banner = document.querySelector('[aria-label="Demo workspace"]');
      if (banner instanceof HTMLElement) banner.style.display = "none";
    });
    await page.screenshot({ path: join(OUTPUT_DIR, "booking-desktop.png"), fullPage: false });

    // Capture booking view — mobile
    console.log("Capturing booking mobile screenshot...");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(OUTPUT_DIR, "booking-mobile.png"), fullPage: false });

    // Capture offer/deals view — desktop
    console.log("Capturing offer desktop screenshot...");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${WEB_BASE}/dashboard`);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => {
      const banner = document.querySelector('[aria-label="Demo workspace"]');
      if (banner instanceof HTMLElement) banner.style.display = "none";
    });
    await page.screenshot({ path: join(OUTPUT_DIR, "offer-desktop.png"), fullPage: false });

    // Capture offer/deals view — mobile
    console.log("Capturing offer mobile screenshot...");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: join(OUTPUT_DIR, "offer-mobile.png"), fullPage: false });

    console.log(`Screenshots saved to ${OUTPUT_DIR}`);
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error("Screenshot capture failed:", err);
  process.exit(1);
});
