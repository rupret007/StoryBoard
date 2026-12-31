import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";

const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
const origin = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";

test.use({ viewport: { width: 390, height: 844 } });

test("a venue change flags the saved show captions without replacing them", async ({ page }) => {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((m: { role: string }) => m.role === "owner").artistId;
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "West River" }
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { artistId } = await created.json();
  const headers = { origin, "x-artist-id": artistId };
  const post = async (path: string, data: object) => {
    const response = await page.request.post(api + path, { headers, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await post("/auth/session/artist", { artistId });
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const db = new (fixture("pg").Client)({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    const result = await db.query(`UPDATE "ArtistPlan" SET plan = 'pilot' WHERE "artistId" = $1 AND plan = 'free'`, [artistId]);
    expect(result.rowCount).toBe(1);
  } finally {
    await db.end();
  }
  await post("/social/demo-accounts", {});
  const { id } = await post("/events", {
    title: "Winter showcase", locationName: "Maple Hall", type: "gig", status: "confirmed",
    startsAt: new Date(Date.now() + 14 * 86400000).toISOString(), timezone: "America/Chicago"
  });
  await page.goto("/social?tab=week&show=" + id);
  const guide = page.getByRole("region", { name: "Show campaign" });
  const preview = guide.getByRole("button", { name: "Preview drafts" });
  await preview.click();
  const caption = guide.getByLabel("Facebook caption");
  const original = await caption.inputValue();
  expect(original).toContain("Maple Hall");
  await guide.getByRole("button", { name: "Save draft" }).click();
  await expect(guide).toContainText("Draft saved");
  const drop = await post("/social/drops", { note: "Show reminder", eventId: id, platforms: ["instagram"] });

  await page.goto("/social");
  const saved = page.getByRole("button", { name: "Winter showcase", exact: true });
  await saved.click();
  const article = page.getByRole("article").filter({ hasText: original });
  await expect(article).toBeVisible();
  await expect(article).not.toContainText("Venue changed");

  const change = await page.request.patch(api + "/events/" + id, { headers, data: { locationName: "Cedar Theater" } });
  expect(change.ok(), await change.text()).toBeTruthy();
  await page.reload();
  await saved.click();
  const warning = /Venue changed.*Maple Hall.*Cedar Theater/;
  await expect(article.getByRole("status")).toHaveText(warning);
  await article.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await expect(article).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const path = "e2e-artifacts/mobile-390/social-campaign-venue.png";
  await page.screenshot({ path, scale: "css" });
  await test.info().attach("Venue change beside the saved caption (390×844)", { path, contentType: "image/png" });

  await page.getByRole("button", { name: "Show reminder", exact: true }).click();
  const instagram = page.getByLabel("Instagram caption", { exact: true });
  await expect(instagram).toHaveValue(drop.targets[0].caption);
  await expect(page.getByRole("article").filter({ has: instagram }).getByRole("status")).toHaveText(warning);

  await saved.click();
  await page.getByRole("link", { name: "Open show campaign" }).click();
  await preview.click();
  await expect(caption).toHaveValue(/Cedar Theater/);
  await expect(guide.getByRole("status")).toHaveText(warning);
  await expect(guide.getByText(original, { exact: true })).toBeVisible();
  await guide.getByRole("button", { name: "Save draft" }).click();
  await expect(guide).toContainText("Draft saved");
  await expect(guide.getByText(warning)).toBeHidden();
});
