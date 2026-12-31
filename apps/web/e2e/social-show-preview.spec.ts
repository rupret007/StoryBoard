import { expect, test, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo" });

async function captureUntimed(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const png = await page.screenshot({ path: `e2e-artifacts/mobile-390/untimed-${name}.png`, scale: "css" });
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([390, 844]);
}

async function promotionBand(page: Page, name = "Lantern Parade " + Date.now()) {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name }
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { artistId } = await created.json();
  const headers = { origin, "x-artist-id": artistId };
  const post = (url: string, data: object) => page.request.post(api + url, { headers, data });
  expect((await post("/auth/session/artist", { artistId })).ok()).toBeTruthy();
  return { headers, post };
}

async function confirmedGig(page: Page, startsAt: string, times: { doorsAt?: string; setAt?: string } = {}) {
  const { headers, post } = await promotionBand(page);
  const result = await post("/events", { title: "Summer session", locationName: "Maple Hall",
    type: "gig", status: "confirmed", startsAt, ...times, timezone: "America/Chicago" });
  expect(result.ok(), await result.text()).toBeTruthy();
  const { id } = await result.json();
  const event = "/events/" + id;
  const show = "/operations" + event;
  return { headers, event, show };
}

test("promotion drafts distinguish doors at 7 from music at 8 in the venue timezone", async ({ page }) => {
  const year = new Date().getUTCFullYear() + 2;
  const { show } = await confirmedGig(page, `${year}-01-16T01:30:00Z`, {
    doorsAt: `${year}-01-16T01:00:00Z`, setAt: `${year}-01-16T02:00:00Z`
  });
  await page.goto(show);
  await page.getByRole("link", { name: "Promote this show", exact: true }).click();
  const draft = page.locator("#announce[open] h3 + p");
  for (const label of ["Instagram", "Facebook", "X", "Fan newsletter"]) {
    await page.getByLabel("Draft channel").selectOption({ label });
    await expect(page.locator("#announce h3")).toHaveText(`${label} draft`);
    await expect(draft).toBeVisible();
    await expect(draft).toContainText("Doors at 7:00 PM");
    await expect(draft).toContainText("Music at 8:00 PM CST");
    await expect(draft).not.toContainText("7:30 PM");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (label === "Instagram") {
      await expect(draft).toHaveText(/Maple Hall\n\w+, January 15,/);
      await page.screenshot({ path: "e2e-artifacts/mobile-390/show-doors.png", scale: "css" });
    }
  }
});

