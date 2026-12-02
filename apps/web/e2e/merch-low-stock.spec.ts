import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test("phone shows low stock and adds show merch to settlement gross after confirmation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Low Stock ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  async function post(path: string, data: object) {
    const result = await page.request.post(`${api}${path}`, { headers: { origin: web, "x-artist-id": artistId }, data });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  }
  const show = await post("/events", {
    title: "Example Hall Show", type: "gig", status: "confirmed", startsAt: "2030-10-12T17:00:00Z", timezone: "America/Chicago"
  });
  const settlement = await post("/settlements", { eventId: show.id, grossMinor: 10000 });
  async function expectPhoneFit() {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }

  await page.goto("/operations#merch");
  const inventory = page.locator("#merch");
  await inventory.getByLabel("Name", { exact: true }).fill("Example Tee");
  await inventory.getByLabel("Size or variant (optional)").fill("M");
  await inventory.getByLabel("Price (USD)").fill("15.00");
  await inventory.getByLabel("Starting count").fill("5");
  await inventory.getByLabel("Alert when stock is at or below").fill("3");
  await inventory.getByRole("button", { name: "Add item" }).click();
  const row = inventory.getByRole("row", { name: /Example Tee/ });
  await expect(row.getByRole("cell", { name: "5", exact: true })).toBeVisible();
  await expect(row.getByText("Low stock", { exact: true })).toHaveCount(0);

  await page.goto(`/operations/events/${show.id}`);
  const item = page.getByRole("combobox", { name: "Item", exact: true });
  await item.selectOption({ label: "Example Tee · M (5 on hand)" });
  await page.getByLabel("Quantity", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Record sale" }).click();
  await expect(item).toContainText("Example Tee · M (3 on hand)");
  await expectPhoneFit();

  await page.goto("/operations#merch");
  await expect(row.getByText("Low stock", { exact: true })).toBeVisible();
  await expect(inventory.getByText("1 item running low: Example Tee (M) – 3 left", { exact: true })).toBeVisible();
  await expectPhoneFit();

  await page.goto("/operations?tab=deals");
  const settlementCard = page.locator("#ops-settlement");
  const merchLine = settlementCard.getByText("Merch sold at this show: $30.00 (2 items)", { exact: true });
  await expect(merchLine).toBeVisible();
  await expect(settlementCard.getByText("Gross $100.00", { exact: true })).toBeVisible();
  page.once("dialog", async (dialog) => {
    expect(dialog.type()).toBe("confirm");
    expect(dialog.message()).toContain("$100.00 to $130.00");
    await dialog.accept();
  });
  const add = settlementCard.getByRole("button", { name: "Add merch to gross" });
  await add.click();
  await expect(settlementCard.getByText("Gross $130.00", { exact: true })).toBeVisible();
  await expectPhoneFit();
  // The server records the merch as included: no second add is offered, and a direct repeat is refused.
  await expect(add).toHaveCount(0);
  await expect(settlementCard.getByText("All of this merch is already included in the gross.", { exact: true })).toBeVisible();
  const repeat = await page.request.post(`${api}/settlements/${settlement.id}/merch`, { headers: { origin: web, "x-artist-id": artistId }, data: {} });
  expect(repeat.status()).toBe(409);
  await page.reload();
  await expect(settlementCard.getByText("Gross $130.00", { exact: true })).toBeVisible();

  await post(`/settlements/${settlement.id}/finalize`, {});
  await page.reload();
  await expect(merchLine).toBeVisible();
  await expect(add).toHaveCount(0);
  await expectPhoneFit();
});
