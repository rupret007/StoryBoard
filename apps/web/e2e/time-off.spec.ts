import { test, expect } from "@playwright/test";

const apiUrl = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const webUrl = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

test("blocked dates warn after gig creation and clear after removal", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Dev login (local only)" }).click();
  const me = await (await page.request.get(`${apiUrl}/auth/me`)).json();
  const workspace = await page.request.post(`${apiUrl}/onboarding/additional-artist`, {
    headers: { origin: webUrl },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Time Off ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const member = await page.request.post(`${apiUrl}/manager/members`, {
    headers: { "x-artist-id": artistId, origin: webUrl }, data: { name: "Example Player" }
  });
  expect(member.ok(), await member.text()).toBe(true);

  await page.goto("/operations#time-off");
  const timeOff = page.locator("#time-off");
  await timeOff.getByLabel("Member", { exact: true }).selectOption({ label: "Example Player" });
  await timeOff.getByLabel("From", { exact: true }).fill("2099-06-04");
  await timeOff.getByLabel("To", { exact: true }).fill("2099-06-06");
  await timeOff.getByRole("button", { name: "Add time off" }).click();
  await expect(timeOff).toContainText("2099-06-04 - 2099-06-06");

  const form = page.locator("#ops-add-event");
  await form.getByLabel("Title", { exact: true }).fill("Example Gig");
  await form.getByLabel("Starts", { exact: true }).fill("2099-06-05T18:00");
  await form.getByRole("button", { name: "Add event", exact: true }).click();
  const warning = "Conflict: Example Player is unavailable (2099-06-04 - 2099-06-06)";
  await expect(form.getByRole("status")).toHaveText(warning);
  const card = page.getByRole("article").filter({ has: page.getByText("Example Gig", { exact: true }) });
  await expect(card.getByRole("status")).toHaveText(warning);
  const dayOfHref = await card.getByRole("link", { name: "Open day-of view" }).getAttribute("href");
  await page.goto(dayOfHref!);
  await expect(page.getByRole("status").filter({ hasText: warning })).toBeVisible();
  await page.goto("/operations#time-off");

  await timeOff.getByRole("button", { name: /Remove time off for Example Player/ }).click();
  await expect(timeOff).toContainText("No one has blocked any dates.");
  await expect(card).toBeVisible();
  await expect(card.getByRole("status").filter({ hasText: "Conflict:" })).toHaveCount(0);
});
