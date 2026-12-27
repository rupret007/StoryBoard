import { expect, test } from "@playwright/test";

const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
const web = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

test("a manager can confirm the venue's yes on the pitch and open the promotion drafts", async ({ page }) => {
  await page.request.get(`${api}/auth/dev/login`, { maxRedirects: 0 });
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const suffix = Date.now().toString(36);
  const band = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web }, data: {
      sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Pitch Yes ${suffix}`
    }
  });
  expect(band.ok(), await band.text()).toBe(true);
  const { artistId } = await band.json();
  async function write(path: string, data: object, method = "POST") {
    const res = await page.request.fetch(api + path, { method, data, headers: { origin: web, "x-artist-id": artistId } });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  }
  await write("/auth/session/artist", { artistId });
  const name = "River Room";
  const prospect = await write("/booking-prospects", { kind: "venue", name, city: "Portland", status: "qualified" });
  const campaign = await write("/booking-campaigns", {
    name: `Example Summer ${suffix}`, subjectTemplate: "Summer dates", bodyTemplate: "Any open nights?",
    defaultFollowUpDays: 7, deliveryMode: "draft_only"
  });
  const recipients = `/booking-campaigns/${campaign.id}/recipients`;
  const pitch = await write(recipients, { prospectId: prospect.id });
  await write(`${recipients}/${pitch.id}`, { status: "replied" }, "PATCH");

  await page.goto("/booking?tab=campaigns");
  const row = page.getByRole("article", { name, exact: true });
  await row.getByRole("button", { name: /said yes/i }).click();
  const confirm = row.getByRole("button", { name: "Confirm show and prepare drafts" });
  await confirm.click();
  await expect(row.getByLabel("Show date")).toHaveValue("");
  await expect(row.getByLabel("Start time")).toHaveValue("");
  await expect(row.getByLabel("Venue timezone")).toHaveValue("");
  await row.getByLabel("Show title").fill("River Room Summer Night");
  await row.getByLabel("Show date").fill("2041-06-21");
  await row.getByLabel("Start time").fill("21:30");
  await row.getByLabel("Venue timezone").selectOption("America/Los_Angeles");
  await row.getByLabel("Fee (USD, optional)").fill("350.00");
  await row.getByLabel("Show notes").fill("Bring stands");
  const form = row.getByRole("form");
  await form.evaluate(el => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/pitch-show-form.png" });
  const button = await confirm.boundingBox();
  const tabs = await page.getByTestId("band-tab-bar").boundingBox();
  expect(button!.y + button!.height).toBeLessThanOrEqual(tabs!.y);
  await expect(form).toHaveText(/^Show title/i);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await confirm.click();
  await expect(row).toContainText("Show confirmed");
  await expect(row).toContainText("Jun 21, 2041");
  await expect(row).toContainText("9:30 PM");
  await expect(row.getByRole("button", { name: /said yes/i })).toHaveCount(0);
  await expect(row.getByRole("link", { name: "Review promotion drafts" })).toBeVisible();
  await row.evaluate(el => el.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/pitch-show-confirmed.png" });
  await page.reload();
  await expect(row.getByRole("link", { name: "Review promotion drafts" })).toBeVisible();
  await expect(row).not.toContainText("Confirm the show in Band Operations");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await row.getByRole("link", { name: "Review promotion drafts" }).click();
  await expect(page).toHaveURL(/\/operations\/events\/[^/]+\/promotion/);
  const announcement = page.locator("#announce");
  await expect(announcement.locator("summary")).toBeVisible();
  await expect(announcement.locator("summary")).toHaveAccessibleName("Announce the show Up next · May 27, 2041");
  await expect(announcement.getByRole("heading", { name: "Instagram draft" })).toBeVisible();
  await expect(announcement).toContainText(`${name} · Portland · Fri, Jun 21, 2041, 9:30 PM PDT`);
});
