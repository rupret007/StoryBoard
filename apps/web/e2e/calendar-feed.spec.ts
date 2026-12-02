import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test("a private calendar link works without cookies until turned off and fits a phone", async ({ page, playwright }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Feed ${Date.now().toString(36)}` }
  });
  expect(workspace.ok()).toBe(true);
  const { artistId } = await workspace.json();
  const event = await page.request.post(`${api}/events`, {
    headers: { origin: web, "x-artist-id": artistId },
    data: { title: "Example Hall Rehearsal", type: "rehearsal", startsAt: new Date().toISOString(), currency: "USD" }
  });
  expect(event.ok()).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/calendar");
  await page.getByRole("button", { name: "Create private link" }).click();
  const input = page.getByRole("textbox", { name: "Private calendar link" });
  await expect(input).toBeVisible();
  const url = await input.inputValue();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const anonymous = await playwright.request.newContext();
  try {
    const response = await anonymous.get(url);
    expect(response.ok()).toBe(true);
    expect(await response.text()).toMatch(/BEGIN:VCALENDAR.*SUMMARY:Example Hall Rehearsal/s);
    await page.reload();
    await expect(input).toHaveCount(0);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Turn off" }).click();
    await expect(page.getByRole("button", { name: "Create private link" })).toBeVisible();
    expect((await anonymous.get(url)).status()).toBe(404);
  } finally {
    await anonymous.dispose();
  }
});
