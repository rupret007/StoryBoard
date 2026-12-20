import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";

test.use({ viewport: { width: 390, height: 844 } });

test("Band voice and memory fits a phone and keeps edits across retries", async ({ page }) => {
  const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
  const dir = "e2e-artifacts/mobile-390";
  await mkdir(dir, { recursive: true });
  await page.goto(`${api}/auth/dev/login`);
  await page.goto("/settings");
  const card = page.locator("#band-voice");
  await card.getByLabel("Writing voice").selectOption("punk");
  await card.getByLabel("Default sign-off").fill("Cheers,");
  await page.route("**/band-preferences", route => route.request().method() === "PUT"
    ? route.fulfill({ status: 503, json: {} }) : route.continue());
  await card.getByRole("button", { name: "Sunday" }).click();
  await expect(card.getByRole("button", { name: "Sunday" })).toHaveAttribute("aria-pressed", "true");
  await card.getByRole("button", { name: "Save preferences" }).click();
  await expect(card.getByRole("alert")).toContainText("Could not save");
  await page.unroute("**/band-preferences");
  await card.getByRole("button", { name: "Retry" }).click();
  await expect(card.getByText("Saved", { exact: true })).toBeVisible();
  await card.getByLabel("New rule").fill("Only play weekend shows.");
  await card.getByRole("button", { name: "Add rule" }).click();
  await expect(card.getByText("Only play weekend shows.")).toBeVisible();
  await page.reload();
  await expect(card.getByLabel("Writing voice")).toHaveValue("punk");
  await expect(card.getByRole("button", { name: "Sunday" })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByText("Only play weekend shows.")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  for (const target of await card.locator("input,select,button").all()) {
    const box = await target.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
  }
  await card.screenshot({ style: "[data-app-chrome] { visibility: hidden !important; }", path: `${dir}/band-voice-memory.png` });
  await card.getByRole("button", { name: "Edit" }).click();
  await card.getByLabel("Edit rule").fill("No Sunday shows.");
  await card.getByRole("button", { name: "Save rule" }).click();
  await expect(card.getByText("No Sunday shows.")).toBeVisible();
  await card.getByRole("switch", { name: /^Rule is on: / }).click();
  await expect(card.getByRole("switch", { name: /^Rule is off: / })).toBeVisible();
  await card.screenshot({ style: "[data-app-chrome] { visibility: hidden !important; }", path: `${dir}/band-voice-disabled.png` });
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(card.getByText("No rules yet.")).toBeVisible();
});
