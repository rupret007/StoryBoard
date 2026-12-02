import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test("phone records and undoes a show's merch sale", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Merch ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const show = await page.request.post(`${api}/events`, {
    headers: { origin: web, "x-artist-id": artistId },
    data: { title: "Example Hall Show", type: "gig", status: "confirmed", startsAt: "2030-10-12T17:00:00Z", timezone: "America/Chicago" }
  });
  expect(show.ok(), await show.text()).toBe(true);
  const { id } = await show.json();

  await page.goto("/operations#merch");
  const inventory = page.locator("#merch");
  await inventory.getByLabel("Name", { exact: true }).fill("Example Tee");
  await inventory.getByLabel("Price (USD)").fill("15.00");
  await inventory.getByLabel("Starting count").fill("10");
  await inventory.getByRole("button", { name: "Add item" }).click();
  await expect(inventory.getByRole("row", { name: /Example Tee/ }).getByRole("cell", { name: "10" })).toBeVisible();

  await page.goto(`/operations/events/${id}`);
  const item = page.getByRole("combobox", { name: "Item", exact: true });
  await item.selectOption({ label: "Example Tee (10 on hand)" });
  await page.getByLabel("Quantity", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Record sale" }).click();
  await expect(item).toContainText("Example Tee (8 on hand)");
  await expect(page.getByText("Merch gross tonight: $30.00", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(item).toContainText("Example Tee (10 on hand)");
  await expect(page.getByText("No merch sales recorded for this show.")).toBeVisible();
  await expect(page.getByText("Merch gross tonight: $0.00", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
