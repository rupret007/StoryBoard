import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test("a very long unbroken show title does not widen Operations on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Long Title ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const title = `Test Show ${"Example".repeat(18)}`;
  const show = await page.request.post(`${api}/events`, {
    headers: { origin: web, "x-artist-id": artistId },
    data: { title, type: "gig", status: "confirmed", startsAt: "2042-06-05T19:30:00Z", timezone: "UTC" }
  });
  expect(show.ok(), await show.text()).toBe(true);

  await page.goto("/operations?tab=events");
  await expect(page.getByText(title, { exact: true }).first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
