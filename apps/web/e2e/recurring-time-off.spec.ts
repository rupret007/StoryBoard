import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

test("weekly time off warns on matching shows and clears after removal", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Recurring Time Off ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { "x-artist-id": artistId, origin: web };
  const member = await page.request.post(`${api}/manager/members`, { headers, data: { name: "Example Player" } });
  expect(member.ok(), await member.text()).toBe(true);
  async function createShow(title: string, day: string) {
    const show = await page.request.post(`${api}/events`, {
      headers, data: { type: "gig", title, timezone: "UTC", startsAt: `${day}T18:00:00Z` }
    });
    expect(show.ok(), await show.text()).toBe(true);
    const { id } = await show.json();
    return page.locator(`#event-${id}`);
  }
  const tuesday = await createShow("Example Tuesday Show", "2099-06-02");
  const wednesday = await createShow("Example Wednesday Show", "2099-06-03");

  await page.goto("/operations#time-off");
  const timeOff = page.locator("#time-off");
  await timeOff.getByLabel("Member", { exact: true }).selectOption({ label: "Example Player" });
  await timeOff.getByLabel("Repeats", { exact: true }).selectOption("monthly");
  await expect(timeOff.getByLabel("Day of month", { exact: true }).locator("option")).toHaveCount(31);
  await timeOff.getByLabel("Repeats", { exact: true }).selectOption("weekly");
  await timeOff.getByLabel("Weekday", { exact: true }).selectOption({ label: "Tuesday" });
  await timeOff.getByLabel("From", { exact: true }).fill("2099-06-01");
  await timeOff.getByLabel("Until (optional)", { exact: true }).fill("2099-06-30");
  await timeOff.getByRole("button", { name: "Add time off" }).click();
  const remove = timeOff.getByRole("button", { name: "Remove recurring time off for Example Player, Every Tuesday" });
  await expect(remove).toBeVisible();
  const warning = tuesday.getByText("Example Player — away (every Tuesday)", { exact: true });
  await expect(warning).toBeVisible();
  await expect(wednesday).toBeVisible();
  await expect(wednesday.getByText(/away/)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  page.once("dialog", (dialog) => dialog.accept());
  await remove.click();
  await expect(remove).toHaveCount(0);
  await expect(warning).toHaveCount(0);
});
