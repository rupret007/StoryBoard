import { SHOW_STALE_WRITE_MESSAGE } from "@storyboard/shared";
import { expect, test, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

// The phone is on neither the band's clock nor US Central.
test.use({ timezoneId: "America/Los_Angeles", viewport: { width: 390, height: 844 } });

async function openShows(page: Page, name: string, timezone?: string) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band ${name} ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  if (timezone) {
    const saved = await page.request.put(`${api}/manager/settings`, { headers: { origin: web, "x-artist-id": artistId }, data: { timezone } });
    expect(saved.ok(), await saved.text()).toBe(true);
  }
  await page.goto("/operations?tab=events");
}

async function saveShow(page: Page, button: string | RegExp) {
  const saved = page.waitForResponse((response) =>
    ["POST", "PATCH"].includes(response.request().method()) && /^\/events(\/[^/]+)?$/.test(new URL(response.url()).pathname));
  await page.getByRole("button", { name: button }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  return response.request().postDataJSON();
}

test("a London show dated after it was added stays on London time in both editors", async ({ page }) => {
  await openShows(page, "Zone London", "Europe/London");
  await page.locator("#ops-add-event").getByLabel("Title").fill("Harbor Night");
  await saveShow(page, "Add event");

  await expect(page.getByLabel("Timezone for Harbor Night", { exact: true })).toHaveValue("Europe/London");
  await page.getByLabel("Starts for Harbor Night").fill("2042-05-09T20:00");
  expect(await saveShow(page, "Save show details")).toMatchObject({ startsAt: "2042-05-09T19:00:00.000Z", timezone: "Europe/London" });

  await page.getByText("Manage readiness details").click();
  await expect(page.getByLabel("Event timezone for Harbor Night")).toHaveValue("Europe/London");
  await expect(page.getByLabel("Event start for Harbor Night")).toHaveValue("2042-05-09T20:00");
  await page.getByLabel("Load-in for Harbor Night").fill("2042-05-09T16:30");
  expect(await saveShow(page, "Save event details")).toMatchObject({
    startsAt: "2042-05-09T19:00:00.000Z", loadInAt: "2042-05-09T15:30:00.000Z", timezone: "Europe/London"
  });
});

test("a show saved on Central can be moved to London on its card, and its details keep that", async ({ page }) => {
  await openShows(page, "Zone Corrected");
  // A slow phone: the page shows a save a moment after the save itself is answered.
  await page.route((url) => url.pathname === "/operations", async (route) => {
    await new Promise((done) => setTimeout(done, 1000));
    await route.continue();
  });
  const add = page.locator("#ops-add-event");
  await add.getByLabel("Title").fill("Pier Night");
  await add.getByLabel("Starts").fill("2042-05-09T20:00");
  await saveShow(page, "Add event");
  await page.getByText("Manage readiness details").click();
  await page.getByLabel("Load-in for Pier Night").fill("2042-05-09T16:00");
  await saveShow(page, "Save event details");

  const zone = page.getByLabel("Timezone for Pier Night", { exact: true });
  await expect(zone).toHaveValue("America/Chicago");
  await zone.selectOption("Europe/London");
  expect(await saveShow(page, "Save show details")).toMatchObject({ startsAt: "2042-05-09T19:00:00.000Z", timezone: "Europe/London" });

  await expect(page.getByLabel("Event timezone for Pier Night")).toHaveValue("Europe/London");
  await expect(page.getByLabel("Load-in for Pier Night")).toHaveValue("2042-05-09T16:00");
  expect(await saveShow(page, "Save event details")).toMatchObject({
    startsAt: "2042-05-09T19:00:00.000Z", loadInAt: "2042-05-09T15:00:00.000Z", timezone: "Europe/London"
  });
});

// The page reloads a save differently when it was opened on another tab first, so check both ways in.
for (const [from, address] of [["Shows", "/operations?tab=events"], ["Deals", "/operations?tab=deals"], ["Music", "/operations?tab=music"]] as const) {
  test(`a load-in saved just before the leader changes tabs is still in the form when they come back, opened on ${from}`, async ({ page }) => {
    await openShows(page, `Tab Change ${from}`);
    await page.locator("#ops-add-event").getByLabel("Title").fill("Dock Night");
    await saveShow(page, "Add event");
    await page.goto(address);
    if (from !== "Shows") await page.getByRole("tab", { name: "Shows" }).click();
    // A slow phone: no reload is answered until both taps are done, however slow this machine is.
    let answer = () => {};
    const tapped = new Promise<void>((done) => { answer = done; });
    await page.route((url) => url.pathname === "/operations", async (route) => {
      await tapped;
      await route.continue();
    });
    const loadIn = page.getByLabel("Load-in for Dock Night");
    await page.getByText("Manage readiness details").click();
    await loadIn.fill("2042-05-09T16:00");
    const reloading = page.waitForRequest((request) => new URL(request.url()).pathname === "/operations");
    expect(await saveShow(page, "Save event details")).toMatchObject({ loadInAt: "2042-05-09T21:00:00.000Z" });
    await reloading;

    await page.getByRole("tab", { name: "Deals" }).click();
    await page.getByRole("tab", { name: "Shows" }).click();
    await page.getByText("Manage readiness details").click();
    // Until the saved load-in is on the page, a second save would put the old, empty one back.
    await expect(page.getByRole("button", { name: "Save event details" })).toBeDisabled();
    answer();
    await expect(loadIn).toHaveValue("2042-05-09T16:00");
    expect(await saveShow(page, "Save event details")).toMatchObject({ loadInAt: "2042-05-09T21:00:00.000Z" });
  });
}

test("a time corrected while the first save is still on its way stays", async ({ page }) => {
  await openShows(page, "Slow Phone");
  await page.locator("#ops-add-event").getByLabel("Title").fill("Late Fair");
  await saveShow(page, "Add event");
  await page.route("**/events/*", async (route) => {
    if (route.request().method() === "PATCH") await new Promise((done) => setTimeout(done, 800));
    await route.continue();
  });
  const start = page.getByLabel("Starts for Late Fair");
  await start.fill("2042-05-09T20:00");
  const first = saveShow(page, "Save show details");
  await expect(page.getByRole("button", { name: "Save show details" })).toBeDisabled();
  await start.fill("2042-05-09T20:30");
  await first;
  // The card's own date line shows that the reload with the first save has arrived.
  await expect(page.locator("article").filter({ hasText: "Late Fair" }).getByText(/8:00\sPM/)).toBeVisible();
  await expect(start).toHaveValue("2042-05-09T20:30");
  expect(await saveShow(page, "Save show details")).toMatchObject({ startsAt: "2042-05-10T01:30:00.000Z" });
});

for (const button of ["Save show details", "Save event details"]) {
  test(`an outdated page shows the bandmate's changes after ${button}`, async ({ page, browser }) => {
    await openShows(page, "Two phones", "America/Chicago");
    await page.locator("#ops-add-event").getByLabel("Title").fill("River Night");
    await saveShow(page, "Add event");
    await page.getByText("Manage readiness details").click();

    const other = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 } });
    try {
      const stale = await other.newPage();
      await stale.goto(`${web}/operations?tab=events`);
      const zone = stale.getByLabel("Timezone for River Night", { exact: true });
      const loadIn = stale.getByLabel("Load-in for River Night");
      await expect(zone).toHaveValue("America/Chicago");
      await stale.getByText("Manage readiness details").click();
      if (button === "Save show details") await zone.selectOption("America/New_York");
      else await loadIn.fill("2042-05-09T15:00");

      await page.getByLabel("Event timezone for River Night").selectOption("America/Denver");
      if (button === "Save event details") await page.getByLabel("Event start for River Night").fill("2042-05-09T20:00");
      await page.getByLabel("Load-in for River Night").fill("2042-05-09T16:30");
      await page.getByLabel("Production notes for River Night").fill("Use the side door");
      await saveShow(page, "Save event details");

      // Hold the refresh so the loading state is observable even on a fast server.
      let resume = () => {};
      const refreshing = new Promise<void>((resolve) => { resume = resolve; });
      await stale.route((url) => url.pathname === "/operations", async (route) => {
        await refreshing;
        await route.continue();
      });
      const patch = stale.waitForResponse((response) =>
        response.request().method() === "PATCH" && /^\/events\/[^/]+$/.test(new URL(response.url()).pathname));
      await stale.getByRole("button", { name: button }).click();
      expect((await patch).status()).toBe(409);
      const notice = stale.getByRole("alert").filter({ hasText: /bandmate changed this show/i });
      try {
        await expect(notice).toContainText("Loading the latest details…");
      } finally {
        resume();
      }
      await expect(notice).toContainText(/America\/Denver.*4:30\sPM/);
      await expect(notice).toBeInViewport({ ratio: 1 });
      await expect(notice).toBeFocused();
      await expect(notice).toHaveCSS("outline-style", "solid");
      await expect(zone).toHaveValue("America/Denver");
      await expect(stale.getByLabel("Event timezone for River Night")).toHaveValue("America/Denver");
      if (button === "Save event details") await expect(stale.getByLabel("Starts for River Night")).toHaveValue("2042-05-09T20:00");
      await expect(loadIn).toHaveValue("2042-05-09T16:30");
      await expect(stale.getByLabel("Production notes for River Night")).toHaveValue("Use the side door");

      await saveShow(stale, button);
      await page.reload();
      await page.getByText("Manage readiness details").click();
      await expect(page.getByLabel("Event timezone for River Night")).toHaveValue("America/Denver");
      await expect(page.getByLabel("Load-in for River Night")).toHaveValue("2042-05-09T16:30");
      await expect(page.getByLabel("Production notes for River Night")).toHaveValue("Use the side door");
    } finally {
      await other.close();
    }
  });

  test(`adding another show cannot make an old draft current before ${button}`, async ({ page, browser }) => {
    await openShows(page, "Draft refresh", "America/Chicago");
    await page.locator("#ops-add-event").getByLabel("Title").fill("Lake Night");
    await saveShow(page, "Add event");
    await page.getByText("Manage readiness details").click();

    const other = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 } });
    try {
      const stale = await other.newPage();
      await stale.goto(`${web}/operations?tab=events`);
      const card = stale.locator("article").filter({ hasText: "Lake Night" });
      await card.getByText("Manage readiness details").click();
      const zone = card.getByLabel("Timezone for Lake Night", { exact: true });
      const loadIn = card.getByLabel("Load-in for Lake Night");
      if (button === "Save show details") await zone.selectOption("America/New_York");
      else await loadIn.fill("2042-05-09T14:00");

      await page.getByLabel("Event timezone for Lake Night").selectOption("America/Denver");
      await page.getByLabel("Load-in for Lake Night").fill("2042-05-09T15:30");
      await page.getByLabel("Production notes for Lake Night").fill("Bring stands");
      await saveShow(page, "Save event details");

      // The workspace refresh updates the show list, but the typed edit is still based on the old show.
      await stale.locator("#ops-add-event").getByLabel("Title").fill("City Night");
      await saveShow(stale, "Add event");
      await expect(stale.getByLabel("Starts for City Night")).toBeVisible();
      if (button === "Save show details") await expect(zone).toHaveValue("America/New_York");
      else await expect(loadIn).toHaveValue("2042-05-09T14:00");
      const patch = stale.waitForResponse((response) => response.request().method() === "PATCH" && new URL(response.url()).pathname.startsWith("/events/"));
      await card.getByRole("button", { name: button }).click();
      expect((await patch).status()).toBe(409);
      const notice = card.getByRole("alert").filter({ hasText: /bandmate changed this show/i });
      await expect(notice).toContainText(/America\/Denver.*3:30\sPM/);
      await expect(notice).toBeFocused();
      await expect(zone).toHaveValue("America/Denver");
      await expect(loadIn).toHaveValue("2042-05-09T15:30");
      await expect(card.getByLabel("Production notes for Lake Night")).toHaveValue("Bring stands");
      await page.reload();
      await page.locator("article").filter({ hasText: "Lake Night" }).getByText("Manage readiness details").click();
      await expect(page.getByLabel("Event timezone for Lake Night")).toHaveValue("America/Denver");
      await expect(page.getByLabel("Load-in for Lake Night")).toHaveValue("2042-05-09T15:30");
    } finally {
      await other.close();
    }
  });
}

