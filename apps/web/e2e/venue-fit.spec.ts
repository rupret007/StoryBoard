import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test("ranks venue fits with booking evidence on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const owner = me.memberships.find((membership: { role: string }) => membership.role === "owner");
  expect(owner, "The seeded operator must own a workspace").toBeDefined();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: owner.artistId, name: `Test Band Venue Fit ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  async function save(path: string, data: object, method = "POST") {
    const result = await page.request.fetch(`${api}${path}`, { headers, method, data });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  }
  await save("/booking-profile", {
    homeCity: "Example City", homeRegion: "Example State", targetCapacityMin: 150, targetCapacityMax: 300
  }, "PUT");
  const market = { city: "Example City", region: "Example State" };
  const strong = await save("/venues", { ...market, name: "Example Hall", capacity: 250, fitScore: 1 });
  await save("/contacts", { venueId: strong.id, fullName: "Test Booker", email: "booking@example.com" });
  const large = await save("/venues", { ...market, name: "Example Arena", capacity: 900, fitScore: 99 });

  await page.goto("/venues");
  const sort = page.getByLabel("Sort venues");
  await expect(sort).toHaveValue("fit");
  const rows = page.getByTestId(/^venue-/);
  await expect(rows.first()).toHaveAttribute("data-testid", `venue-${strong.id}`);
  await expect(rows.first().getByText("Strong fit", { exact: true })).toBeVisible();
  await expect(rows.first().getByText("Booking email on file", { exact: false })).toBeVisible();
  const largeRow = page.getByTestId(`venue-${large.id}`);
  await expect(largeRow.getByText(/above your/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await sort.selectOption("original");
  await expect(rows.first()).toHaveAttribute("data-testid", `venue-${large.id}`);
  await sort.selectOption("fit");
  await largeRow.getByRole("link", { name: "Add a booking contact" }).click();
  await expect(page.getByLabel("Venue", { exact: true })).toHaveValue(large.id);
});
