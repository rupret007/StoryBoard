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
  return artistId as string;
}

test("empty Shows offers one way to add the first event", async ({ page }) => {
  await openShows(page, []);
  const add = page.getByRole("button", { name: "Add an event", exact: true });
  await expect(page.getByRole("heading", { name: "No upcoming shows", exact: true })).toHaveCount(1);
  await expect(page.getByText(/No events yet|No upcoming or live gig is recorded|Waiting for a show|One clear next move|Current records|empty queue/i)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Add an event", exact: true })).toHaveCount(0);
  await expect(add).toHaveCount(1);
  await expect(add).toBeInViewport({ ratio: 1 });
  expect(await readableNow(add)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/shows-empty.png" });
  await add.click();
  await expect(page.locator("#ops-add-event").getByLabel("Title")).toBeInViewport({ ratio: 1 });
});

test("an undated first show replaces the empty state without a second waiting card", async ({ page }) => {
  await openShows(page, []);
  const add = page.locator("#ops-add-event");
  await add.getByLabel("Title").fill("Harbor benefit");
  await add.getByRole("button", { name: "Add event" }).click();
  await expect(page.locator("article[id^=event-]")).toContainText("Harbor benefit");
  await expect(page.getByText(/No events yet|Waiting for a show/)).toHaveCount(0);
  const step = page.getByText("Confirm this show and add the venue");
  await expect.poll(() => readableNow(step)).toBe(true);
});

test("workspace headers explain each tab on direct entry and after switching tabs", async ({ page }) => {
  await openShows(page, []);
  for (const [tab, title, purpose] of [
    ["deals", "Deals", /offers.*invoices/i],
    ["music", "Setlists", /songs.*setlists/i],
    ["projects", "Projects", /projects.*milestones/i]
  ] as const) {
    await page.goto(`/operations?tab=${tab}`);
    const tabs = page.getByRole("tablist");
    expect(await tabs.evaluate(node => node.scrollWidth <= node.clientWidth), "all tabs fit without swiping").toBe(true);
    for (const button of await tabs.getByRole("tab").all()) {
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    const header = page.locator("header").filter({ has: page.getByRole("heading", { level: 1 }) });
    await expect(header).toContainText(purpose);
    await expect(header).not.toContainText(/will not send a pitch/i);
    await page.screenshot({ path: `e2e-artifacts/mobile-390/operations-${tab}.png` });
    await page.getByRole("tab", { name: "Shows" }).click();
    await expect(header.getByRole("heading", { level: 1 })).toHaveText("Shows");
    await page.getByRole("tab", { name: tab === "music" ? "Music & setlists" : title }).click();
    await expect(header.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(header).toContainText(purpose);
  }
});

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
  await page.screenshot({ path: "e2e-artifacts/mobile-390/show-next-step.png" });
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
    await page.route(api + path, route => route.fulfill({ status: 422, json: { message: "Check the show details." } }), { times: 1 });
    await save.click();
    const alert = page.getByRole("alert").filter({ hasText: "Check the show details." });
    await expect(alert).toBeVisible();
    await expect.poll(() => readableNow(alert), "the failure is readable without scrolling").toBe(true);
    await expect(alert).toContainText(/not saved|couldn.t save/i);
    await expect(alert).toContainText(/try again/i);
    expect(await readableNow(save), "the retry button is also on screen").toBe(true);
    await expect(input).toHaveValue("Park stage");
    if (adding) await page.screenshot({ path: "e2e-artifacts/mobile-390/show-save-failed.png" });
    const retry = page.waitForResponse(response =>
      response.url() === api + path && response.request().method() === (adding ? "POST" : "PATCH"));
    await save.click();
    expect((await retry).ok()).toBe(true);
    await expect(alert).toHaveCount(0);
  });
}

test("an invalid event end shows the reason and retry beside Save event details", async ({ page }) => {
  await openShows(page);
  const card = page.locator("article[id^=event-]").filter({ hasText: "Harbor Night" });
  await card.getByText("Manage readiness details").click();
  const end = card.getByLabel("Event end for Harbor Night");
  await end.fill("2042-05-08T19:00");
  const save = card.getByRole("button", { name: "Save event details" });
  await save.click();
  const alert = card.getByRole("alert").filter({ hasText: "Event end must be after the event start." });
  await expect(alert).toContainText(/not saved|no event changes were saved/i);
  await expect.poll(() => readableNow(alert), "the time error is readable without scrolling").toBe(true);
  expect(await readableNow(save)).toBe(true);
  await expect(alert).toContainText(/try again/i);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/event-time-error.png" });
  await expect(end).toHaveValue("2042-05-08T19:00");
  await end.fill("2042-05-09T22:00");
  const retry = page.waitForResponse(response => response.request().method() === "PATCH" && /\/events\/[^/]+$/.test(response.url()));
  await save.click();
  expect((await retry).ok()).toBe(true);
  await expect(alert).toHaveCount(0);
});

function showDay(days: number) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10) + "T19:00";
}