test.describe("Touch preview", () => {
  test.use({ hasTouch: true });

  for (const fixture of ["date-only booking", "booking with a midnight date marker"]) {
    test(`a ${fixture} previews the announcement without a start time`, async ({ page }) => {
      const { headers, post } = await promotionBand(page, "Lantern Parade");
      const year = new Date().getUTCFullYear() + 1;
      const date = `${year}-06-15`;
      const marker = fixture === "booking with a midnight date marker";
      const venue = await post("/venues", { name: "Maple Hall", city: "Chicago" });
      expect(venue.ok(), await venue.text()).toBeTruthy();
      const offer = await post("/booking-opportunities", {
        title: "Summer session", stage: "offer", venueId: (await venue.json()).id,
        ...(marker && { targetDate: `${date}T00:00:00Z` })
      });
      expect(offer.ok(), await offer.text()).toBeTruthy();
      const { id } = await offer.json();
      const booked = marker
        ? await post(`/events/from-opportunity/${id}`, {})
        : await post(`/booking/opportunities/${id}/booked`, { date });
      expect(booked.ok(), await booked.text()).toBeTruthy();
      const result = await booked.json();
      const event = marker ? result : result.event;
      if (marker) {
        expect(event.startsAt).toBe(`${date}T00:00:00.000Z`);
        const updated = await page.request.patch(`${api}/events/${event.id}`, { headers, data: { timezone: "UTC" } });
        expect(updated.ok(), await updated.text()).toBeTruthy();
      } else {
        expect(event.startsAt).toBeNull();
      }

      await page.goto(`/operations/events/${event.id}`);
      if (!marker) {
        const live = page.getByTestId("ops-live-run");
        await expect.soft(live).not.toContainText("not a live gig");
        await expect.soft(live).toContainText(/confirmed gig/i);
        await expect.soft(live).toContainText(/start and end times/i);
        // The initial route can restore scroll while the day-of view hydrates.
        await expect(async () => {
          await live.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 150, behavior: "instant" }));
          await captureUntimed(page, "show");
          await expect(live).toBeInViewport({ ratio: 1, timeout: 500 });
        }).toPass({ timeout: 5_000 });
      }
      await page.getByRole("link", { name: "Promote this show", exact: true }).tap();
      const draft = page.locator("#announce[open]").getByRole("paragraph").filter({ hasText: "Maple Hall" });
      await expect(draft).toBeVisible();
      await expect(draft).toContainText(`Jun 15, ${year}`);
      await expect(draft).not.toContainText(/\b(?:\d{1,2}:\d{2}|\d{1,2}\s*[ap]m|midnight|noon)\b/i);

      if (marker) {
        // Saving the exact same instant as the public start must override the copied date.
        const saved = await page.request.patch(`${api}/events/${event.id}`, { headers, data: { startsAt: event.startsAt } });
        expect(saved.ok(), await saved.text()).toBeTruthy();
        await page.reload();
        await expect(draft).toContainText("12:00 AM UTC");
      } else {
        await captureUntimed(page, "preview");
        await page.getByRole("link", { name: "Check show details" }).tap();
        const card = page.locator("#event-" + event.id);
        await expect(card).toBeVisible();
        await page.reload();
        await expect.soft(card).not.toContainText(/date not recorded/i);
        await expect.soft(card.locator("p").nth(1)).toContainText(`Jun 15, ${year}`);
        const form = page.getByTestId("show-promotion-next-" + event.id);
        await expect.soft(form).not.toContainText(/confirm this show|add the venue|confirm show and prepare/i);
        await expect.soft(form).toContainText(/start time/i);
        await expect(form.getByRole("checkbox")).toBeChecked();
        await expect(form.getByLabel("Venue for Summer session")).toHaveValue(event.venueId);
        await card.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 119, behavior: "instant" }));
        await captureUntimed(page, "shows");
        await card.getByRole("link", { name: "Promote this show" }).tap();
        await expect(draft).toContainText(`Jun 15, ${year}`);
        await page.goto("/dashboard");
        const today = page.getByTestId("manager-today");
        await expect(today).toContainText("Start time not set");
        await expect(today).toContainText(`Jun 15, ${year}`);
        await today.getByText(/Start time not set/).first().evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
        await captureUntimed(page, "home");

        // The booking day is stored at noon UTC. A member can explicitly choose
        // that same instant (7am Chicago time) without supplying an end time.
        await today.getByRole("link", { name: "Open show" }).tap();
        await expect(form.getByLabel("Starts for Summer session")).toHaveValue("");
        await form.getByLabel("Timezone for Summer session").selectOption("America/Chicago");
        await form.getByLabel("Starts for Summer session").fill(`${date}T07:00`);
        await form.getByRole("button", { name: "Save show details" }).tap();
        await expect(card.locator("p").nth(1)).toContainText("7:00 AM CDT");
        await card.getByRole("link", { name: "Promote this show" }).tap();
        await expect(draft).toContainText(`Jun 15, ${year}, 7:00 AM CDT`);
        await captureUntimed(page, "recorded-start");
      }
    });
  }

  test("one tap previews the announcement with the venue's local date and start time without publishing", async ({ page }) => {
    const year = new Date().getUTCFullYear() + 1;
    // The next day in UTC and in the browser, still January 15 in Chicago.
    const { show } = await confirmedGig(page, `${year}-01-16T02:30:00Z`);
    await page.goto(show);
    const promote = page.getByRole("link", { name: "Promote this show", exact: true });
    await expect(promote).toBeVisible();
    const writes: string[] = [];
    page.on("request", request => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(request.url());
    });
    await promote.tap();
    const draft = page.locator("#announce[open]").getByRole("paragraph").filter({ hasText: "Maple Hall" });
    await expect(draft).toBeVisible();
    await expect(draft).toContainText(`Jan 15, ${year}`);
    await expect(draft).toContainText("8:30 PM CST");
    expect(writes).toEqual([]);
  });
});

