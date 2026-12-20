import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test("opens next booking actions and follows the weekly loop on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: {
      sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId,
      name: `Test Band Booking ${randomUUID()}`
    }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  const date = new Date(Date.now() + 9 * 86_400_000).toISOString();
  for (const [path, data] of [
    ["/deals", { title: "Example Hall offer", status: "proposed", expiresAt: date }],
    ["/booking-opportunities", { title: "Example Hall hold", stage: "hold", targetDate: date }]
  ] as const) {
    const response = await page.request.post(`${api}${path}`, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
  }

  const fitsPhone = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  await page.goto("/booking");
  const card = page.getByRole("region", { name: "Next booking actions" });
  await expect(card.getByRole("link", { name: /Offers to answer 1 Example Hall offer/ })).toBeVisible();
  await expect(card.getByRole("link", { name: /Holds to confirm or release 1 Example Hall hold/ })).toBeVisible();
  expect(await fitsPhone()).toBe(true);
  await card.getByRole("link", { name: "See all" }).click();
  await expect(page).toHaveURL(/\/booking\?tab=weekly-loop$/);
  await expect(page.getByRole("heading", { name: "Weekly loop" })).toBeVisible();
  const hold = page.getByRole("link", { name: /Example Hall hold/ });
  await expect(hold).toBeVisible();
  expect((await hold.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await fitsPhone()).toBe(true);
});
