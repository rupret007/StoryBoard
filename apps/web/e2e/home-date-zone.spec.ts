import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ timezoneId: "Australia/Perth", viewport: { width: 390, height: 844 } });

test("Home keeps its server date when a Perth phone hydrates", async ({ page }) => {
  await page.request.get(`${api}/auth/dev/login`, { maxRedirects: 0 });
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Perth ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web }, data: { artistId }
  });
  expect(selected.ok(), await selected.text()).toBe(true);

  const headers = { origin: web, "x-artist-id": artistId };
  const task = await page.request.post(`${api}/tasks`, {
    headers, data: { title: "Check the setlist", dueAt: new Date(Date.now() - 3 * 86_400_000).toISOString() }
  });
  expect(task.ok(), await task.text()).toBe(true);
  const snooze = await page.request.post(`${api}/manager/today/feedback`, {
    headers, data: { key: "overdue_tasks", action: "snooze", days: 1 }
  });
  expect(snooze.ok(), await snooze.text()).toBe(true);

  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /#418|hydration|did not match/i.test(message.text())) errors.push(message.text());
  });

  // Let the server HTML paint, then release the JS that hydrates this same page.
  let hydrate!: () => void;
  const pending = new Promise<void>((resolve) => { hydrate = resolve; });
  await page.route("**/_next/static/**/*.js*", async (route) => {
    await pending;
    await route.continue();
  });
  await page.goto("/dashboard", { waitUntil: "commit" });
  const today = page.getByTestId("manager-today");
  const date = today.locator("time").first();
  const snoozed = today.getByText(/Snoozed until/);
  await expect(page.locator('[data-home-ready="false"]')).toBeVisible();
  const day = await date.getAttribute("datetime");
  const label = await date.innerText();
  await today.getByText(/Hidden by you/).click();
  await expect(snoozed).toBeVisible();
  const hiddenLabel = await snoozed.innerText();
  expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  // Late afternoon in Chicago is already tomorrow in Perth, in either season.
  await page.clock.setFixedTime(new Date(`${day}T22:49:00Z`));
  await date.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/home-perth-server.png" });
  hydrate();
  await expect(page.locator('[data-home-ready="true"]')).toBeVisible();
  await date.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/home-perth-hydrated.png" });
  expect.soft(await date.innerText()).toBe(label);
  expect.soft(await date.getAttribute("datetime")).toBe(day);
  expect.soft(await snoozed.innerText()).toBe(hiddenLabel);
  expect(errors).toEqual([]);
});
