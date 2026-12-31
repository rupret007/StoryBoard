import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

test("campaign preview warns once for two Facebook drafts in the same minute", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const { fixture } = createRequire(__filename)("../../api/test/fixtures/social-campaign.cjs");
  const slots = [
    { platform: "facebook", startsAt: new Date("2099-05-10T20:00:00Z"), locationName: "East Hall" },
    { platform: "facebook", startsAt: new Date("2099-05-10T20:00:59Z"), locationName: "West Hall" }
  ];
  const { show, call } = fixture(slots);
  show.title = slots[0]!.locationName;
  show.locationName = show.title;
  show.doorsAt = new Date("2099-05-10T19:00:00Z");
  await page.route("**/manager/social-weekly-plans/campaign", async route => {
    const result = await call(route.request().postDataJSON());
    await route.fulfill({ json: { ...result, artistId: route.request().headers()["x-artist-id"] } });
  });

  await page.goto("/social?tab=week");
  const guide = page.getByRole("region", { name: "Show campaign" });
  await guide.getByLabel("Upcoming show").selectOption(show.id);
  async function preview() {
    await guide.getByRole("button", { name: "Preview drafts" }).click();
    await expect(guide.getByRole("tab", { name: "Facebook" })).toBeVisible();
  }
  await preview();
  const warning = guide.getByRole("alert");
  await expect(warning).toHaveCount(1);
  await expect(warning).toContainText(/Facebook.*same minute/i);
  await expect(warning).toBeVisible();
  await expect(warning).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await guide.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }));
  await expect(guide.getByRole("tabpanel").locator("p")).toContainText([
    "East Hall · May 10, 2099, 3:00 PM",
    "Doors · May 10, 2099, 2:00 PM",
    "Confirm the venue allows a public announcement before sharing."
  ]);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/social-campaign-slot.png" });

  slots[1]!.platform = "instagram";
  await guide.getByLabel("Goal").selectOption("share");
  await preview();
  await expect(warning).toHaveCount(0);
  slots[1]!.platform = "facebook";
  slots[1]!.startsAt = new Date("2099-05-10T20:01:00Z");
  await guide.getByLabel("Goal").selectOption("attendance");
  await preview();
  await expect(warning).toHaveCount(0);
});
