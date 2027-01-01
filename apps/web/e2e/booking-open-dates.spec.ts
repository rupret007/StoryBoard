import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

test("the booking agent offers the band's saved show nights on a phone", async ({ page }) => {
  await page.goto("/login");
  const login = page.getByRole("link", { name: "Dev login (local only)" });
  const api = new URL((await login.getAttribute("href"))!).origin;
  const web = new URL(page.url()).origin;
  await login.click();
  await expect(page.getByTestId("dashboard-loaded")).toBeVisible();

  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: {
      sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId,
      name: `Test Band Open Dates ${Date.now()}`
    }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();

  await page.goto("/band#booking-profile");
  const profile = page.locator("#booking-profile");
  for (const night of ["Thursday", "Friday", "Saturday"]) await profile.getByRole("checkbox", { name: night }).uncheck();
  await profile.getByRole("checkbox", { name: "Tuesday" }).check();
  await profile.getByRole("spinbutton", { name: "Typical draw (people)" }).fill("150");
  const saved = page.waitForResponse((response) => response.url() === `${api}/booking-profile` && response.request().method() === "PUT");
  await profile.getByRole("button", { name: "Save profile" }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  expect(response.request().headers()["x-artist-id"]).toBe(artistId);
  expect((await response.json()).profile).toMatchObject({ preferredShowDays: [2], typicalDraw: 150 });

  await page.goto("/booking-agent");
  const dates = page.locator("#booking-open-dates");
  await expect(dates.getByRole("heading", { name: "Open dates the agent will offer" })).toBeVisible();
  await expect(dates.getByRole("listitem")).toHaveCount(6);
  await expect(dates.getByText(/^Tue, /)).toHaveCount(6);
  await expect(dates.getByRole("link", { name: "View calendar" })).toHaveAttribute("href", "/calendar");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test.describe("Booking Push", () => {
  test.use({ hasTouch: true });

  async function openBookingPush(page: Page, baseURL: string, name: string) {
    const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
    await page.goto(`${api}/auth/dev/login`);
    const me = await (await page.request.get(`${api}/auth/me`)).json();
    const origin = new URL(baseURL).origin;
    const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
      headers: { origin },
      data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name }
    });
    expect(workspace.ok(), await workspace.text()).toBe(true);
    const { artistId } = await workspace.json();
    const session = await page.request.get(`${api}/auth/me`);
    expect((await session.json()).currentArtistId).toBe(artistId);

    await page.goto("/booking-agent");
    return { api, headers: { origin, "x-artist-id": artistId } };
  }

  test("a confirmed show removes its local night from a three-date preview", async ({ page, baseURL }) => {
    const { api, headers } = await openBookingPush(page, baseURL!, "River Road Trio");
    const dates = page.locator("#booking-open-dates");
    const nights = dates.getByRole("checkbox");
    const draft = dates.getByRole("region", { name: "Unsent draft" });
    await expect(nights).toHaveCount(6);
    const [first, middle, last] = await dates.locator("time").allTextContents();
    if (!first || !middle || !last) throw new Error("Expected three labeled Booking Push dates");
    for (const index of [0, 1, 2]) await nights.nth(index).tap();
    for (const night of [first, middle, last]) await expect(draft).toContainText(night);

    // A Chicago evening show falls on the following UTC day.
    const day = await dates.locator("time").nth(1).getAttribute("datetime");
    const show = await page.request.post(`${api}/events`, {
      headers,
      data: {
        type: "gig", status: "confirmed", title: "Maple Hall", timezone: "America/Chicago",
        startsAt: new Date(`${day}T20:00:00-05:00`).toISOString()
      }
    });
    expect(show.ok(), await show.text()).toBe(true);

    // A failed refresh must not let the old three-night draft through.
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/booking-profile/open-dates", async route => {
      await pending;
      await route.abort();
    }, { times: 1 });
    try {
      await nights.nth(1).tap();
      await nights.nth(1).tap();
      await expect(nights.nth(1)).toBeChecked();
      await expect(dates.getByText("Checking your calendar for open nights…")).toBeVisible();
      await expect(draft).toHaveCount(0);
      await dates.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-push-checking.png" });
    } finally {
      release();
    }
    await expect(dates.getByText("Open dates could not be rechecked.")).toBeVisible();
    await expect(draft).toHaveCount(0);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-push-retry.png" });
    await dates.getByRole("button", { name: "Check dates again" }).tap();
    await expect(draft).toContainText(`We’re available on ${first} or ${last}.`);
    await expect(draft).not.toContainText(middle);
    await expect(dates.getByText(`${middle} is no longer open.`)).toBeVisible();
    await dates.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-push-rechecked.png" });

    await page.reload();
    await expect(nights).toHaveCount(6);
    await expect(dates.getByRole("checkbox", { name: middle, exact: true })).toHaveCount(0);
    for (const name of [first, last]) await dates.getByRole("checkbox", { name, exact: true }).tap();
    await expect(draft).toContainText(`We’re available on ${first} or ${last}.`);
    await expect(draft).not.toContainText(middle);
    await dates.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-push-confirmed.png" });
  });

  test("a show moved in another tab is honoured by an already open Booking Push", async ({ page, baseURL }) => {
    const { api, headers } = await openBookingPush(page, baseURL!, "Maple Hall Quartet");
    const dates = page.locator("#booking-open-dates");
    const draft = dates.getByRole("region", { name: "Unsent draft" });
    await expect(dates.getByRole("checkbox")).toHaveCount(6);
    const [first, second, third] = await dates.locator("time").allTextContents();
    if (!first || !second || !third) throw new Error("Expected three labeled Booking Push dates");
    const secondDay = await dates.locator("time").nth(1).getAttribute("datetime");
    const thirdDay = await dates.locator("time").nth(2).getAttribute("datetime");

    // A Chicago evening show falls on the following UTC day.
    const evening = (day: string | null) => new Date(`${day}T20:00:00-05:00`).toISOString();
    const show = await page.request.post(`${api}/events`, {
      headers,
      data: { type: "gig", status: "confirmed", title: "Maple Hall", timezone: "America/Chicago", startsAt: evening(thirdDay) }
    });
    expect(show.ok(), await show.text()).toBe(true);
    const { id } = await show.json();
    await page.reload();
    await expect(dates.getByRole("checkbox", { name: third, exact: true })).toHaveCount(0);

    // Another tab moves the show onto the second night. This tab is never reloaded.
    const shows = await page.context().newPage();
    await shows.goto("/operations?tab=events");
    const starts = shows.getByLabel("Starts for Maple Hall");
    await expect(shows.getByLabel("Timezone for Maple Hall", { exact: true })).toHaveValue("America/Chicago");
    await starts.fill(`${secondDay}T21:30`);
    const save = shows.waitForResponse(response => response.url() === `${api}/events/${id}` && response.request().method() === "PATCH");
    await shows.getByRole("button", { name: "Confirm show and prepare drafts" }).tap();
    const saved = await save;
    expect(saved.ok(), await saved.text()).toBe(true);
    await shows.reload();
    await expect(starts).toHaveValue(`${secondDay}T21:30`);
    await shows.close();
    await page.bringToFront();

    const moveShow = async (day: string | null) => {
      const moved = await page.request.patch(`${api}/events/${id}`, { headers, data: { startsAt: evening(day) } });
      expect(moved.ok(), await moved.text()).toBe(true);
    };
    const night = (name: string) => dates.getByRole("checkbox", { name, exact: true });
    await night(first).tap();

    await expect(draft).toContainText(`We’re available on ${first}.`);
    await expect(draft).not.toContainText(second);
    await expect(dates.getByRole("checkbox", { name: second, exact: true })).toHaveCount(0);
    await expect(dates.getByRole("checkbox", { name: third, exact: true })).toHaveCount(1);
    await expect(dates.getByText(`${second} is no longer open.`)).toHaveCount(0);

    // The next tap is on a night just taken by the reverse move.
    await moveShow(thirdDay);
    await night(third).tap();
    await expect(dates.getByText(`${third} is no longer open.`)).toBeVisible();
    await expect(night(third)).toHaveCount(0);
    await expect(night(second)).toBeVisible();
    await expect(draft).toContainText(`We’re available on ${first}.`);
    await dates.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-push-rescheduled.png" });

    // A rejected night can reappear as a choice, never as an unsolicited selection.
    await night(first).tap();
    await expect(draft).toHaveCount(0);
    await moveShow(secondDay);
    await night(first).tap();
    await expect(night(third)).toBeVisible();
    await expect(night(third)).not.toBeChecked();
    await expect(draft).toContainText(`We’re available on ${first}.`);
  });

  test("two selected open nights appear in the band's unsent draft", async ({ page, baseURL }) => {
    const name = "Cedar Lights and the Prairie Ramblers";
    await openBookingPush(page, baseURL!, name);
    const dates = page.locator("#booking-open-dates");
    const nights = dates.getByRole("checkbox");
    await expect(nights).toHaveCount(6);
    const labels = await dates.locator("time").allTextContents();
    const draft = dates.getByRole("region", { name: "Unsent draft" });
    await expect(draft).toHaveCount(0);
    const writes: string[] = [];
    page.on("request", request => {
      if (!["GET", "OPTIONS"].includes(request.method())) writes.push(request.url());
    });

    await nights.nth(0).tap();
    await nights.nth(2).tap();
    await expect(draft).toBeVisible();
    await expect(draft).toContainText(name);
    await expect(draft).toContainText(labels[0]!);
    await expect(draft).toContainText(labels[2]!);
    await expect(draft).not.toContainText(labels[1]!);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await dates.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(dates.getByRole("group", { name: "Booking Push" })).toBeInViewport({ ratio: 1 });
    await expect(draft).toBeInViewport({ ratio: 1 });
    for (const label of await dates.locator("label").all()) {
      const box = await label.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: "e2e-artifacts/mobile-390/booking-push.png" });

    await nights.nth(0).tap();
    await expect(draft).not.toContainText(labels[0]!);
    await expect(draft).toContainText(labels[2]!);
    await nights.nth(2).tap();
    await expect(draft).toHaveCount(0);
    expect(writes).toEqual([]);
  });
});