const tabSaves = {
  "Record expense": { tab: "Deals", field: "Expense description", path: "/expenses" },
  "Create invoice": { tab: "Deals", field: "Invoice number", path: "/invoices" },
  "Create reviewed version": { tab: "Deals", field: "Template name", path: "/document-templates" },
  "Add": { tab: "Music & setlists", field: "Song title", path: "/songs" },
  "Create project": { tab: "Projects", field: "Project name", path: "/projects" },
  "Record offer": { tab: "Deals", field: "Show or deal", path: "/deals" },
  "Create setlist": { tab: "Music & setlists", field: "Friday headline set", path: "/setlists" }
};

for (const action of ["Save after-show facts", "Generate advance checklist", "Availability", ...Object.keys(tabSaves)]) {
  test(`Shows keeps a failed ${action} visible on a phone`, async ({ page }) => {
    const artistId = await openShows(page, [
      { title: "Last night", starts: showDay(-2) },
      { title: "Next month", starts: showDay(45) },
      shows[2]!
    ]);
    const headers = { origin: web, "x-artist-id": artistId };
    if (action === "Availability") {
      const member = await page.request.post(api + "/manager/members", { headers, data: { name: "Alex" } });
      expect(member.ok(), await member.text()).toBe(true);
      await page.reload();
    }
    const cards = page.locator("article[id^=event-]");
    await expect(cards).toHaveCount(3);
    const card = cards.filter({ hasText: action === "Save after-show facts" ? "Last night" : "Next month" });
    let control = card.getByRole("button", { name: action, exact: true });
    let path = "/events/" + (await card.getAttribute("id"))!.slice("event-".length);
    const form = tabSaves[action as keyof typeof tabSaves];
    if (form) {
      await page.getByRole("tab", { name: form.tab }).click();
      await page.getByPlaceholder(form.field).fill("River night");
      if (action === "Record expense") {
        await page.getByLabel("Expense event or project").selectOption({ label: "Next month" });
        await page.getByLabel("Expense amount (USD)").fill("25");
      } else if (action === "Create invoice") {
        await page.getByLabel("Invoice recipient").fill("River Hall");
        await page.getByLabel("Invoice amount (USD)").fill("500");
      } else if (action === "Add") {
        await page.getByPlaceholder("3:45").fill("4:12");
        await page.getByLabel("Lyric doc URL", { exact: true }).fill("https://example.test/lyrics");
      }
      control = page.getByRole("button", { name: action, exact: true });
      path = form.path;
    } else if (action === "Generate advance checklist") {
      path += "/generate-advance";
    } else {
      await card.getByText("Manage readiness details").click();
      if (action === "Availability") {
        control = card.getByLabel("Availability for Alex at Next month");
        path += "/participants";
      } else {
        await card.getByLabel("Attendance for Last night").fill("202");
        path += "/after-show";
      }
    }
    // Before saving, bring the control just below the phone header.
    await control.evaluate(node => node.scrollIntoView({ block: "start" }));
    expect(await readableNow(control), "the control is visible before saving").toBe(true);
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    const submit = () => action === "Availability" ? control.selectOption("available") : control.click();
    await page.route(api + path, route => route.abort("failed"), { times: 1 });
    await submit();
    if (form) await expect(page.getByPlaceholder(form.field)).toHaveValue("River night");
    if (action === "Add") {
      await expect(page.getByPlaceholder("3:45")).toHaveValue("4:12");
      await expect(page.getByLabel("Lyric doc URL", { exact: true })).toHaveValue("https://example.test/lyrics");
    }
    await expectUnconfirmedSave(page);
    expect(await readableNow(control), "the control stays on screen").toBe(true);
    if (action === "Save after-show facts") await page.screenshot({ path: "e2e-artifacts/mobile-390/after-show-disconnected.png" });

    // The aborted request never reached the server. A definite refusal can safely offer a retry.
    await page.route(api + path, route => route.fulfill({ status: 422, json: { message: "Check the details." } }), { times: 1 });
    await submit();
    const alert = page.getByRole("alert").filter({ hasText: "Check the details." });
    await expect(alert).toContainText(/couldn.t save|not saved/i);
    await expect(alert).toBeVisible();
    await expect.poll(() => readableNow(alert), "the error is on screen without scrolling").toBe(true);
    await expect(alert).toContainText(/try again/i);
    expect(await readableNow(control), "retry is on screen").toBe(true);
    if (form) await expect(page.getByPlaceholder(form.field)).toHaveValue("River night");
    if (action === "Save after-show facts") {
      // Someone else records attendance while this phone still has the old version.
      const event = await (await page.request.get(api + path.replace("/after-show", ""), { headers })).json();
      const other = await page.request.post(api + path, { headers, data: {
        expectedUpdatedAt: event.updatedAt, attendance: 101, grossRevenueMinor: null, postShowNotes: null, relationshipOutcome: null
      } });
      expect(other.ok(), await other.text()).toBe(true);
    }
    const retried = page.waitForResponse(res => res.url() === api + path && res.request().method() === "POST");
    await submit();
    const response = await retried;
    if (action === "Save after-show facts") {
      expect(response.status()).toBe(409);
      const conflict = page.getByRole("alert").filter({ hasText: "changed since you opened" });
      await expect.poll(() => readableNow(conflict), "the stale save explains how to recover").toBe(true);
      await expect(conflict).toContainText(/refresh/i);
      const attendance = card.getByLabel("Attendance for Last night");
      await expect(attendance).toHaveValue("202");
      expect(await readableNow(attendance), "the conflict does not hide the unsaved attendance").toBe(true);
      expect(await readableNow(control), "the save control is visible with the conflict").toBe(true);
      const stored = await page.request.get(api + path.replace("/after-show", ""), { headers });
      expect(await stored.json()).toMatchObject({ attendance: 101 });
      await page.screenshot({ path: "e2e-artifacts/mobile-390/after-show-conflict.png" });
    } else {
      expect(response.ok(), await response.text()).toBe(true);
      await expect(alert).toHaveCount(0);
      if (form) await expect(page.getByPlaceholder(form.field)).toHaveValue("");
    }
    expect(pageErrors).toEqual([]);
  });
}

