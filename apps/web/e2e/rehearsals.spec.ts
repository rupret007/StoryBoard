import { test, expect } from "@playwright/test";

const apiUrl = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const webUrl = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

test("rehearsal warnings allow saving and the linked member can RSVP at 390px", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Dev login (local only)" }).click();
  const me = await (await page.request.get(`${apiUrl}/auth/me`)).json();
  const workspace = await page.request.post(`${apiUrl}/onboarding/additional-artist`, {
    headers: { origin: webUrl },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Rehearsal Band ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: webUrl, "x-artist-id": artistId };
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`${apiUrl}${path}`, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const member = await post("/manager/members", { name: "Example Player", linkedOperatorId: me.operator.id });
  const day = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  await post("/members/unavailability", { bandMemberId: member.id, startsOn: day, endsOn: day });
  await post("/events", { type: "gig", title: "Example Gig", startsAt: `${day}T18:30:00Z`, timezone: "UTC" });

  await page.goto("/rehearsals");
  await expect(page.getByText(/No rehearsals scheduled/)).toBeVisible();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Save rehearsal" }) });
  await form.getByLabel("Date", { exact: true }).fill(day);
  await form.getByLabel("Time", { exact: true }).fill("18:00");
  await form.getByLabel("Duration").selectOption("1.5");
  await form.getByLabel("Location (optional)").fill("ExampleStudio".repeat(14));
  await expect(form.getByText(/Example Player is unavailable/)).toBeVisible();
  await expect(form.getByText(/overlaps Example Gig/)).toBeVisible();
  await form.getByRole("button", { name: "Save rehearsal" }).click();
  const card = page.getByRole("article").filter({ has: page.getByRole("link", { name: "Rehearsal", exact: true }) });
  await expect(card).toContainText("0 of 1 in");
  await expect(card).toContainText("Example Player is unavailable");
  await expect(card).toContainText("overlaps Example Gig");
  await card.getByRole("button", { name: "Yes" }).click();
  await expect(card).toContainText("1 of 1 in");
  await expect(card.getByRole("button", { name: "Yes" })).toHaveAttribute("aria-pressed", "true");
  const sizes = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.width);
});

test("find a time skips weekly time off and fills the rehearsal form at 390px", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("link", { name: "Dev login (local only)" }).click();
  const me = await (await page.request.get(`${apiUrl}/auth/me`)).json();
  const workspace = await page.request.post(`${apiUrl}/onboarding/additional-artist`, {
    headers: { origin: webUrl },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Suggestion Band ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: webUrl, "x-artist-id": artistId };
  const member = await page.request.post(`${apiUrl}/manager/members`, { headers, data: { name: "Example Player" } });
  expect(member.ok(), await member.text()).toBe(true);
  const { id: bandMemberId } = await member.json();
  const awayDay = new Date(Date.now() + 7 * 86_400_000);
  const openDay = new Date(awayDay.getTime() + 86_400_000);
  const asDay = (date: Date) => date.toISOString().slice(0, 10);
  const weekday = (date: Date) => date.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  const rule = await page.request.post(`${apiUrl}/time-off/rules`, {
    headers, data: { bandMemberId, frequency: "weekly", weekday: awayDay.getUTCDay(), startsOn: asDay(awayDay) }
  });
  expect(rule.ok(), await rule.text()).toBe(true);

  await page.goto("/rehearsals");
  await page.getByText("Find a time", { exact: true }).click();
  await page.getByLabel("From", { exact: true }).fill(asDay(awayDay));
  await page.getByLabel("To", { exact: true }).fill(asDay(openDay));
  await page.getByLabel("Length (minutes)").fill("75");
  await page.getByRole("button", { name: "Find open times" }).click();
  const list = page.getByRole("list", { name: "Open rehearsal times" });
  const choice = list.getByRole("button", { name: new RegExp(`^${weekday(openDay)},.*7:00 PM-8:15 PM$`) });
  await expect(choice).toBeVisible();
  await expect(list.getByRole("button", { name: new RegExp(`^${weekday(awayDay)},`) })).toHaveCount(0);
  expect(await choice.evaluate((button) => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  expect(await page.getByLabel("Mon", { exact: true }).evaluate((input: HTMLInputElement) =>
    input.labels?.[0]?.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const preview = page.waitForResponse((response) => response.url() === `${apiUrl}/rehearsals/preview` && response.ok());
  await choice.click();
  expect((await preview).request().postDataJSON()).toEqual({
    startsAt: `${asDay(openDay)}T19:00:00.000Z`, endsAt: `${asDay(openDay)}T20:15:00.000Z`, timezone: "UTC"
  });
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Save rehearsal" }) });
  await expect(form.getByLabel("Date", { exact: true })).toHaveValue(asDay(openDay));
  await expect(form.getByLabel("Time", { exact: true })).toHaveValue("19:00");
  await expect(form.getByLabel("Duration").locator("option:checked")).toHaveText("75 minutes");
  await form.getByRole("button", { name: "Save rehearsal" }).click();
  const rehearsal = page.getByRole("article").filter({ has: page.getByRole("link", { name: "Rehearsal", exact: true }) });
  await expect(rehearsal).toBeVisible();
});
