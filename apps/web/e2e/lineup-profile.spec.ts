import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

test("Shows opens Band profile with Add member in view on a phone", async ({ page }, testInfo) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Harbor Band ${Date.now()}` }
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
  await post("/events", {
    type: "gig", status: "confirmed", title: "Harbor Night", timezone: "UTC",
    startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString()
  });
  await page.goto("/operations");
  const next = page.getByTestId("ops-show-control-primary");
  await expect(next).toHaveAccessibleName("Add people on Band profile");
  await next.click();
  await expect(page.getByRole("heading", { name: "Band profile", exact: true })).toBeVisible();
  const add = page.getByRole("button", { name: "Add member", exact: true });
  await expect(add).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("heading", { name: "Band members" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const screenshot = await page.screenshot({ path: "e2e-artifacts/mobile-390/band-members.png" });
  await testInfo.attach("band-members-390", { body: screenshot, contentType: "image/png" });
  await add.click();
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
});
