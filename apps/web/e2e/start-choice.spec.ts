import { expect, test, type Locator, type Page } from "@playwright/test";
import { createRequire } from "node:module";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "America/Chicago" });

/** On screen now, without scrolling, and not under the fixed phone header or tab bar. */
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

async function noBookingPush(page: Page) {
  await expect(page.getByTestId("connect-gmail-banner")).toHaveCount(0);
  await expect(page.getByText(/steps complete|Add band basics|Set up your booking profile|Create your first pitch draft/)).toHaveCount(0);
}

async function createBand(page: Page) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band First Choice ${Date.now().toString(36)}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  expect((await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId } })).ok()).toBe(true);
  return artistId;
}

test.describe("Pitch campaign links on a phone", () => {
  test.use({ hasTouch: true });

  test("Get started opens the pitch template editor", async ({ page }) => {
    await createBand(page);
    await page.goto("/setup?goal=dates");
    await page.getByRole("link", { name: "Review your pitch template" }).tap();
    const templates = page.locator("#first-pitch-template");
    await expect.poll(() => readableNow(templates.getByRole("heading", { name: "Pitch templates" }))).toBe(true);
    await expect.poll(() => readableNow(templates.getByLabel("Template name"))).toBe(true);
    await expect(page).toHaveURL(/\/booking\?tab=campaigns&from=first-run-template#first-pitch-template$/);
  });

  test("a full page load opens the saved campaign named by a retry link", async ({ page }) => {
    const artistId = await createBand(page);
    const response = await page.request.post(`${api}/booking-campaigns`, {
      headers: { origin: web, "x-artist-id": artistId },
      data: { name: "Winter dates", subjectTemplate: "Open dates", bodyTemplate: "Hi {{contactName}}", deliveryMode: "draft_only" }
    });
    expect(response.ok(), await response.text()).toBe(true);
    const { id } = await response.json();
    // Approvals uses a plain anchor, so the page can arrive before its campaign list.
    await page.goto(`/booking?tab=campaigns#campaign-${id}`);
    await expect.poll(() => readableNow(page.getByRole("heading", { name: "Winter dates" }))).toBe(true);
  });

  test("weekly draft step opens the top of Pitch campaigns for a viewer with a saved template", async ({ page }) => {
    const artistId = await createBand(page);
    const headers = { origin: web, "x-artist-id": artistId };
    const saved = await page.request.post(`${api}/document-templates/starter-pitches`, { headers, data: {} });
    expect(saved.ok(), await saved.text()).toBe(true);
    const venue = await page.request.post(`${api}/venues`, { headers, data: { name: "Winter Hall", city: "Austin" } });
    expect(venue.ok(), await venue.text()).toBe(true);

    const { operator } = await (await page.request.get(`${api}/auth/me`)).json();
    const fixture = createRequire(__filename);
    const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
    const { Client } = fixture("pg");
    const db = new Client({ connectionString: requireTestDatabaseUrl() });
    await db.connect();
    const setRole = (from: string, to: string) => db.query(
      'UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3 AND role=$4',
      [to, artistId, operator.id, from]);
    try {
      expect((await setRole("owner", "viewer")).rowCount).toBe(1);
      await page.goto("/booking?tab=weekly-loop");
      const draft = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Draft this week’s batch" }) });
      await expect(draft).toContainText("An Admin or Manager can draft");
      const link = draft.getByRole("link", { name: "Open Pitch campaigns" });
      const href = await link.getAttribute("href");
      await link.tap();
      const heading = page.getByRole("heading", { name: "Pitch campaigns", exact: true });
      await expect(heading).toBeVisible();
      await expect(page.locator("#new-campaign")).toHaveCount(0);
      expect(href).toBe("/booking?tab=campaigns");
      await expect.poll(() => readableNow(heading)).toBe(true);
    } finally {
      await setRole("viewer", "owner");
      await db.end();
    }
  });

  for (const saved of [false, true]) {
    test(`weekly draft step opens the ${saved ? "new campaign form" : "pitch templates"}`, async ({ page }) => {
      const artistId = await createBand(page);
      if (saved) {
        const headers = { origin: web, "x-artist-id": artistId };
        const response = await page.request.post(`${api}/document-templates/starter-pitches`, { headers, data: {} });
        expect(response.ok(), await response.text()).toBe(true);
      }
      await page.goto("/booking?tab=weekly-loop");
      const draft = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Draft this week’s batch" }) });
      await draft.getByRole("link").tap();
      const section = page.locator(saved ? "#new-campaign" : "#first-pitch-template");
      const heading = section.getByRole("heading", { name: saved ? "New campaign draft" : "Pitch templates" });
      await expect.poll(() => readableNow(heading)).toBe(true);
      if (saved) {
        await expect.poll(() => readableNow(section.getByLabel("Campaign name"))).toBe(true);
        await expect(page.getByTestId("weekly-loop-draft-only")).toBeVisible();
        await expect(page).toHaveURL(/\/booking\?tab=campaigns&from=weekly-loop#new-campaign$/);
      } else {
        await expect(page).toHaveURL(/\/booking\?tab=campaigns#first-pitch-template$/);
      }
    });
  }
});

test("a new band says what it wants first and lands on that work", async ({ page }) => {
  const artistId = await createBand(page);
  const main = page.locator("main");
  const choice = (name: string) => main.getByRole("link", { name: new RegExp(`^${name}`) });

  // Get started, the first screen after a band is created, and Home both ask the same question.
  for (const start of ["/setup", "/dashboard"]) {
    await page.goto(start);
    await expect(page.getByRole("heading", { name: "What do you want to do first?" })).toBeVisible();
    await noBookingPush(page);
    for (const name of ["Promote a show", "Fill open dates", "Keep the page active"]) {
      await expect.poll(() => readableNow(choice(name)), `${name} is on screen at ${start}`).toBe(true);
      expect((await choice(name).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: `e2e-artifacts/mobile-390/start-choice-${start.slice(1)}.png` });

    await choice("Promote a show").click();
    await expect(page).toHaveURL(/\/operations\?tab=events/);
    const add = page.locator("#ops-add-event");
    await expect.poll(() => readableNow(add.getByLabel("Title")), "the show form is on screen").toBe(true);
    expect(await readableNow(add.getByRole("button", { name: "Add event" }))).toBe(true);
    await noBookingPush(page);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/start-choice-promote.png" });

    await page.goto(start);
    await choice("Keep the page active").click();
    await expect(page).toHaveURL(/\/social/);
    await expect.poll(() => readableNow(page.getByLabel("Note")), "the note is on screen").toBe(true);
    await noBookingPush(page);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/start-choice-active.png" });

    await page.goto(start);
    await choice("Fill open dates").click();
    await expect(page.getByRole("heading", { name: "First pitch draft" })).toBeVisible();
    // Email is part of pitching, so this is where Gmail setup belongs.
    await expect(page.getByTestId("connect-gmail-banner")).toBeVisible();
    await expect.poll(() => readableNow(page.getByLabel("Home city")), "the first booking fact is on screen").toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/start-choice-dates.png" });
  }
  await page.getByRole("link", { name: "Back to Get started" }).click();
  await expect(page.getByText("0 of 6 steps complete")).toBeVisible();

  // The page-active choice works for a band with no account, no show and no pitch.
  await page.goto("/social#social-composer");
  await page.getByLabel("Note").fill("New rehearsal room, new songs on the way.");
  await page.getByRole("button", { name: "Draft captions" }).click();
  await expect(page.getByRole("heading", { name: "Per-platform preview" })).toBeVisible();
  // Approving a post needs no Gmail, so the review it waits in does not ask for it.
  await page.goto("/approvals");
  await expect(page.locator("#main")).toContainText("New rehearsal room, new songs on the way.");
  await noBookingPush(page);
  // Home stops asking once the band has started something. The card appears only after the page is live, so check the fact too.
  const setup = await (await page.request.get(`${api}/setup-status`, { headers: { "x-artist-id": artistId } })).json();
  expect(setup).toMatchObject({ artistId, hasPost: true, hasShow: false });
  await page.goto("/dashboard", { waitUntil: "networkidle" });
  await expect(page.getByTestId("home-hub")).toBeVisible();
  await expect(page.getByRole("heading", { name: "What do you want to do first?" })).toHaveCount(0);

  // The pitch choice also works for a band with no venue, template or booking facts.
  await page.goto("/setup");
  await choice("Fill open dates").click();
  await page.getByRole("button", { name: "Create pitch draft" }).click();
  await expect(page.getByText("Your pitch draft is saved. Nothing has been sent.")).toBeVisible();
});

test("Shows opens Band members with Add member in reach on a phone", async ({ page }) => {
  const artistId = await createBand(page);
  const headers = { origin: web, "x-artist-id": artistId };
  const show = await page.request.post(`${api}/events`, {
    headers,
    data: {
      title: "Harbor Night", type: "gig", status: "confirmed",
      startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), timezone: "America/Chicago"
    }
  });
  expect(show.ok(), await show.text()).toBe(true);
  await page.goto("/operations");
  const next = page.getByTestId("ops-show-control-primary");
  await expect(next).toHaveText("Add people on Band profile");
  await expect(next).toBeVisible();
  await next.scrollIntoViewIfNeeded();
  await expect.poll(() => readableNow(next)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/lineup-shows.png" });
  await next.click();
  await expect(page.getByRole("heading", { name: "Band profile", exact: true })).toBeVisible();
  const add = page.getByRole("button", { name: "Add member", exact: true });
  await expect.poll(() => readableNow(add)).toBe(true);
  await expect.poll(() => readableNow(page.getByRole("heading", { name: "Band members" }))).toBe(true);
  await expect(page).toHaveURL(/\/band#band-members$/);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/lineup-band.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByTestId("band-tab-bar").getByRole("link", { name: "Home", exact: true }).click();
  const profile = page.getByRole("link", { name: "Open Band profile", exact: true });
  await profile.evaluate((link) => link.scrollIntoView({ block: "center" }));
  await expect.poll(() => readableNow(profile)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/lineup-home.png" });
  await profile.click();
  await expect(page.getByRole("heading", { name: "Band members" })).toBeVisible();
  await expect(page).toHaveURL(/\/band#band-members$/);
  await page.reload();
  await expect.poll(() => readableNow(add)).toBe(true);
});

test("Member accounts sends an empty band to Add member on Band profile", async ({ page }) => {
  await createBand(page);
  await page.goto("/duder#member-accounts");
  const accounts = page.getByRole("heading", { name: "Member accounts" }).locator("..");
  await expect(accounts).toContainText("Open Band profile and add each person who plays.");
  const profile = accounts.getByRole("link", { name: "Band profile" });
  await expect(profile).toHaveAttribute("href", "/band#band-members");
  await accounts.evaluate((card) => card.scrollIntoView({ block: "center" }));
  await expect.poll(() => readableNow(profile)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/lineup-accounts.png" });
  await profile.click();
  await expect.poll(() => readableNow(page.getByRole("button", { name: "Add member", exact: true }))).toBe(true);
});
