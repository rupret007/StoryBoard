import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

test("Command center shows the selected band's work and fits a phone", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Home ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web }, data: { artistId }
  });
  expect(selected.ok(), await selected.text()).toBe(true);

  const post = async (path: string, data: object) => {
    const result = await page.request.post(`${api}${path}`, { headers: { origin: web, "x-artist-id": artistId }, data });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  };
  // A band with nothing started is asked what it wants first. The question goes once it has a show.
  await page.goto("/");
  const dismiss = page.getByRole("button", { name: "Dismiss", exact: true });
  await expect(dismiss).toBeVisible();
  expect((await dismiss.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const member = await post("/manager/members", { name: "Test Away Member" });
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const show = await post("/events", {
    type: "gig", title: "Example Home Show", startsAt: `${day}T20:00:00Z`, timezone: "UTC", locationName: "Example Hall"
  });
  await post("/events", { type: "rehearsal", title: "Example Rehearsal", startsAt: `${day}T18:00:00Z`, timezone: "UTC" });
  await post("/members/unavailability", { bandMemberId: member.id, startsOn: day, endsOn: day });
  await post("/merch/items", { name: "Example Low-stock Tee", priceMinor: 1000, onHand: 1, lowStockAt: 2 });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Home" }).locator("..")).toContainText("Test Band Home");
  await expect(page.getByTestId("home-hub").getByText("Posts scheduled")).toBeVisible();
  const comingUp = page.getByRole("region", { name: "Coming up" });
  await expect(comingUp.getByRole("heading", { name: "Coming up" })).toBeVisible();
  const showLink = comingUp.getByRole("link", { name: /Example Home Show/ });
  await expect(showLink).toBeVisible();
  await expect(showLink).toHaveAttribute("href", `/operations/events/${show.id}`);
  await expect(comingUp.getByRole("link", { name: /Example Rehearsal/ })).toBeVisible();
  await expect(comingUp.getByRole("link", { name: /Test Away Member/ })).toBeVisible();
  await expect(comingUp.getByRole("link", { name: /Example Low-stock Tee/ })).toBeVisible();

  await page.getByRole("button", { name: "More numbers & tools" }).click();
  const tiles = page.getByTestId("dashboard-metrics").getByRole("link");
  await expect(tiles).toHaveCount(10);
  const [first, second, third] = await Promise.all([0, 1, 2].map((index) => tiles.nth(index).boundingBox()));
  expect(second!.x).toBeGreaterThan(first!.x);
  expect(second!.y).toBe(first!.y);
  expect(third!.x).toBe(first!.x);
  expect(third!.y).toBeGreaterThan(first!.y);

  await expect(dismiss).toHaveCount(0);
  const quickLinks = page.getByRole("heading", { name: "Quick links" }).locator("..").getByRole("link");
  await expect(quickLinks).toHaveCount(4);
  const fullSummary = page.getByRole("link", { name: "Full summary", exact: true });
  await expect(fullSummary).toBeVisible();
  for (const link of [fullSummary, ...await quickLinks.all(), ...await comingUp.getByRole("link").all()]) {
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