async function expectUnconfirmedSave(page: Page) {
  const alert = page.getByRole("alert").filter({ hasText: /save|confirm|connection|failed|gateway|unavailable/i });
  await expect(alert).toBeVisible();
  await expect(alert).not.toContainText(/couldn.t save|not saved|try again/i);
  await expect(alert).toContainText(/couldn.t confirm.*save/i);
  await expect(alert).toContainText(/check your connection/i);
  await expect(alert).toContainText(/refresh.*check the list/i);
  await expect.poll(() => readableNow(alert), "the warning is readable without scrolling").toBe(true);
}

for (const outcome of ["lost response", "gateway timeout"]) {
  test(`Record offer after a ${outcome} directs the phone to check for the saved deal`, async ({ page }) => {
    const artistId = await openShows(page);
    await page.getByRole("tab", { name: "Deals" }).click();
    await page.getByPlaceholder("Show or deal").fill("River night");
    await page.route(api + "/deals", async route => {
      const saved = await route.fetch();
      expect(saved.ok(), await saved.text()).toBe(true);
      if (outcome === "lost response") await route.abort("failed");
      else await route.fulfill({ status: 504, body: "Gateway Timeout" });
    }, { times: 1 });
    await page.getByRole("button", { name: "Record offer" }).click();
    await expectUnconfirmedSave(page);
    await expect(page.getByPlaceholder("Show or deal")).toHaveValue("River night");
    await page.reload();
    await expect(page.locator('[id^="deal-"]').filter({ hasText: "River night" })).toHaveCount(1);
    const deals = await page.request.get(api + "/deals", { headers: { "x-artist-id": artistId } });
    expect((await deals.json()).filter((deal: { title: string }) => deal.title === "River night")).toHaveLength(1);
  });
}

test("Add event keeps an unconfirmed 503 on screen beside the entered title", async ({ page }) => {
  await openShows(page);
  const add = page.locator("#ops-add-event");
  await add.getByLabel("Title").fill("Park stage");
  await page.route(api + "/events", route => route.fulfill({ status: 503, json: { message: "Show service unavailable. Try again." } }), { times: 1 });
  const save = add.getByRole("button", { name: "Add event" });
  await save.click();
  await expectUnconfirmedSave(page);
  await expect(add.getByRole("alert")).toContainText("Show service unavailable.");
  await expect(add.getByLabel("Title")).toHaveValue("Park stage");
  expect(await readableNow(save)).toBe(true);
});
