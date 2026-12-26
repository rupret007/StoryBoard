import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "America/Chicago" });

// Made-up band, people, venues and web address only. One show has no date, one line is unclear.
const year = new Date().getFullYear() + 2;
const pasted = `Harbor Lights is a four piece indie rock band from Tulsa, Oklahoma. We write songs about small towns and long drives.

Members: Ana Reed (vocals, guitar), Joe Park - drums

Website: https://harborlights.example/shows

Upcoming shows
Mar 13, ${year} - Harbor Hall, Tulsa, OK - 8pm
Mar 20, ${year} - The Blue Door, Oklahoma City, OK - 9pm
Date TBA - Cedar Room, Norman, OK
Something with Dave, maybe spring??`;

test("a band pastes a bio and show list, checks every fact and saves once", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Paste ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  expect((await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId } })).ok()).toBe(true);
  const stored = async () => (await page.request.get(`${api}/setup-import`, { headers: { "x-artist-id": artistId } })).json();

  const seen: { method: string; url: string; body: string }[] = [];
  page.on("request", (request) => seen.push({ method: request.method(), url: request.url(), body: request.postData() ?? "" }));
  const saves = () => seen.filter(({ method, url }) => method === "POST" && url === `${api}/setup-import`);

  await page.goto("/setup");
  await page.getByRole("link", { name: "Paste your text" }).click();
  await page.getByLabel("Your bio, your show list, or both").fill(pasted);
  await page.getByRole("button", { name: "Find the facts" }).click();
  await expect(page.getByRole("heading", { name: "Check what we found" })).toBeFocused();
  await page.screenshot({ path: "e2e-artifacts/mobile-390/paste-setup-check.png" });

  const row = (name: string) => page.locator("[data-row]").filter({ hasText: name });
  // Every line is accounted for: found, flagged or listed as not used.
  await expect(row("Cedar Room, Norman, OK").filter({ hasText: "No date," })).toContainText("No date on your list, so it is blank.");
  await expect(page.getByText("Something with Dave, maybe spring??")).toBeVisible();
  await expect(page.getByText("Web address. We did not open it.")).toBeVisible();
  await expect(page.getByText("Nothing is saved yet.")).toBeVisible();

  // Correct one fact and remove another.
  await page.getByRole("button", { name: "Edit Joe Park" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Jo Park");
  await page.getByRole("button", { name: "Close Jo Park" }).click();
  await page.getByRole("button", { name: /^Remove Genres/ }).click();
  await expect(row("Genres")).toContainText("Removed. Not saved.");

  for (const control of await page.locator("main").getByRole("button").all()) {
    const box = (await control.boundingBox())!;
    expect(Math.min(box.width, box.height), await control.innerText()).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/paste-setup-review.png", fullPage: true });

  expect(await stored()).toMatchObject({ profile: null, people: [], venues: [], shows: [] });
  expect(saves()).toHaveLength(0);

  await page.getByRole("button", { name: /^Save \d+ facts$/ }).dblclick();
  await expect(page.getByRole("heading", { name: /^Saved .*2 people, 3 venues and 3 shows$/ })).toBeVisible();
  await page.screenshot({ path: "e2e-artifacts/mobile-390/paste-setup-saved.png" });
  expect(saves()).toHaveLength(1);
  const body = JSON.parse(saves()[0]!.body);
  const now = await stored();
  expect(now.profile).toMatchObject({ homeCity: "Tulsa", genres: [] });
  expect(now.people.sort()).toEqual(["Ana Reed", "Jo Park"]);
  expect(now.venues.map(({ name }: { name: string }) => name).sort()).toEqual(["Cedar Room", "Harbor Hall", "The Blue Door"]);
  expect(now.shows).toHaveLength(3);
  expect(now.shows.find(({ title }: { title: string }) => title === "Cedar Room").startsAt).toBeNull();

  // The same confirmation again saves nothing more, and a band this person is not in is refused.
  const post = (band: string) => page.request.post(`${api}/setup-import`, { headers: { origin: web, "x-artist-id": band }, data: body });
  expect(await (await post(artistId)).json()).toMatchObject({ repeat: true });
  expect((await post("not-my-band")).status()).toBe(403);
  expect((await stored()).shows).toHaveLength(3);

  // The pasted web address was never opened, and neither it nor the unclear line left the phone.
  expect(seen.filter(({ url }) => ![web, api].includes(new URL(url).origin) && /^https?:/.test(url))).toEqual([]);
  expect(seen.filter(({ url, body: sent }) => /harborlights|something with dave/i.test(url + sent))).toEqual([]);

  await page.getByRole("link", { name: "See your shows" }).click();
  await expect(page.locator("#upcoming-shows")).toBeInViewport();
  for (const show of ["Harbor Hall", "The Blue Door", "Cedar Room"]) await expect(page.locator("main")).toContainText(show);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/paste-setup-shows.png" });
});
