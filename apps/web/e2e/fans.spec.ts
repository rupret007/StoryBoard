import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test("phone captures, imports and filters fans in its own band", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Fans ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const show = await page.request.post(`${api}/events`, {
    headers: { origin: web, "x-artist-id": artistId },
    data: { title: "Example Hall Show", type: "gig", status: "confirmed", startsAt: "2030-10-12T17:00:00Z", timezone: "America/Chicago" }
  });
  expect(show.ok(), await show.text()).toBe(true);
  const { id } = await show.json();

  await page.goto("/fans");
  await expect(page.getByText("No fans yet. Add the emails you collect at shows.")).toBeVisible();
  await page.getByLabel("Show", { exact: true }).selectOption(id);
  await page.getByLabel("Email", { exact: true }).fill("FIRST@example.com");
  await page.getByLabel("This fan asked to hear from the band").check();
  await page.getByRole("button", { name: "Add fan" }).click();
  const first = page.getByRole("row", { name: /first@example.com/ });
  await expect(first).toBeVisible();

  await page.getByLabel("One fan per line").fill("first@example.com\nsecond@example.com, Example Fan, Example City");
  await page.getByLabel("Everyone on this list asked to hear from the band").check();
  await page.getByRole("button", { name: "Import fans" }).click();
  await expect(page.getByText("1 added · 1 duplicates skipped · 0 invalid")).toBeVisible();
  await expect(page.getByRole("row", { name: /second@example.com/ })).toBeVisible();
  await first.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  await expect(page.getByText("1 subscribed · 1 unsubscribed")).toBeVisible();
  await expect(first).toHaveCount(0);
  await page.getByLabel("Status", { exact: true }).selectOption("unsubscribed");
  await expect(first.getByRole("button", { name: "Resubscribe" })).toBeVisible();
  const download = page.getByRole("link", { name: "Download CSV" });
  await expect(download).toHaveAttribute("href", /status=unsubscribed/);
  const csv = await page.request.get((await download.getAttribute("href"))!);
  expect(csv.headers()["content-disposition"]).toMatch(/attachment; filename="fans-.*\.csv"/);
  expect(await csv.text()).toContain("first@example.com");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  await page.goto(`/operations/events/${id}`);
  await expect(page.getByRole("link", { name: "Fans from this show: 2" })).toHaveAttribute("href", `/fans?eventId=${id}`);
});