test("a confirmed gig prepares one no-account draft and opening the kit does not write again", async ({ page }) => {
  const on = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const { headers, event, show } = await confirmedGig(page, on(3));
  const plan = page.getByRole("region", { name: "Show promotion plan" });
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && request.method() !== "OPTIONS" &&
      /\/promotion\/prepare|\/campaign|\/tasks|\/approvals|\/social\//.test(request.url())) writes.push(request.url());
  });
  async function snapshot(name: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const control of await plan.locator("button:visible, select:visible, input:visible, summary:visible, a:visible").all()) {
      const box = await control.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    const png = await page.screenshot({ path: "e2e-artifacts/mobile-390/preset-" + name + ".png", scale: "css" });
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([390, 844]);
  }
  await page.goto(show);
  await page.getByRole("link", { name: "Promote this show", exact: true }).click();
  await expect(plan.locator("details[open]")).toHaveCount(1);
  await expect(plan.locator("#remind")).toContainText("Maple Hall");
  await expect(plan.getByText("Instagram draft")).toBeInViewport();
  await expect(page.getByRole("button", { name: /^Copy / })).toHaveCount(0);
  await expect(page.getByTestId("connect-gmail-banner")).toBeHidden();
  await expect(plan.getByText("Waiting for approval")).toBeVisible();
  await expect(plan.getByRole("link", { name: "Review in Approvals" })).toBeVisible();
  await snapshot("first");

  await plan.getByText(/Customize ·/).click();
  const tag = plan.getByLabel("Venue handle");
  await tag.fill("@maplehall");
  await plan.getByLabel("Draft channel").selectOption("email");
  await expect(plan.locator("#remind")).toContainText("Subject:");
  await expect(tag).toHaveValue("@maplehall");
  await tag.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await snapshot("custom");
  const initial = await (await page.request.get(api + event + "/promotion", { headers })).json();
  expect(initial.approval?.status).toBe("pending");
  expect(initial.tasks.map((task: { key: string }) => task.key)).toEqual(["remind", "day-of", "thank"]);
  expect(writes).toEqual([]);

  const prepare = plan.getByRole("button", { name: "Request a new approval", exact: true });
  await expect(prepare).toBeInViewport({ ratio: 1 });
  await prepare.click();
  await expect(plan.getByText("Waiting for approval")).toBeVisible();
  await expect(plan.getByRole("button", { name: /^Copy / })).toHaveCount(0);
  const saved = await (await page.request.get(api + event + "/promotion", { headers })).json();
  expect(saved.tasks.map((task: { key: string }) => task.key)).toEqual(["remind", "day-of", "thank"]);
  expect(saved.details.venueHandle).toBe("@maplehall");
  expect(writes).toEqual([api + event + "/promotion/prepare"]);

  const move = (days: number) => page.request.patch(api + event, { headers, data: { startsAt: on(days), timezone: "America/Denver" } });
  const change = await move(30);
  expect(change.ok(), await change.text()).toBeTruthy();
  await page.reload();
  const moved = await (await page.request.get(api + event + "/promotion", { headers })).json();
  expect(moved.kit.startLabel).not.toBe(saved.kit.startLabel);
  await expect(plan).toContainText("Show time changed. Last draft used " + saved.kit.startLabel);
  await expect(plan.locator("#announce")).toContainText(moved.kit.startLabel);
  await expect(plan.getByLabel("Venue handle")).toHaveValue("@maplehall");
  await expect(plan.locator("#announce")).toBeVisible();
  await expect(plan.getByRole("link", { name: "Review in Approvals" })).toHaveCount(0);
  await page.evaluate(() => scrollTo(0, 0));
  await snapshot("moved");

  expect((await move(-3)).ok()).toBeTruthy();
  await page.reload();
  await expect(plan.getByText("Did the show happen?")).toBeVisible();
  await expect(plan.getByRole("button", { name: /Request.*approval/i })).toHaveCount(0);
  await expect(page.locator("#announce summary, #remind summary, #day-of summary")).toContainText(["Past step", "Past step", "Past step"]);
  await expect(page.locator("#thank summary")).toContainText("On hold");
  await snapshot("hold");
  expect(writes).toEqual([api + event + "/promotion/prepare"]);
});

