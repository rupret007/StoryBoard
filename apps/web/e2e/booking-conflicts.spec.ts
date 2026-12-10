import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test("shows a gig conflict and still records a hold on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Booking ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  async function post(path: string, data: object) {
    const result = await page.request.post(`${api}${path}`, { headers, data });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  }
  const date = "2032-06-05";
  const gig = await post("/events", {
    type: "gig", status: "confirmed", title: "Example Hall show", startsAt: "2032-06-06T01:00:00Z", timezone: "America/Chicago"
  });
  const booking = await post("/booking-opportunities", { title: "Example Room", targetDate: date });

  await page.goto("/booking");
  const card = page.locator(`#opportunity-${booking.id}`);
  const warning = card.getByRole("status").filter({ hasText: "Conflicts on Sat, Jun 5" });
  const show = warning.getByRole("link", { name: "Example Hall show" });
  await expect(show).toHaveAttribute("href", `/operations/events/${gig.id}`);
  expect((await show.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.getByLabel("Target date (optional)").fill(date);
  await expect(page.getByRole("status").filter({ hasText: "Conflicts on Sat, Jun 5" })).toHaveCount(2);

  const editor = card.getByTestId(`booking-stage-editor-${booking.id}`);
  await editor.getByRole("combobox").selectOption("hold");
  await editor.getByRole("button", { name: "Review stage change" }).click();
  const review = editor.getByRole("region", { name: "Review stage for Example Room" });
  await expect(review.getByRole("status")).toHaveText("This date already has: Example Hall show. You can still continue.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await review.getByRole("button", { name: "Save reviewed stage" }).click();
  await expect(editor.getByRole("alert")).toContainText("Conflicts on that date: Example Hall show");
  await expect(page.getByLabel("View booking stage")).toHaveValue("target");
  await review.getByRole("button", { name: "Save despite conflicts" }).click();
  await expect(page.getByLabel("View booking stage")).toHaveValue("hold");
  await expect(card.getByRole("combobox")).toHaveValue("hold");
  const saved = await page.request.get(`${api}/booking-opportunities/${booking.id}`, { headers });
  expect(saved.ok()).toBe(true);
  expect((await saved.json()).stage).toBe("hold");
});
