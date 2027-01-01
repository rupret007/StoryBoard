// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
import { expect, test } from "@playwright/test";
import { BAND_DEFAULT_TIME_ZONE } from "@storyboard/shared";
import { randomUUID } from "node:crypto";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test("records a venue's programming months and then confirms the pitch with a checklist", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band ${randomUUID()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  async function create(path: string, data: Record<string, string>) {
    const response = await page.request.post(`${api}${path}`, { headers: { origin: web, "x-artist-id": artistId }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const venue = await create("/venues", { name: "Example Hall", city: "Example City" });
  const pitch = await create("/booking-opportunities", { title: "Example Hall pitch", stage: "outreach", venueId: venue.id });
  await page.goto("/venues");
  await page.getByRole("button", { name: "View Example Hall pack" }).click();
  // This new workspace uses the default band clock, even when UTC is already in the next month.
  const month = new Intl.DateTimeFormat("en", { month: "long", timeZone: BAND_DEFAULT_TIME_ZONE }).format(new Date());
  const programmingMonth = page.getByRole("button", { name: month, exact: true });
  await programmingMonth.click();
  await expect(programmingMonth).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Next contact", { exact: true }).fill("2020-01-01");

  // Keep the background refresh pending after the real PATCH has succeeded.
  let releaseRefresh!: () => void;
  const refreshReleased = new Promise<void>((resolve) => { releaseRefresh = resolve; });
  let finishRefresh!: (ok: boolean) => void;
  const refreshFinished = new Promise<boolean>((resolve) => { finishRefresh = resolve; });
  await page.route("**/venues?**", async (route) => {
    const headers = route.request().headers();
    if (headers.rsc !== "1" || headers["next-router-prefetch"] || headers["next-router-segment-prefetch"]) {
      return route.continue();
    }
    await refreshReleased;
    const response = await route.fetch();
    await route.fulfill({ response });
    finishRefresh(response.ok());
  });
  try {
    await page.getByRole("button", { name: "Save venue schedule" }).click();
    await expect(page.getByText("Venue schedule saved.", { exact: true })).toBeVisible();
    await expect(page.getByText("Books now", { exact: true })).toBeVisible();
    const dueFilter = page.getByRole("button", { name: "Due to contact" });
    await dueFilter.click();
    await expect(dueFilter).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Contact due · 2020-01-01")).toBeVisible();

    // Wait for the real refresh response before checking persistence on reload.
    releaseRefresh();
    expect(await refreshFinished).toBe(true);
  } finally {
    releaseRefresh();
    await page.unrouteAll({ behavior: "wait" });
  }
  await page.reload();
  await expect(page.getByText("Books now", { exact: true })).toBeVisible();
  await expect(page.getByText("Contact due · 2020-01-01")).toBeVisible();

  await page.goto(`/booking?opportunity=${pitch.id}`);
  const card = page.locator(`#opportunity-${pitch.id}`);
  await card.getByRole("button", { name: "Booked it", exact: true }).click();
  await card.getByLabel("Show date").fill("2035-06-01");
  await card.getByLabel("Fee (USD)").fill("250.00");
  await card.getByLabel("Show notes").fill("Example show notes");
  await card.getByRole("button", { name: "Confirm show" }).click();
  const checklist = card.getByRole("region", { name: "Show checklist" });
  await expect(checklist.getByRole("listitem")).toHaveCount(6);
  await expect(checklist.getByRole("link", { name: "Open show" })).toHaveAttribute("href", /\/operations\/events\//);
  await expect(checklist.getByRole("link", { name: "Open tasks" })).toHaveAttribute("href", "/tasks");
  await page.reload();
  await expect(checklist.getByRole("listitem")).toHaveCount(6);
  await page.goto(`/venues?venue=${venue.id}`);
  await expect(page.getByLabel("Next contact", { exact: true })).toHaveValue("");
});

test("a held date leads from Today, Venues and Holds to an explicit show confirmation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const bandName = `Test Band ${randomUUID()}`;
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: bandName }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  async function create(path: string, data: Record<string, string>) {
    const response = await page.request.post(`${api}${path}`, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const venue = await create("/venues", { name: "Example Hold Hall", city: "Example City" });
  const booking = await create("/booking-opportunities", { title: "Example held show", stage: "offer", venueId: venue.id });
  const dateIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const date = dateIn(45);
  await create(`/booking/opportunities/${booking.id}/hold`, { date, expiresOn: dateIn(2) });
  const href = `/booking?opportunity=${booking.id}#opportunity-${booking.id}`;
  const heldCard = page.locator(`#opportunity-${booking.id}`);
  const review = heldCard.getByRole("form", { name: "Review held show" });
  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith(`/booking/opportunities/${booking.id}/booked`)) writes += 1;
  });

  await page.goto("/dashboard");
  const todayCard = page.getByTestId("manager-today");
  await expect(page.getByRole("combobox", { name: "Band", exact: true })).toHaveValue(artistId);
  const today = todayCard.getByRole("listitem").filter({ hasText: "Show on hold: Example held show" })
    .getByRole("link", { name: "Review and confirm show", exact: true });
  await expect(today).toHaveAttribute("href", href);
  await today.click();
  await expect(review.getByLabel("Show date")).toHaveValue(date);
  await expect(review).toContainText("BandDuder saves the show here. Nothing is sent to the venue.");

  await page.goto("/booking-loop");
  const fromWeeklyLoop = page.getByRole("link", { name: /Example held show/ });
  await expect(fromWeeklyLoop).toHaveAttribute("href", href);
  await fromWeeklyLoop.click();
  await expect(review.getByLabel("Show date")).toHaveValue(date);

  await page.goto(`/venues?venue=${venue.id}`);
  const fromVenue = page.getByRole("link", { name: "Review and confirm show" });
  await expect(fromVenue).toHaveAttribute("href", href);
  await fromVenue.click();
  await expect(review.getByLabel("Show date")).toHaveValue(date);

  await page.goto(`/booking#hold-${booking.id}`);
  const fromHold = page.locator(`#hold-${booking.id}`).getByRole("link", { name: "Review and confirm show" });
  await expect(fromHold).toHaveAttribute("href", href);
  await fromHold.click();
  await expect(review.getByLabel("Show date")).toHaveValue(date);
  expect(writes).toBe(0);

  await review.getByRole("button", { name: "Confirm show", exact: true }).click();
  await expect(heldCard.getByRole("region", { name: "Show checklist" }).getByRole("listitem")).toHaveCount(6);
  expect(writes).toBe(1);
  await page.reload();
  await expect(heldCard.getByRole("link", { name: "Open show" })).toBeVisible();
  await page.goto(`/venues?venue=${venue.id}`);
  await expect(page.getByRole("heading", { name: venue.name, exact: true })).toBeVisible();
  await expect(fromVenue).toHaveCount(0);
});