test("a saved show offers a retry during a stalled refresh without saving twice", async ({ page }) => {
  await openShows(page, "Stalled Refresh");
  await page.locator("#ops-add-event").getByLabel("Title").fill("Lake Night");
  await saveShow(page, "Add event");
  await page.getByLabel("Starts for Lake Night").fill("2042-05-09T20:00");

  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH" && new URL(request.url()).pathname.startsWith("/events/")) writes++;
  });
  // Hold only the first reload. The retry must work even if that request never returns.
  await page.route((url) => url.pathname === "/operations", () => {}, { times: 1 });
  await saveShow(page, "Save show details");
  const save = page.getByRole("button", { name: "Save show details" });
  await expect(save).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: "Show saved" })).toBeInViewport();
  const venue = page.getByLabel("Venue name for Lake Night");
  await venue.fill("New draft");
  await expect(page.getByRole("button", { name: "Retry refresh" })).toBeInViewport();
  const card = page.locator("article").filter({ hasText: "Lake Night" });
  await card.getByText("Lake Night", { exact: true }).evaluate((title) => title.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/show-refresh-stalled.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const recordedDate = card.getByText(/Date not recorded/i);
  await expect(recordedDate).toBeInViewport();
  // A trial click would scroll the line out from under a fixed banner.
  expect(await recordedDate.evaluate((line) => {
    const rect = line.getBoundingClientRect();
    return line.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })).toBe(true);
  await page.getByRole("button", { name: "Retry refresh" }).click();
  await expect(card.getByText(/8:00\sPM/)).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(venue).toHaveValue("New draft");
  await expect(page.getByRole("button", { name: "Retry refresh" })).toHaveCount(0);
  expect(writes).toBe(1);
});

