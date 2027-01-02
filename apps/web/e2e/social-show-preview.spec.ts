import { bandToday } from "@storyboard/shared";
import { expect, test, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo" });

async function createGig(page: Page, startsAt: string,
  gig: { status: "confirmed" | "completed"; locationName?: string; timezone?: string; doorsAt?: string; setAt?: string } = { status: "confirmed", locationName: "Maple Hall" }
) {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const band = "Lantern Parade " + Date.now();
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: band }
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { artistId } = await created.json();
  const headers = { origin, "x-artist-id": artistId };
  const post = (url: string, data: object) => page.request.post(api + url, { headers, data });
  expect((await post("/auth/session/artist", { artistId })).ok()).toBeTruthy();
  const result = await post("/events", { title: "Summer session",
    type: "gig", startsAt, timezone: "America/Chicago", ...gig });
  expect(result.ok(), await result.text()).toBeTruthy();
  const { id } = await result.json();
  const event = "/events/" + id;
  const show = "/operations" + event;
  return { headers, event, show, band };
}

test("venue-free completed show previews a clean thank-you in every channel", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const { show, band } = await createGig(page, new Date(Date.now() - 86_400_000).toISOString(), { status: "completed" });
  await page.goto(show);
  await page.getByRole("link", { name: "Review show promotion" }).click();
  const recap = page.locator("#thank[open]");
  await expect(recap).toBeVisible();
  const thanks = "Thank you for supporting live music!";
  await expect(recap.locator("p").first()).toHaveText(thanks);
  for (const channel of ["Instagram", "Facebook", "X", "Fan newsletter"]) {
    await page.getByLabel("Draft channel").selectOption({ label: channel });
    await expect(recap.getByRole("heading")).toHaveText(channel + " draft");
    const expected = channel === "Fan newsletter" ? `Subject: Thank you - ${band}\n\n${thanks}\n\n${band}` : thanks;
    await expect(recap.locator("h3 + p")).toHaveText(expected);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("Draft channel").selectOption({ label: "Instagram" });
  await expect(recap.locator("h3 + p")).toHaveText(thanks);
  await expect(page.getByText("Confirm the venue allows a public announcement before sharing.")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const path = "e2e-artifacts/mobile-390/venue-free-recap.png";
  await page.screenshot({ path, scale: "css" });
  await testInfo.attach("Venue-free recap at 390×844", { path, contentType: "image/png" });
});

test("promotion drafts distinguish doors at 7 from music at 8 in the venue timezone", async ({ page }) => {
  const year = new Date().getUTCFullYear() + 2;
  const { show } = await createGig(page, `${year}-01-16T01:30:00Z`, {
    status: "confirmed", locationName: "Maple Hall",
    doorsAt: `${year}-01-16T01:00:00Z`, setAt: `${year}-01-16T02:00:00Z`
  });
  await page.goto(show);
  await page.getByRole("link", { name: "Promote this show", exact: true }).click();
  await expect(page.getByText("Confirm the venue allows a public announcement before sharing.")).toBeVisible();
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

  test("one tap previews the announcement with the venue's local date and start time without publishing", async ({ page }) => {
    const year = new Date().getUTCFullYear() + 1;
    // The next day in UTC and in the browser, still January 15 in Chicago.
    const { show } = await createGig(page, `${year}-01-16T02:30:00Z`);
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

test("show morning opens tonight's captions for the evening gig", async ({ page }) => {
  // The API chooses the step on its own clock. Pick a venue where it's currently
  // 04:00–11:59, then freeze the phone at 09:00 on that same venue date.
  const now = new Date();
  const hour = now.getUTCHours();
  const [timezone, offset]: [string, string] = hour >= 12 && hour < 20 ? ["Pacific/Pitcairn", "-08:00"]
    : hour >= 4 && hour < 12 ? ["UTC", "Z"] : ["Asia/Singapore", "+08:00"];
  const day = bandToday(now, timezone);
  await page.clock.setFixedTime(new Date(`${day}T09:00:00${offset}`));
  const { show } = await createGig(page, new Date(`${day}T20:00:00${offset}`).toISOString(), { status: "confirmed", locationName: "Maple Hall", timezone });
  await page.goto(show + "/promotion");
  const step = page.locator("#day-of[open]");
  await expect(step).toBeVisible();
  await step.locator("h3 + p").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "e2e-artifacts/mobile-390/show-morning.png", scale: "css" });
  for (const channel of ["Instagram", "Facebook", "X"]) {
    await page.getByLabel("Draft channel").selectOption({ label: channel });
    const caption = step.getByRole("heading", { name: channel + " draft" }).locator("+ p");
    await expect(caption).toContainText("Maple Hall");
    await expect(caption).not.toContainText(/\b(?:0|zero) days? away\b/i);
    expect.soft(await caption.innerText(), channel).toMatch(/\btonight\b/i);
  }
});

test("Compose keeps the venue's local show time in saved countdown captions", async ({ page }) => {
  await createGig(page, "2035-01-16T02:00:00Z");
  await page.goto("/social");
  const note = "Counting down to our brass trio debut";
  await page.getByLabel("Note", { exact: true }).fill(note);
  await page.getByLabel("Show for caption facts").selectOption({ label: "Summer session" });
  await page.getByRole("button", { name: "Draft captions", exact: true }).click();
  await expect(page.getByRole("button", { name: note })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: note }).click();
  for (const channel of ["Facebook", "Instagram", "YouTube"]) {
    const caption = page.getByRole("textbox", { name: channel + " caption", exact: true });
    await expect(caption).toHaveValue(/Maple Hall/);
    expect.soft(await caption.inputValue(), channel).toContain("Jan 15, 2035, 8:00 PM CST");
    await caption.press("Control+End");
    if (channel === "Instagram") {
      await expect(caption).toBeInViewport({ ratio: 1 });
      const approve = page.getByRole("button", { name: "Approve for export" });
      await expect(approve).toBeInViewport({ ratio: 1 });
      const box = (await caption.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual((await approve.boundingBox())!.y);
      expect(await caption.evaluate(field => field.scrollHeight <= field.clientHeight)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: "e2e-artifacts/mobile-390/show-compose.png", scale: "css" });
    }
  }
});

test("a confirmed gig prepares one no-account draft and opening the kit does not write again", async ({ page }) => {
  const on = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const { headers, event, show } = await createGig(page, on(3));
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
  await expect(plan.getByText("Instagram draft", { exact: true })).toHaveCount(4);
  await expect(plan.getByRole("heading", { name: "Instagram draft", exact: true })).toBeInViewport();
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
  await expect(plan.getByText("Instagram draft", { exact: true })).toHaveCount(4);
  await expect(plan.getByRole("heading", { name: "Instagram draft", exact: true })).toBeInViewport();
  await expect(plan.getByRole("button", { name: /^Copy / })).toHaveCount(0);
  expect(mutations).toEqual([]);
});

test("campaign drafts keep posting order and readable venue dates on a phone", async ({ page }, testInfo) => {
  const { headers, event, show } = await createGig(page, "2041-01-04T02:30:00Z");
  const workspace = await (await page.request.get(api + event + "/promotion", { headers })).json();
  const [announce, remind, dayOf] = workspace.kit.steps;
  // Simulate an unordered refresh while the week-of draft is selected.
  await page.route(api + event + "/promotion/prepare", route => route.fulfill({
    json: {
      ...workspace,
      details: { venueHandle: "@maplehall" },
      kit: { ...workspace.kit, steps: [dayOf, announce, remind] }
    }
  }));
  await page.goto(show + "/promotion?step=remind");
  const plan = page.getByRole("region", { name: "Show promotion plan" });
  const status = plan.getByText("Waiting for approval");
  const review = plan.getByRole("link", { name: "Review in Approvals" });
  const heading = plan.getByRole("heading", { name: "Campaign drafts" });
  await expect(heading).toBeVisible();
  for (const item of [status, review]) {
    await expect(item).toBeInViewport({ ratio: 1 });
    const box = (await item.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual((await heading.boundingBox())!.y);
  }
  await expect(plan.getByText(/Confirm the venue allows/)).toBeHidden();
  await page.getByText(/Customize ·/).click();
  await page.getByLabel("Venue handle").fill("@maplehall");
  await page.getByRole("button", { name: "Request a new approval" }).click();
  await expect(page.getByText(/Drafts saved/)).toBeVisible();

  const summaries = page.locator("[data-promotion-preview] details[id] > summary");
  await expect(summaries).toHaveText([
    /Announce the show.*Dec 9, 2040/,
    /Share a week-of reminder.*Dec 29, 2040/,
    /Share a day-of reminder.*Jan 3, 2041/
  ]);
  await expect(page.locator("#remind[open]")).toBeVisible();
  for (const summary of await summaries.all()) {
    await summary.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(summary).toBeInViewport({ ratio: 1 });
    expect(await summary.evaluate(node => [node, ...node.children].every(element =>
      element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight
    ))).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByText(/Customize ·/).click();
  await page.locator("#remind summary").click();
  await summaries.first().evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  for (const summary of await summaries.all()) await expect(summary).toBeInViewport({ ratio: 1 });
  await expect(status).toBeInViewport({ ratio: 1 });
  await expect(review).toBeInViewport({ ratio: 1 });
  const png = await page.screenshot({ path: "e2e-artifacts/mobile-390/campaign-order.png", scale: "css" });
  await testInfo.attach("campaign-order.png", { body: png, contentType: "image/png" });
});
