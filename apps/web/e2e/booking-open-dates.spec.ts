import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

test("the booking agent offers the band's saved show nights on a phone", async ({ page }) => {
  await page.goto("/login");
  const login = page.getByRole("link", { name: "Dev login (local only)" });
  const api = new URL((await login.getAttribute("href"))!).origin;
  const web = new URL(page.url()).origin;
  await login.click();
  await expect(page.getByTestId("dashboard-loaded")).toBeVisible();

  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: {
      sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId,
      name: `Test Band Open Dates ${Date.now()}`
    }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();

  await page.goto("/band#booking-profile");
  const profile = page.locator("#booking-profile");
  for (const night of ["Thursday", "Friday", "Saturday"]) await profile.getByRole("checkbox", { name: night }).uncheck();
  await profile.getByRole("checkbox", { name: "Tuesday" }).check();
  await profile.getByRole("spinbutton", { name: "Typical draw (people)" }).fill("150");
  const saved = page.waitForResponse((response) => response.url() === `${api}/booking-profile` && response.request().method() === "PUT");
  await profile.getByRole("button", { name: "Save profile" }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  expect(response.request().headers()["x-artist-id"]).toBe(artistId);
  expect((await response.json()).profile).toMatchObject({ preferredShowDays: [2], typicalDraw: 150 });

  await page.goto("/booking-agent");
  const dates = page.locator("#booking-open-dates");
  await expect(dates.getByRole("heading", { name: "Open dates the agent will offer" })).toBeVisible();
  await expect(dates.getByRole("listitem")).toHaveCount(6);
  await expect(dates.getByText(/^Tue, /)).toHaveCount(6);
  await expect(dates.getByRole("link", { name: "View calendar" })).toHaveAttribute("href", "/calendar");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