test("choosing a different date on the show card drops the hold conflict acknowledgement", async ({ page }) => {
  await openShows(page, "New Date");
  await page.locator("#ops-add-event").getByLabel("Title").fill("River Night");
  await saveShow(page, "Add event");
  const start = page.getByLabel("Starts for River Night");
  await start.fill("2042-05-09T20:00");
  await page.route("**/events/*", (route) => route.fulfill({
    status: 409, json: { message: "Conflicts on that date: Main Hall hold." }
  }), { times: 1 });
  await page.getByRole("button", { name: "Save show details" }).click();
  await expect(page.getByRole("button", { name: "Save despite conflicts" })).toBeVisible();
  await start.fill("2042-05-10T20:00");
  await page.getByTestId(/^show-promotion-next-/).evaluate((form) => form.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/show-card-date.png" });
  const conflictButtons = await page.getByRole("button", { name: "Save despite conflicts" }).count();
  const body = await saveShow(page, /^Save (show details|despite conflicts)$/);
  expect(body.startsAt).toBe("2042-05-11T01:00:00.000Z");
  expect(body).not.toHaveProperty("acknowledgeConflicts");
  expect(conflictButtons).toBe(0);
});

async function rejectAfterLeavingShows(page: Page, message: string, returnBeforeResponse = false) {
  await openShows(page, "Delayed Conflict");
  await page.locator("#ops-add-event").getByLabel("Title").fill("River Night");
  await saveShow(page, "Add event");
  await page.getByLabel("Starts for River Night").fill("2042-05-09T20:00");

  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/events/*", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    await pending;
    await route.fulfill({ status: 409, json: { message } });
  });
  const saving = page.waitForRequest((request) => request.method() === "PATCH" && /\/events\/[^/]+$/.test(request.url()));
  await page.getByRole("button", { name: "Save show details" }).click();
  const request = await saving;
  const deals = page.getByRole("tab", { name: "Deals" });
  await deals.click();
  await expect(deals).toHaveAttribute("aria-selected", "true");
  if (returnBeforeResponse) {
    await page.getByRole("tab", { name: "Shows" }).click();
    await expect(page.getByLabel("Starts for River Night")).toHaveValue("");
  }
  release();
  expect((await request.response())?.status()).toBe(409);

  const warning = page.getByRole("alert").filter({ hasText: /show (was )?not saved/i });
  await expect(warning).toBeVisible();
  await expect(warning).toBeInViewport();
  await expect(page.getByRole("tab", { name: returnBeforeResponse ? "Shows" : "Deals" })).toHaveAttribute("aria-selected", "true");
  return warning;
}

const holdConflict = "Conflicts on that date: Main Hall hold.";

test("a date conflict after leaving Shows tells the user on Deals that the show was not saved", async ({ page }) => {
  const warning = await rejectAfterLeavingShows(page, holdConflict);
  await expect(warning).toContainText("River Night");
  await expect(warning).toContainText("date conflict");
  await expect(warning).toContainText("May 9, 2042");
  await expect(warning).toContainText("8:00 PM CDT");
  await expect(warning).toContainText(/enter .*again/i);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const path = "e2e-artifacts/mobile-390/show-conflict-on-deals.png";
  await page.screenshot({ path });
  await test.info().attach("Show conflict on Deals (390×844)", { path, contentType: "image/png" });
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(warning).toHaveCount(0);
  await page.getByRole("tab", { name: "Shows" }).click();
  await expect(page.getByLabel("Starts for River Night")).toHaveValue("");
});

test("a conflict after leaving Shows still warns when the user has returned", async ({ page }) => {
  await rejectAfterLeavingShows(page, holdConflict, true);
});

test("a stale edit after leaving Shows tells the user on Deals that the show was not saved", async ({ page }) => {
  const warning = await rejectAfterLeavingShows(page, SHOW_STALE_WRITE_MESSAGE);
  await expect(warning).toContainText("River Night");
  await expect(warning).toContainText(/bandmate changed/i);
});

test("a conflict after leaving Shows disappears when switching bands", async ({ page }) => {
  const warning = await rejectAfterLeavingShows(page, holdConflict);
  const band = page.getByRole("combobox", { name: "Band", exact: true });
  const documentBeforeSwitch = await page.evaluateHandle(() => document);
  const current = await band.inputValue();
  const other = await band.locator("option").evaluateAll((options, id) =>
    options.map((option) => option.getAttribute("value")).find((value) => value && value !== id), current);
  if (!other) throw new Error("Expected a second band");
  await band.selectOption(other);
  await expect(band).toHaveValue(other);
  expect(await documentBeforeSwitch.evaluate((before) => before === document)).toBe(true);
  await expect(warning).toHaveCount(0);
});

test("Deals keeps the offer form in view without empty show and booking cards", async ({ page }) => {
  await openShows(page, "First Offer");
  const deals = page.getByRole("tab", { name: "Deals" });
  await deals.click();
  await expect(deals).toHaveAttribute("aria-selected", "true");
  await expect(deals).toBeInViewport({ ratio: 1 });
  const record = page.getByRole("button", { name: "Record offer" });
  await expect(record).toBeInViewport({ ratio: 1 });
  const path = "e2e-artifacts/mobile-390/deals-first-offer.png";
  await page.mouse.move(0, 0);
  await page.screenshot({ path, animations: "disabled" });
  await test.info().attach("Deals before the first offer (390×844)", { path, contentType: "image/png" });
  await deals.click({ trial: true });
  await record.click({ trial: true });
  await expect(page.getByTestId("ops-show-control-posture")).toHaveCount(0);
});
