import { expect, test, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

async function openBand(page: Page) {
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
  return { artistId, post };
}

test("Admin Home names a confirmed show 21 days out with its recorded date and linked venue", async ({ page }, testInfo) => {
  const { artistId, post } = await openBand(page);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  expect(me.memberships.find((row: { artistId: string }) => row.artistId === artistId)?.role).toBe("owner");
  const venue = await post("/venues", { name: "Harbor Room", city: "Chicago" });
  const startsAt = new Date(Date.now() + 21 * 86_400_000);
  const timezone = "America/Chicago";
  const show = await post("/events", {
    type: "gig", status: "confirmed", title: "Winter Sessions", startsAt: startsAt.toISOString(), timezone, venueId: venue.id
  });

  await page.goto("/dashboard");
  const card = page.getByTestId("next-show-readiness");
  await expect(card.getByText("Winter Sessions", { exact: true })).toBeVisible();
  await expect(card.getByTestId("next-show-readiness-when")).toContainText(
    startsAt.toLocaleDateString("en-US", { timeZone: timezone, month: "short", day: "numeric", year: "numeric" })
  );
  await expect(card.getByTestId("next-show-readiness-venue")).toHaveText("Harbor Room");
  await expect(card.getByRole("link", { name: "Show Day" })).toHaveAttribute("href", `/show-day?eventId=${show.id}`);
  await expect(page.getByTestId("next-show-empty")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Add a show", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("today-kpis").locator('[data-kpi="upcoming"]')).toContainText("1");
  await card.evaluate(node => node.scrollIntoView({ block: "center" }));
  await expect(card).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("home-21-days-390x844.png") });

  await test.step("Tomorrow’s hold is labeled separately from the next confirmed show", async () => {
    const hold = await post("/events", {
      type: "gig", status: "hold", title: "Tentative Matinee", timezone: "UTC",
      startsAt: new Date(Date.now() + 86_400_000).toISOString()
    });
    await page.reload();
    await expect(card).toContainText("Winter Sessions");
    await expect(card.getByRole("link", { name: "Show Day" })).toHaveAttribute("href", `/show-day?eventId=${show.id}`);
    const today = page.getByTestId("today-next-show").getByRole("link", { name: /Tentative Matinee/ });
    const comingUp = page.getByRole("region", { name: "Coming up" }).getByRole("link", { name: /Tentative Matinee/ });
    await expect(comingUp).toHaveAttribute("href", `/operations/events/${hold.id}`);
    await expect.soft(today).toContainText("Show on hold");
    await expect.soft(comingUp).toContainText("Show on hold");
    await card.evaluate(node => node.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: testInfo.outputPath("home-hold-and-show-390x844.png") });
  });
});

test("Command center shows the selected band's work and fits a phone", async ({ page }, testInfo) => {
  const { post } = await openBand(page);
  // A band with nothing started is asked what it wants first. The question goes once it has a show.
  await page.goto("/");
  const dismiss = page.getByRole("button", { name: "Dismiss", exact: true });
  await expect(dismiss).toBeVisible();
  expect((await dismiss.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const empty = page.getByTestId("next-show-empty");
  await expect(empty).toBeVisible();
  await expect(page.getByRole("link", { name: "Add a show", exact: true })).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Coming up" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Plan a rehearsal" })).toBeVisible();
  await empty.evaluate(node => node.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: testInfo.outputPath("home-empty-390x844.png") });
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
  await expect.soft(showLink).toContainText("Draft");
  await expect.soft(page.getByTestId("today-next-show")).toContainText("Draft");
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
