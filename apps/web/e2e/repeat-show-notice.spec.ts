import { expect, test, type Locator, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ timezoneId: "UTC", viewport: { width: 390, height: 844 } });

const shows = [
  { title: "Early Fair", starts: "2042-05-02T17:00" },
  { title: "Harbor Night", starts: "2042-05-09T20:00" },
  { title: "Late Fair", starts: "2042-05-16T21:00" }
];

/** What the person can read right now. Never scrolls, and fixed phone chrome counts as covering. */
async function readableNow(target: Locator) {
  return target.evaluate((node) => {
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    return [box.top + 2, box.top + box.height / 2, box.bottom - 2].every((y) => {
      const top = document.elementFromPoint(box.left + box.width / 2, y);
      return Boolean(top && (node.contains(top) || top.contains(node)));
    });
  });
}

async function repeatHarborNight(page: Page) {
  const add = page.locator("#ops-add-event");
  await add.getByLabel("Title").fill(shows[1]!.title);
  await add.getByLabel("Starts").fill(shows[1]!.starts);
  // The fixture below records the show at 20:00 UTC.
  await add.getByLabel("Show timezone").selectOption("UTC");
  const saved = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/events");
  await add.getByRole("button", { name: "Add event" }).click();
  expect(await (await saved).json()).toMatchObject({ title: shows[1]!.title, alreadyRecorded: true });
}

async function openShows(page: Page, existing = shows) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Repeat Notice ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  for (const show of existing) {
    const saved = await page.request.post(`${api}/events`, {
      headers: { origin: web, "x-artist-id": artistId },
      data: { title: show.title, type: "gig", status: "draft", startsAt: `${show.starts}:00.000Z` }
    });
    expect(saved.ok(), await saved.text()).toBe(true);
  }
  await page.goto("/operations?tab=events");
}

test("a repeated show says so, with Add another, where the phone lands", async ({ page }) => {
  await openShows(page);
  const harborNights = page.locator("article").filter({ hasText: "Harbor Night" });
  await expect(harborNights).toHaveCount(1);
  const notice = page.getByText("This show is already on the list.");
  const another = page.getByRole("button", { name: "Add another with this name and time" });

  await expect(page.locator("#ops-add-event").getByLabel("Show timezone")).toHaveValue("America/Chicago");
  await repeatHarborNight(page);
  await expect.poll(() => readableNow(notice), "the notice is on screen without scrolling").toBe(true);
  expect(await readableNow(another), "Add another is on screen without scrolling").toBe(true);
  expect(await readableNow(harborNights.getByText("Harbor Night", { exact: true }).first()), "the show it names is on screen too").toBe(true);

  // The same show again. The page is already on that show, so it has to come back to the notice.
  await repeatHarborNight(page);
  await expect.poll(() => readableNow(notice), "a second repeat comes back to the notice").toBe(true);
  expect(await readableNow(another)).toBe(true);
  await expect(harborNights).toHaveCount(1);
  expect((await another.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // Both copies are listed and the page stayed there instead of jumping to the top.
  await another.click();
  await expect(harborNights).toHaveCount(2);
  await expect(notice).toHaveCount(0);
  expect(await readableNow(harborNights.first().getByText("Harbor Night", { exact: true }).first()), "the copy is on screen without scrolling").toBe(true);
});

test("adding a show lands on its next readiness step without scrolling", async ({ page }) => {
  await openShows(page, []);
  const add = page.locator("#ops-add-event");
  await add.getByLabel("Title").fill("Park stage");
  const day = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  await add.getByLabel("Starts").fill(`${day}T19:30`);
  const saved = page.waitForResponse(response =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/events");
  await add.getByRole("button", { name: "Add event" }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  const { id } = await response.json();
  const next = page.getByTestId(`event-next-action-${id}`);
  await expect(next).toHaveText(/^Next: .+/);
  await expect.poll(() => readableNow(next), "the saved show's next step is on screen").toBe(true);
});

for (const action of ["Add event", "Save show details", "Save event details"]) {
  test(`with three shows a failed ${action} stays on screen with a retry`, async ({ page }) => {
    await openShows(page);
    const cards = page.locator("article[id^=event-]");
    await expect(cards).toHaveCount(3);
    const adding = action === "Add event";
    const form = adding ? page.locator("#ops-add-event") : cards.last();
    if (action === "Save event details") await form.getByText("Manage readiness details").click();
    const input = form.getByLabel(adding ? "Title" : action === "Save show details" ? /Venue name for/ : /Production notes for/);
    await input.fill("Park stage");
    const save = form.getByRole("button", { name: action, exact: true });
    const path = adding ? "/events" : "/events/" + (await form.getAttribute("id"))!.slice("event-".length);
    await page.route(api + path, route => route.fulfill({ status: 503, json: { message: "Show service unavailable." } }), { times: 1 });
    await save.click();
    const alert = page.getByRole("alert").filter({ hasText: "Show service unavailable." });
    await expect(alert).toBeVisible();
    await expect.poll(() => readableNow(alert), "the failure is readable without scrolling").toBe(true);
    await expect(alert).toContainText(/not saved|couldn.t save/i);
    await expect(alert).toContainText(/try again/i);
    expect(await readableNow(save), "the retry button is also on screen").toBe(true);
    await expect(input).toHaveValue("Park stage");
    const retry = page.waitForResponse(response =>
      response.url() === api + path && response.request().method() === (adding ? "POST" : "PATCH"));
    await save.click();
    expect((await retry).ok()).toBe(true);
    await expect(alert).toHaveCount(0);
  });
}
