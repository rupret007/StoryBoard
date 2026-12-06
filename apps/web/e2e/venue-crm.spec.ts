// Pattern adapted from MioPalco (MIT) — reimplemented, no code copied.
import { expect, test } from "@playwright/test";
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
  const month = new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" }).format(new Date());
  const programmingMonth = page.getByRole("button", { name: month, exact: true });
  await programmingMonth.click();
  await expect(programmingMonth).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Next contact", { exact: true }).fill("2020-01-01");

  // Keep the background refresh pending after the real PATCH has succeeded.
  let releaseRefresh!: () => void;
  const refreshReleased = new Promise<void>((resolve) => { releaseRefresh = resolve; });
  await page.route("**/venues?**", async (route) => {
    if (route.request().headers().rsc === "1") await refreshReleased;
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: "Save venue schedule" }).click();
    await expect(page.getByText("Venue schedule saved.", { exact: true })).toBeVisible();
    await expect(page.getByText("Books now", { exact: true })).toBeVisible();
    const dueFilter = page.getByRole("button", { name: "Due to contact" });
    await dueFilter.click();
    await expect(dueFilter).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Contact due · 2020-01-01")).toBeVisible();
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
