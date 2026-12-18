import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ timezoneId: "UTC" });

test("a show appears in both calendar views and the month grid fits a phone", async ({ page }) => {
  const title = `Test Show ${"Example".repeat(18)}`;
  await page.goto(`${api}/auth/dev/login`);
  // Use a separate band so this show never appears in other specs' shared dev band.
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Calendar ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  await page.goto("/operations?tab=events");
  const add = page.locator("#ops-add-event");
  await add.getByLabel("Title").fill(title);
  await add.getByLabel("Starts").fill("2042-06-05T19:30");
  const saved = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/events");
  await add.getByRole("button", { name: "Add event" }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = await response.json() as { id: string };
  const dayOf = `/operations/events/${id}`;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/calendar?view=month&month=2042-06");
  const grid = page.getByRole("table", { name: "June 2042 calendar" });
  const showDay = grid.getByRole("cell", { name: /June 5, 2042/ });
  await expect(showDay.getByRole("link", { name: new RegExp(title) })).toHaveAttribute("href", "/calendar?view=agenda&month=2042-06#2042-06-05");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole("link", { name: "Agenda", exact: true }).click();
  await expect(page).toHaveURL(/view=agenda&month=2042-06$/);
  const agendaShow = page.getByRole("link", { name: new RegExp(title) });
  await expect(agendaShow).toBeVisible();
  await expect(agendaShow).toHaveAttribute("href", dayOf);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("link", { name: "Next month" }).click();
  await expect(page.getByText("Nothing on the calendar for July 2042", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Add a show", exact: true })).toHaveAttribute("href", "/operations?tab=events#ops-add-event");
  await page.getByRole("link", { name: "Previous month" }).click();
  await expect(agendaShow).toBeVisible();
});
