import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo" });

test("a confirmed gig opens one no-account draft and only explicit preparation creates tasks", async ({ page }) => {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Lantern Parade " + Date.now() }
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { artistId } = await created.json();
  const headers = { origin, "x-artist-id": artistId };
  const post = (url: string, data: object) => page.request.post(api + url, { headers, data });
  expect((await post("/auth/session/artist", { artistId })).ok()).toBeTruthy();
  const on = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const result = await post("/events", { title: "Summer session", locationName: "Maple Hall",
    type: "gig", status: "confirmed", startsAt: on(3), timezone: "America/Chicago" });
  expect(result.ok(), await result.text()).toBeTruthy();
  const { id } = await result.json();
  const event = "/events/" + id;
  const show = "/operations" + event;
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
  await expect(plan).toContainText("Saves all channel drafts and sets up tasks. Nothing posts or sends.");
  const prepare = plan.getByRole("button", { name: "Request approval", exact: true });
  await expect(prepare).toBeInViewport({ ratio: 1 });
  const button = await prepare.boundingBox();
  expect(button!.y + button!.height).toBeLessThanOrEqual(844 - 60);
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
  expect(initial.approval).toBeNull();
  expect(initial.tasks).toEqual([]);
  expect(writes).toEqual([]);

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
