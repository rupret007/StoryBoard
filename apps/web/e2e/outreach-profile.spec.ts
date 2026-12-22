import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("opening lead details keeps the wave in place and never starts a pitch", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Profile fixture " + Date.now() }
  });
  expect(created.ok()).toBe(true);
  const { artistId } = await created.json();
  const headers = { origin, "x-artist-id": artistId };
  expect((await page.request.post(api + "/auth/session/artist", { headers, data: { artistId } })).ok()).toBe(true);
  expect((await page.request.put(api + "/booking-profile", {
    headers, data: { homeCity: "Example Town", genres: ["soul"], showSwapMarket: "Example Town" }
  })).ok()).toBe(true);
  expect((await page.request.post(api + "/booking-prospects", {
    headers, data: { kind: "venue", status: "qualified", name: "Example Hall", city: "Example City", capacity: 180 }
  })).ok()).toBe(true);
  const room = await page.request.post(api + "/venues", { headers, data: { name: "Oak Stage", city: "Example City" } });
  expect(room.ok()).toBe(true);
  const via = await page.request.post(api + "/networking/connections", {
    headers, data: { kind: "scene", sceneRole: "radio", name: "Example Radio" }
  });
  expect(via.ok()).toBe(true);
  for (const data of [
    { kind: "band", name: "Example Trio", homeCity: "Example City", genres: ["soul"], link: "https://musicbrainz.org/",
      introducedById: (await via.json()).id, venues: [{ venueId: (await room.json()).id, relation: "played" }] },
    { kind: "band", name: "Example Quartet", homeCity: "Example City", genres: ["folk", "rock"], link: "https://bandcamp.com/" },
    { kind: "promoter", name: "Example Presenter", homeCity: "Example City" }
  ]) {
    expect((await page.request.post(api + "/networking/connections", { headers, data })).ok()).toBe(true);
  }
  const writes: string[] = [];
  page.on("request", r => {
    const path = new URL(r.url()).pathname;
    if (r.method() === "POST" && /booking-outreach|networking|approvals/.test(path)) writes.push(path);
  });
  await page.goto("/booking-campaigns");
  const first = page.getByTestId("outreach-profile").filter({ hasText: "Example Trio" });
  const pitch = page.getByRole("button", { name: "Review pitch draft for Example Trio" });
  await expect(first).toBeVisible();
  await expect(pitch).toBeVisible();
  const firstName = first.locator("summary").first();
  await expect(firstName).toContainText("Shared genre · soul");
  await expect(firstName).not.toContainText("/100");
  await expect(first.getByText("Played at Oak Stage")).toBeHidden();
  await first.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/profile-shortlist.png" });
  await firstName.click();
  await expect(first.getByRole("link")).toHaveAttribute("href", "https://musicbrainz.org/");
  await expect(first.getByText("Introduced by Example Radio")).toBeVisible();
  await expect(first.getByText("Played at Oak Stage")).toBeVisible();
  await expect(first.getByText("Matching genre tag")).toBeHidden();
  await first.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/profile-first-wave.png" });
  await firstName.click();
  await expect(pitch).toBeEnabled();
  await page.locator("main summary").filter({ hasText: "Wave 2" }).click();
  const lead = page.getByTestId("outreach-profile").filter({ hasText: "Example Quartet" });
  const name = lead.locator("summary").first();
  expect((await name.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await name.press("Enter");
  const link = lead.getByRole("link");
  await expect(link).toHaveAttribute("href", "https://bandcamp.com/");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(link).toHaveAttribute("target", "_blank");
  expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await lead.locator("summary").filter({ hasText: "Why this rank" }).click();
  await expect(lead).toContainText("Missing details earn partial credit");
  const rank = lead.getByTestId("profile-ranking");
  await expect(rank.locator("dt")).toHaveCount(4);
  await expect(rank.locator("dd")).toHaveCount(4);
  await expect(rank).toContainText("Room size not set (default)");
  const rows = await rank.locator("dt").evaluateAll(terms => terms.map(term => {
    const { top, bottom } = term.getBoundingClientRect();
    return { top, bottom };
  }));
  for (let i = 1; i < rows.length; i++) {
    expect(rows[i]!.top - rows[i - 1]!.bottom).toBeGreaterThanOrEqual(7);
  }
  await lead.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/profile-band.png" });
  await name.click();
  await expect(link).toBeHidden();
  const other = page.getByTestId("outreach-profile").filter({ hasText: "Example Presenter" });
  await other.locator("summary").first().click();
  await expect(other).toContainText("No verified public link available.");
  await other.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/profile-missing.png" });
  const hall = page.getByTestId("outreach-profile").filter({ hasText: "Example Hall" });
  await expect(hall.locator("summary").first()).toContainText("Capacity 180");
  await hall.locator("summary").first().click();
  await expect(hall).toContainText("Capacity · 180");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(writes).toEqual([]);
});
