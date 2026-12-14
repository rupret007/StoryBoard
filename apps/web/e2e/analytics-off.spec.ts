import { expect, test } from "@playwright/test";

const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";

test("without a PostHog key the browser never contacts PostHog", async ({ page }) => {
  const posthog: string[] = [];
  page.on("request", (request) => {
    if (/posthog/i.test(new URL(request.url()).hostname)) posthog.push(request.url());
  });
  await page.goto(`${api}/auth/dev/login`);
  for (const path of ["/dashboard", "/money"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  expect(posthog).toEqual([]);
  expect((await page.context().cookies()).filter((cookie) => cookie.name.startsWith("ph_"))).toEqual([]);
  expect(await page.evaluate(() => Object.keys(window.localStorage).filter((key) => key.startsWith("ph_")))).toEqual([]);
});