test("Free members reach a confirmed gig draft from Social through its Shows card", async ({ page }) => {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Velvet Orchard " + Date.now() }
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { artistId } = await created.json();
  const headers = { origin, "x-artist-id": artistId };
  const post = (url: string, data: object) => page.request.post(api + url, { headers, data });
  expect((await post("/auth/session/artist", { artistId })).ok()).toBeTruthy();
  async function event(title: string, type: string, status: string, days: number) {
    const response = await post("/events", { title, type, status, locationName: "Cedar Theater",
      startsAt: new Date(Date.now() + days * 86400000).toISOString(), timezone: "America/Denver" });
    expect(response.ok(), await response.text()).toBeTruthy();
    return (await response.json()).id as string;
  }
  const gig = await event("Local showcase at Cedar Theater", "gig", "confirmed", 14);
  const hold = await event("Maybe next month", "gig", "hold", 20);
  const practice = await event("Rehearsal", "rehearsal", "confirmed", 7);
  const mutations: string[] = [];
  page.on("request", request => {
    if (["GET", "OPTIONS", "HEAD"].includes(request.method())) return;
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/manager/social-weekly-plans/campaign") && request.postDataJSON()?.action === "options") return;
    if (/\/(events|tasks|approvals|campaigns?|social|publish|schedule|billing)(\/|$)/.test(path)) mutations.push(path);
  });
  await page.goto("/dashboard");
  await page.getByRole("link", { name: "Start Social Campaign" }).click();
  const guide = page.getByRole("region", { name: "Show campaign" });
  await expect(guide).toContainText("requires Pro");
  await guide.getByRole("link", { name: "Open Shows", exact: true }).click();
  const list = page.getByRole("heading", { name: "Upcoming and active" });
  await expect(list).toBeFocused();
  await expect(list).toBeInViewport({ ratio: 1 });
  expect((await list.boundingBox())!.y).toBeGreaterThanOrEqual(60);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/preset-arrival.png", scale: "css" });
  const card = page.locator("#event-" + gig);
  await expect(card).toContainText("Local showcase");
  for (const id of [hold, practice]) {
    await expect(page.locator("#event-" + id)).toBeAttached();
    await expect(page.locator("#event-" + id + " a[href$='/promotion']")).toHaveCount(0);
  }
  await card.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 88, behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/preset-shows.png", scale: "css" });
  const start = card.getByRole("link", { name: "Promote this show", exact: true });
  await expect(start).toHaveAttribute("href", "/operations/events/" + gig + "/promotion");
  await expect(start).toBeInViewport({ ratio: 1 });
  const button = await start.boundingBox();
  expect(button?.height).toBeGreaterThanOrEqual(44);
  expect(button!.y + button!.height).toBeLessThanOrEqual(844 - 60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await start.focus();
  await expect(start).toBeFocused();
  await page.keyboard.press("Enter");
  const plan = page.getByRole("region", { name: "Show promotion plan" });
  await expect(plan).toContainText("Cedar Theater");
  await expect(plan.getByText("Instagram draft")).toBeInViewport();
  await expect(plan.getByRole("button", { name: /^Copy / })).toHaveCount(0);
  expect(mutations).toEqual([]);
});
