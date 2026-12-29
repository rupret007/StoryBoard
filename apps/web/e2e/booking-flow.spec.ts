import { reviewApproval } from "./approval-review";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { dateTimeLocalToIso, instantToDateTimeLocal } from "@storyboard/shared";
import canonicalVenue from "../../../packages/shared/test/fixtures/e2e-venue-pack.json";

const browserTestWebUrl = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";
const browserTestApiUrl = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";

function dateTimeLocalInZone(value: Date, timeZone: string) {
  const result = instantToDateTimeLocal(value, timeZone);
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

function futureChicagoShow(daysAhead = 45) {
  const timeZone = "America/Chicago";
  const probe = instantToDateTimeLocal(new Date(Date.now() + daysAhead * 86400000), timeZone);
  if (!probe.ok) throw new Error(probe.message);
  const chatDate = probe.value.slice(0, 10);
  const iso = dateTimeLocalToIso(`${chatDate}T19:00`, timeZone);
  if (!iso.ok) throw new Error(iso.message);
  return { chatDate, eventStart: new Date(iso.value) };
}

function operationsEventCard(page: Page, eventTitle: string) {
  return page.locator("article").filter({ has: page.locator("p.font-medium", { hasText: eventTitle }) });
}

async function signInForBrowserTest(page: Page) {
  await page.goto(`${browserTestWebUrl}/login`);
  const devLogin = page.getByRole("link", { name: "Dev login (local only)" });
  await expect(devLogin).toBeVisible();
  await expect(devLogin).toHaveAttribute("href", `${browserTestApiUrl}/auth/dev/login`);
  await devLogin.click();
  // The "Home" heading also renders on the API-unavailable page, so prove the loaded dashboard itself rendered.
  await expect(page.getByTestId("dashboard-loaded")).toBeVisible();
  await expect(page.getByTestId("dashboard-api-unavailable")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await expect.poll(async () => (await page.context().cookies()).some((cookie) => cookie.name === "sb_session"), { message: "Dev login must establish the browser session cookie" }).toBe(true);
}

type BrowserTestMember = { id: string; name: string };

async function activeArtistId(page: Page) {
  const response = await page.request.get(`${browserTestApiUrl}/auth/me`);
  expect(response.ok(), await response.text()).toBe(true);
  const me = await response.json() as { currentArtistId: string | null; memberships: Array<{ artistId: string }> };
  const artistId = me.currentArtistId ?? me.memberships[0]?.artistId;
  expect(artistId, "The seeded browser-test operator must own an artist").toBeTruthy();
  return artistId!;
}

async function expectTodayBand(page: Page, artistId: string) {
  await expect(page.getByTestId("manager-today")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Band", exact: true })).toHaveValue(artistId);
  await expect(page.getByTestId("today-band-pills")).toHaveCount(0);
}

async function artistApi<T>(page: Page, artistId: string, path: string, method: "GET" | "POST" | "PUT" | "PATCH" = "GET", data?: unknown) {
  const response = await page.request.fetch(`${browserTestApiUrl}${path}`, {
    method,
    headers: {
      "x-artist-id": artistId,
      origin: browserTestWebUrl
    },
    ...(data === undefined ? {} : { data })
  });
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
  return response.json() as Promise<T>;
}

async function expectManagerActionReceipt(proposal: Locator, state: "needs_action" | "in_motion" | "blocked" | "completed", tone: "success" | "warning" | "danger" | "neutral" = "success") {
  const receipt = proposal.getByTestId("manager-action-receipt");
  await expect(receipt).toHaveAttribute("data-state", state);
  await expect(receipt).toHaveAttribute("data-tone", tone);
  await expect(proposal.getByTestId("manager-action-outcome")).toHaveAttribute("data-tone", tone);
  return receipt;
}

const managerFoundationProfile = {
  bandMode: "hybrid",
  careerStage: "Local working band",
  homeCity: "Chicago",
  homeRegion: "IL",
  homeCountry: "US",
  genres: ["rock", "soul"],
  businessName: "E2E Band LLC",
  revenueSources: ["Private events", "Ticketed shows"],
  currentAssets: ["Finished EP masters", "Live performance video"],
  constraints: ["Weeknight work schedules"],
  educationTopics: [],
  availabilityExpectations: null,
  budgetToleranceMinor: 50_000,
  currency: "USD",
  twelveMonthAmbition: "Release an EP and book six profitable regional shows.",
  communicationCadence: "weekly",
  decisionStyle: "guided"
} as const;

async function createBrowserTestWorkspace(page: Page, name: string) {
  await signInForBrowserTest(page);
  const sourceArtistId = await activeArtistId(page);
  const created = await page.request.post(`${browserTestApiUrl}/onboarding/additional-artist`, {
    headers: { origin: browserTestWebUrl },
    data: { sourceArtistId, name: `${name} ${Date.now()}` }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { artistId } = await created.json() as { artistId: string };
  expect(artistId, "additional-artist must return the new workspace").toBeTruthy();
  return artistId;
}

async function ensureManagerFoundation(page: Page, checkIns = false) {
  // A fresh band per test: leftover manager chat, eval examples, and receipts on the shared
  // seeded workspace made later assertions (especially "answer in eval set") race with stale bubbles.
  const artistId = await createBrowserTestWorkspace(page, "Test Band Manager");
  await artistApi(page, artistId, "/manager/intake/complete", "POST", {
    profile: managerFoundationProfile,
    members: [
      { name: "Alex", roles: ["bandleader", "booking"], instruments: ["vocals", "guitar"], active: true },
      { name: "Morgan", roles: ["production", "finances"], instruments: ["drums"], active: true }
    ]
  });
  await artistApi(page, artistId, "/manager/settings", "PUT", {
    timezone: "America/Chicago"
  });

  const existingMembers = await artistApi<BrowserTestMember[]>(page, artistId, "/manager/members");
  const members: BrowserTestMember[] = [];
  for (const member of [
    { name: "Alex", roles: ["bandleader", "booking"], instruments: ["vocals", "guitar"] },
    { name: "Morgan", roles: ["production", "finances"], instruments: ["drums"] }
  ]) {
    const existing = existingMembers.find((candidate) => candidate.name === member.name);
    const saved = existing
      ? await artistApi<BrowserTestMember>(page, artistId, `/manager/members/${existing.id}`, "PATCH", { ...member, active: true })
      : await artistApi<BrowserTestMember>(page, artistId, "/manager/members", "POST", { ...member, active: true });
    members.push(saved);
  }
  await artistApi(page, artistId, "/manager/plan/ensure", "POST", {});
  if (checkIns) {
    await artistApi(page, artistId, `/manager/members/${members.find((member) => member.name === "Alex")!.id}/check-ins`, "POST", { status: "available" });
    await artistApi(page, artistId, `/manager/members/${members.find((member) => member.name === "Morgan")!.id}/check-ins`, "POST", { status: "limited" });
  }
  return { artistId, members };
}

async function ensureQualifiedProspect(page: Page, artistId: string) {
  const prospects = await artistApi<Array<{ status: string }>>(page, artistId, "/booking-prospects");
  const qualifiedCount = prospects.filter(
    (prospect) => prospect.status === "qualified" || prospect.status === "converted"
  ).length;
  if (qualifiedCount > 0) return qualifiedCount;
  await artistApi(page, artistId, "/booking-prospects", "POST", {
    kind: "venue",
    status: "qualified",
    name: `E2E Manager prospect ${Date.now().toString(36)}`,
    city: "Chicago"
  });
  return 1;
}

test("/venues keeps same-name and same-slug outreach bound to the selected venue ID", async ({ page }, testInfo) => {
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const { name, slug } = canonicalVenue;
  const city = `E2E venue ID ${Date.now().toString(36)}`;
  const marker = `seed:dfw-venue-pack:${slug}`;
  const applyUrl = "https://other-venue.example.test/apply";
  const recordedCity = `Recorded ${city}`;
  const recordedApplyUrl = "https://venue.example.com/apply";
  const recordedVenue = await artistApi<{ id: string }>(page, artistId, "/venues", "POST", {
    name, city: recordedCity, notes: `${marker} Apply URL: ${recordedApplyUrl}`
  });
  await artistApi(page, artistId, "/contacts", "POST", {
    venueId: recordedVenue.id, fullName: `${name} booking`, contactKind: "venue_staff", email: "buyer@venue.example.com"
  });
  const venue = await artistApi<{ id: string }>(page, artistId, "/venues", "POST", { name, city });
  const contact = await artistApi<{ id: string }>(page, artistId, "/contacts", "POST", {
    fullName: `${name} booking`,
    contactKind: "venue_staff",
    email: "buyer@other-venue.example.test",
    notes: `${marker} Apply URL: ${applyUrl}`
  });
  await page.goto("/venues");
  await page.getByLabel("Find venue").fill(name);
  const duplicateRow = page.getByRole("row").filter({ has: page.locator(`input[value="${city}"]`) });
  await duplicateRow.getByRole("button", { name: `View ${name} pack` }).click();
  await expect(page.getByText("No contact email on file", { exact: true })).toBeVisible();
  await expect(page.getByText(canonicalVenue.email, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open application" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create prospect", exact: true })).toBeDisabled();

  const recordedRow = page.getByRole("row").filter({ has: page.locator(`input[value="${recordedCity}"]`) });
  await recordedRow.getByRole("button", { name: `View ${name} pack` }).click();
  await expect(page.getByText("buyer@venue.example.com", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open application" }))
    .toHaveAttribute("href", recordedApplyUrl);

  await artistApi(page, artistId, `/venues/${venue.id}`, "PATCH", { notes: marker });
  await artistApi(page, artistId, `/contacts/${contact.id}`, "PATCH", { venueId: venue.id });
  await page.reload();
  await duplicateRow.getByRole("button", { name: `View ${name} pack` }).click();
  await expect(page.getByText("buyer@other-venue.example.test", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open application" })).toHaveAttribute("href", applyUrl);
  const saved = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith(`/venues/${venue.id}/prospects`)
  );
  await page.getByRole("button", { name: "Create prospect", exact: true }).click();
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  expect(await response.json()).toMatchObject({
    contactLinked: true,
    prospect: { venueId: venue.id, contactId: contact.id, notes: `Venue pack apply URL: ${applyUrl}` },
    applicationTask: { title: `Submit application at ${applyUrl}` }
  });
  await expect(page.getByRole("status").filter({ hasText: "Prospect created" }))
    .toContainText("Your team owns outreach. BandDuder records prospects and drafts only. Nothing sends automatically.");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: "Open application" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("venues-selected-id-mobile.png"), fullPage: true });
});

test("the same five destinations fit at 390 and 1440 and Menu unlocks on resize", async ({ page }) => {
  const labels = ["Home", "Booking", "Shows", "Social", "Duder"];
  const paths = ["/dashboard", "/booking", "/operations", "/social", "/duder"];
  await page.setViewportSize({ width: 390, height: 844 });
  await signInForBrowserTest(page);
  await expect(page.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const nav = page.getByTestId(width === 390 ? "band-tab-bar" : "desktop-nav");
    const links = nav.getByRole("link");
    await expect(links).toHaveText(labels);
    for (const [index, path] of paths.entries()) {
      await expect(links.nth(index)).toHaveAttribute("href", path);
      const box = await links.nth(index).boundingBox();
      expect(Math.min(box!.height, box!.width)).toBeGreaterThanOrEqual(44);
    }
    await expect(nav.locator('[aria-current="page"]')).toHaveText("Home");
    await expect(page.getByTestId("workspace-command-panel")).toHaveCount(0);
    await expect(page.getByTestId("workspace-status-strips")).toHaveCount(0);
    await expect(page.getByTestId("approval-count-badge").filter({ visible: true })).toHaveText(/^(Approvals|\d+)$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const drawer = page.getByRole("dialog", { name: "Menu" });
    await expect(drawer).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("");
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Close menu" })).toBeFocused();
    await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe("hidden");
    for (const label of ["Show day", "Pitch campaigns", "Glossary", "Find venues & shows", "Local booking pushes", "Booking replies", "Team"]) {
      await expect(drawer.getByRole("link", { name: label, exact: true })).toBeVisible();
    }
    await expect(drawer.getByRole("button", { name: "Sign out" })).toHaveClass(/min-h-11/);
  }
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByTestId("workspace-status-strips")).toHaveCSS("position", "static");
});

test("retired workspace URLs redirect before streaming and preserve query parameters", async ({ request }) => {
  for (const [from, to] of Object.entries({
    "/manager": "/duder", "/notifications": "/settings", "/today": "/dashboard",
    "/home": "/dashboard", "/shows": "/operations", "/setlists": "/operations?tab=music"
  })) {
    const response = await request.get(from + "?bookmark=1", { maxRedirects: 0 });
    expect(response.status()).toBe(307);
    const destination = new URL(response.headers().location!, browserTestWebUrl);
    expect(destination.searchParams.get("bookmark")).toBe("1");
    destination.searchParams.delete("bookmark");
    expect(destination.pathname + destination.search).toBe(to);
  }
});

test("manual prospect can gain a buyer and enter an approval-ready campaign", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const prospectName = `E2E Buyer Lead ${suffix}`;
  const campaignName = `Austin outreach ${suffix}`;

  // The runner resets only the explicit test database, then seeds this owner
  // workspace so first-use flows remain deterministic across iterations.
  await signInForBrowserTest(page);

  await page.goto("/band");
  await page.getByLabel("Home city").fill("Austin");
  await page.getByLabel("Genres (comma separated)").fill("indie rock");
  await page.getByLabel("Capacity minimum").fill("100");
  await page.getByLabel("Capacity maximum").fill("500");
  await page.getByLabel("Short booking pitch").fill("A sharp, audience-ready live set.");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByText("Ready to book")).toBeVisible();
  await expect(page.getByText("Profile saved.")).toBeVisible();

  await page.goto("/prospects");
  const profileSummary = page.locator("#booking-profile");
  await expect(profileSummary.getByText("Ready to book")).toBeVisible();
  const editProfile = profileSummary.getByRole("link", { name: "Edit on Band profile" });
  await expect(editProfile).toBeVisible();
  await expect(editProfile).toHaveAttribute("href", "/band#booking-profile");

  const manualLead = page.getByRole("heading", { name: "Add a lead", exact: true }).locator("..");
  await manualLead.getByLabel("Name").fill(prospectName);
  await manualLead.getByLabel("City", { exact: true }).fill("Austin");
  await manualLead.getByRole("button", { name: "Save lead" }).click();
  const status = page.getByLabel(`Status for ${prospectName}`);
  await status.selectOption("qualified");
  const card = status.locator("..");
  await card.getByRole("button", { name: "Add/link buyer" }).click();
  await card.getByRole("button", { name: "New buyer/promoter" }).click();
  await card.getByLabel("Name").fill("Morgan Promoter");
  await card.getByLabel("Email").fill(`morgan-${suffix}@example.test`);
  await card.getByRole("button", { name: "Save buyer" }).click();
  await expect(card.getByText("Buyer: Morgan Promoter")).toBeVisible();

  await page.goto("/booking-campaigns");
  const deliveryMode = page.getByLabel("Delivery after approval");
  await expect(deliveryMode).toHaveValue("draft_only");
  await page.getByLabel("Campaign name").fill(campaignName);
  await page.getByRole("button", { name: "Create campaign draft" }).click();
  await page.getByLabel(`Prospect for ${campaignName}`).selectOption({ label: `${prospectName} · Austin` });
  await page.getByLabel(`Add recipient to ${campaignName}`).click();
  await expect(page.getByRole("article", { name: campaignName }).getByText("Ready", { exact: true })).toBeVisible();
  await page.getByLabel(`Request draft review for ${campaignName}`).click();
  await expect(page.getByText("Personalized email preview")).toBeVisible();
  await expect(page.getByText(/execution creates Gmail drafts only/i)).toBeVisible();
  await expect(page.getByText(/If Approvals offers Approve and send, choosing it changes the batch to send email/i)).toBeVisible();
  await expect(page.getByText(`morgan-${suffix}@example.test`, { exact: true })).toBeVisible();
});

test("booking advisor produces reviewable, non-automated guidance", async ({ page }) => {
  await signInForBrowserTest(page);

  await page.goto("/advisor");
  const generate = page.getByRole("button", { name: "Generate booking brief" });
  const briefHeading = page.getByRole("heading", { name: "Current booking brief" });
  await expect(briefHeading.or(generate)).toBeVisible();
  if (await generate.isVisible().catch(() => false)) {
    await expect(generate).toBeEnabled();
    await generate.click();
  }
  await expect(briefHeading).toBeVisible();
  await expect(page.getByText(/never sends or changes records/i)).toBeVisible();
  await page.getByRole("button", { name: "Helpful", exact: true }).click();
});

test("unsaved running order warns on reload and releases the warning after save", async ({ page }) => {
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const name = `E2E reload guard ${Date.now()}`;
  const setlist = await artistApi<{ id: string }>(page, artistId, "/setlists", "POST", {
    name, status: "draft", notes: "Saved notes", items: []
  });
  await page.goto("/operations");
  await page.getByRole("tab", { name: "Music & setlists" }).click();
  const builder = page.locator(`details[data-testid="setlist-${setlist.id}"]`);
  await builder.locator("summary").click();
  const notes = builder.getByLabel(`Notes for setlist ${name}`);
  const guarded = () => page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(await guarded()).toBe(false);
  await notes.fill("Unfinished cues");
  await expect.poll(guarded).toBe(true);
  const dialogPromise = page.waitForEvent("dialog");
  const reload = page.reload({ timeout: 5_000 }).catch(() => null);
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await reload;
  await expect(notes).toHaveValue("Unfinished cues");
  await builder.getByRole("button", { name: "Save running order" }).click();
  await expect(builder.getByRole("button", { name: "Save running order" })).toBeDisabled();
  await expect.poll(guarded).toBe(false);
  await notes.fill("Another edit");
  await expect.poll(guarded).toBe(true);
  await notes.fill("Unfinished cues");
  await expect.poll(guarded).toBe(false);
});

test("band can build, time, annotate, and reorder a practical setlist", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const firstSong = `E2E opener ${suffix}`;
  const secondSong = `E2E closer ${suffix}`;
  const setName = `E2E running order ${suffix}`;
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  await page.goto("/operations");
  await page.getByRole("tab", { name: "Music & setlists" }).click();

  await page.getByPlaceholder("Song title").fill(firstSong);
  await page.getByLabel("New song duration in minutes and seconds").fill("4:05");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator('[data-testid^="song-"]').filter({ hasText: firstSong })).toBeVisible();
  await page.getByPlaceholder("Song title").fill(secondSong);
  await page.getByLabel("New song duration in minutes and seconds").fill("");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator('[data-testid^="song-"]').filter({ hasText: secondSong })).toBeVisible();

  await page.getByPlaceholder("Friday headline set").fill(setName);
  await page.getByRole("button", { name: "Create setlist" }).click();
  const builder = page.locator('details[data-testid^="setlist-"]').filter({ hasText: setName });
  await expect(builder).toBeVisible();
  await builder.locator("summary").click();
  await builder.getByLabel(`Song to add to ${setName}`).selectOption({ label: `${firstSong} · 4:05` });
  await builder.getByLabel(`Add song to ${setName}`).click();
  await builder.getByLabel(`Song to add to ${setName}`).selectOption({ label: `${secondSong} · duration unknown` });
  await builder.getByLabel(`Add song to ${setName}`).click();
  await builder.getByLabel(`Add break to ${setName}`).click();
  await expect(builder.getByText("4:05 known + 1 song duration missing", { exact: true })).toBeVisible();
  await builder.getByLabel(`Move position 2 up in ${setName}`).click();
  await expect(builder.getByLabel(`Song at position 1 in ${setName}`)).toHaveValue(await builder.getByLabel(`Song to add to ${setName}`).inputValue());
  await builder.getByLabel(`Transition after position 1 in ${setName}`).fill("Hold for count-in, then segue");
  await builder.getByLabel(`Status for setlist ${setName}`).selectOption("active");
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes("/setlists/") && response.ok());
  await builder.getByRole("button", { name: "Save running order" }).click();
  await saved;
  await expect(builder.locator("summary").getByText("active", { exact: true })).toBeVisible();

  await page.getByLabel(`Edit song ${secondSong}`).click();
  await page.getByLabel(`Duration for ${secondSong}`).fill("3:30");
  const songSaved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes("/songs/") && response.ok());
  await page.getByRole("button", { name: "Save song" }).click();
  await songSaved;
  await expect(builder.locator("summary").getByText(/7:35 song time/)).toBeVisible();
  if ((await builder.getAttribute("open")) === null) await builder.locator("summary").click();
  await expect(builder.getByLabel(`Transition after position 1 in ${setName}`)).toHaveValue("Hold for count-in, then segue");

  const setlists = await artistApi<Array<{ id: string; name: string; notes: string | null; updatedAt: string }>>(page, artistId, "/setlists");
  const current = setlists.find((setlist) => setlist.name === setName);
  expect(current, "The saved running order must be available through the API").toBeTruthy();
  await artistApi(page, artistId, `/setlists/${current!.id}`, "PATCH", {
    expectedUpdatedAt: current!.updatedAt,
    notes: "Updated by another band member"
  });
  await builder.getByLabel(`Notes for setlist ${setName}`).fill("My stale local notes");
  const rejected = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(`/setlists/${current!.id}`) && response.status() === 409);
  await builder.getByRole("button", { name: "Save running order" }).click();
  await rejected;
  await expect(page.getByRole("alert").filter({ hasText: /changed since you opened it/i })).toBeVisible();
  const preserved = (await artistApi<Array<{ id: string; notes: string | null }>>(page, artistId, "/setlists")).find((setlist) => setlist.id === current!.id);
  expect(preserved?.notes).toBe("Updated by another band member");
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("My stale local notes");
  await expect(builder.getByRole("button", { name: "Save running order" })).toBeDisabled();
  await builder.getByRole("button", { name: "Review latest saved version" }).click();
  const review = builder.getByTestId("setlist-version-review");
  await expect(review).toContainText("Updated by another band member");
  await expect(review).toContainText("My stale local notes");
  await expect(builder.getByTestId("setlist-version-difference")).toContainText("differs from the latest saved version: set notes");
  await builder.getByRole("button", { name: "Keep my draft", exact: true }).click();
  const afterReview = (await artistApi<Array<{ id: string; notes: string | null; updatedAt: string }>>(page, artistId, "/setlists")).find((setlist) => setlist.id === current!.id)!;
  expect(afterReview.notes, "Review must only stage the choice, never save it").toBe("Updated by another band member");
  // A second writer can still advance the record after review. Do not weaken
  // the existing expected-version contract or silently retry that new conflict.
  await artistApi(page, artistId, `/setlists/${current!.id}`, "PATCH", {
    expectedUpdatedAt: afterReview.updatedAt, notes: "A still newer band decision"
  });
  const rejectedAgain = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes(`/setlists/${current!.id}`) && response.status() === 409);
  await builder.getByRole("button", { name: "Save running order" }).click();
  await rejectedAgain;
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("My stale local notes");
  await builder.getByRole("button", { name: "Review latest saved version" }).click();
  await expect(review).toContainText("A still newer band decision");
  await builder.getByRole("button", { name: "Use latest saved version", exact: true }).click();
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("A still newer band decision");
  await expect(builder.getByRole("button", { name: "Save running order" })).toBeDisabled();
});

test("unfinished running order survives tabs and a newer saved version arriving on refresh", async ({ page }, testInfo) => {
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const suffix = Date.now().toString(36);
  const songName = `E2E retained draft song ${suffix}`;
  const setName = `E2E retained draft set ${suffix}`;
  const song = await artistApi<{ id: string }>(page, artistId, "/songs", "POST", { title: songName, durationSeconds: 180, active: true });
  const setlist = await artistApi<{ id: string; updatedAt: string }>(page, artistId, "/setlists", "POST", {
    name: setName, status: "draft", notes: "Original band notes",
    items: [{ songId: song.id, itemType: "song" }]
  });
  await page.goto("/operations?tab=music");
  const builder = page.getByTestId(`setlist-${setlist.id}`);
  await builder.locator("summary").click();
  await builder.getByLabel(`Notes for setlist ${setName}`).fill("My unfinished show cues");
  await builder.getByLabel(`Add break to ${setName}`).click();
  await builder.getByLabel(`Move position 2 up in ${setName}`).click();
  await builder.getByLabel(`Transition after position 1 in ${setName}`).fill("Check tuning before the opener");
  await page.getByRole("tab", { name: "Shows", exact: true }).click();
  await expect(builder).toBeHidden();
  await page.getByRole("tab", { name: "Music & setlists" }).click();
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("My unfinished show cues");
  await expect(builder.getByLabel(`Break at position 1 in ${setName}`)).toHaveValue("Set break");

  await artistApi(page, artistId, `/setlists/${setlist.id}`, "PATCH", { expectedUpdatedAt: setlist.updatedAt, notes: "Bandmate moved the soundcheck" });
  // A song edit causes the existing router.refresh path to deliver new server
  // props. The running-order editor must stay mounted, with its old base held.
  await page.getByLabel(`Edit song ${songName}`).click();
  await page.getByLabel(`Duration for ${songName}`).fill("3:15");
  const refreshed = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().endsWith(`/songs/${song.id}`) && response.ok());
  await page.getByRole("button", { name: "Save song", exact: true }).click();
  await refreshed;
  await expect(builder.getByTestId("setlist-draft-status")).toContainText(/review/i);
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("My unfinished show cues");
  await expect(builder.getByLabel(`Transition after position 1 in ${setName}`)).toHaveValue("Check tuning before the opener");
  await expect(builder.getByRole("button", { name: "Save running order" })).toBeDisabled();
  await builder.getByRole("button", { name: "Review latest saved version" }).click();
  await expect(builder.getByTestId("setlist-version-review")).toContainText("Bandmate moved the soundcheck");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(builder.getByRole("button", { name: "Keep my draft", exact: true })).toBeVisible();
  const mobileLayout = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
    overflowing: [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((node) => node.getBoundingClientRect().right > window.innerWidth + 1 && node.getBoundingClientRect().width > 0)
      .slice(0, 15).map((node) => ({ tag: node.tagName, className: node.className, right: node.getBoundingClientRect().right }))
  }));
  expect(mobileLayout.width, JSON.stringify(mobileLayout)).toBeLessThanOrEqual(mobileLayout.viewport);
  await builder.getByTestId("setlist-version-review").screenshot({ path: testInfo.outputPath("setlist-review-mobile.png") });
  await builder.getByRole("button", { name: "Keep my draft", exact: true }).click();
  const stagedOnly = (await artistApi<Array<{ id: string; notes: string }>>(page, artistId, "/setlists")).find((row) => row.id === setlist.id);
  expect(stagedOnly?.notes).toBe("Bandmate moved the soundcheck");
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().endsWith(`/setlists/${setlist.id}`) && response.ok());
  await builder.getByRole("button", { name: "Save running order" }).click();
  await saved;
  await expect(builder.getByTestId("setlist-draft-status")).toContainText(/saved/i);
  const persisted = (await artistApi<Array<{ id: string; notes: string; items: Array<{ itemType: string; transitionNotes: string }> }>>(page, artistId, "/setlists")).find((row) => row.id === setlist.id)!;
  expect(persisted.notes).toBe("My unfinished show cues");
  expect(persisted.items.map((item) => item.itemType)).toEqual(["break", "song"]);
  expect(persisted.items[0]!.transitionNotes).toBe("Check tuning before the opener");
});

test("uncertain setlist save and failed review retain the draft without automatic writes", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const setName = `E2E interrupted set ${Date.now().toString(36)}`;
  const setlist = await artistApi<{ id: string }>(page, artistId, "/setlists", "POST", { name: setName, status: "draft", notes: "Known saved notes", items: [] });
  await page.goto("/operations?tab=music");
  const builder = page.getByTestId(`setlist-${setlist.id}`);
  await builder.locator("summary").click();
  await builder.getByLabel(`Notes for setlist ${setName}`).fill("Do not lose these show notes");
  let writeAttempts = 0;
  const writeUrl = `${browserTestApiUrl}/setlists/${setlist.id}`;
  await page.route(writeUrl, async (route) => {
    writeAttempts += 1;
    await route.abort("failed");
  });
  await builder.getByRole("button", { name: "Save running order" }).click();
  await expect(builder.getByTestId("setlist-draft-status")).toContainText(/not confirmed/i);
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("Do not lose these show notes");
  await expect(builder.getByRole("button", { name: "Save running order" })).toBeDisabled();
  expect(writeAttempts).toBe(1);
  await page.unroute(writeUrl);
  const readUrl = `${browserTestApiUrl}/setlists`;
  await page.route(readUrl, (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "Fixture read temporarily unavailable" }) }));
  await builder.getByRole("button", { name: "Review latest saved version" }).click();
  await expect(builder.getByTestId("setlist-draft-status")).toContainText(/could not|unavailable/i);
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("Do not lose these show notes");
  await expect(builder.getByRole("button", { name: "Save running order" })).toBeDisabled();
  await page.unroute(readUrl);
  await builder.getByRole("button", { name: "Review latest saved version" }).click();
  // The fresh read may confirm that the old base is still current. It is never
  // a saved receipt for the local notes, and it must not issue a PATCH itself.
  await expect(builder.getByTestId("setlist-version-review")).toHaveCount(0);
  await expect(builder.getByRole("button", { name: "Save running order" })).toBeEnabled();
  const beforeRetry = (await artistApi<Array<{ id: string; notes: string }>>(page, artistId, "/setlists")).find((row) => row.id === setlist.id);
  expect(beforeRetry?.notes).toBe("Known saved notes");
  const saved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url() === writeUrl && response.ok());
  await builder.getByRole("button", { name: "Save running order" }).click();
  await saved;
  await expect(builder.getByTestId("setlist-draft-status")).toContainText(/saved/i);
  expect(pageErrors, "Handled write/read failures must not escape as unhandled page errors").toEqual([]);
});

test("stalled setlist requests time out without losing the draft or automatically resending", async ({ page }) => {
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const setName = `E2E stalled set ${Date.now().toString(36)}`;
  const setlist = await artistApi<{ id: string }>(page, artistId, "/setlists", "POST", { name: setName, status: "draft", items: [] });
  await page.goto("/operations?tab=music");
  const builder = page.getByTestId(`setlist-${setlist.id}`);
  await builder.locator("summary").click();
  await builder.getByLabel(`Notes for setlist ${setName}`).fill("Keep the tuning plan");
  let writeAttempts = 0;
  const writeUrl = `${browserTestApiUrl}/setlists/${setlist.id}`;
  await page.route(writeUrl, () => { writeAttempts += 1; /* Deliberately no response: exercise the real deadline. */ });
  await builder.getByRole("button", { name: "Save running order" }).click();
  await expect(builder.getByTestId("setlist-draft-status")).toContainText(/not confirmed/i, { timeout: 20_000 });
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("Keep the tuning plan");
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toBeEnabled();
  expect(writeAttempts).toBe(1);
  await page.unroute(writeUrl);
  const readUrl = `${browserTestApiUrl}/setlists`;
  await page.route(readUrl, () => { /* The read is deliberately stalled too. */ });
  await builder.getByRole("button", { name: "Review latest saved version" }).click();
  await expect(builder.getByTestId("setlist-draft-status")).toContainText(/could not|unavailable/i, { timeout: 20_000 });
  await expect(builder.getByRole("button", { name: "Review latest saved version" })).toBeEnabled();
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("Keep the tuning plan");
  await page.unroute(readUrl);
  await builder.getByRole("button", { name: "Review latest saved version" }).click();
  await expect(builder.getByRole("button", { name: "Save running order" })).toBeEnabled();
  const current = (await artistApi<Array<{ id: string; notes: string | null }>>(page, artistId, "/setlists")).find((row) => row.id === setlist.id);
  expect(current?.notes).toBeNull();
});

test("workspace retry restores a failed loader view without discarding unfinished setlists", async ({ page }) => {
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const setName = `E2E workspace retry ${Date.now().toString(36)}`;
  const song = await artistApi<{ id: string; title: string }>(page, artistId, "/songs", "POST", { title: `${setName} song`, durationSeconds: 180, active: true });
  const setlist = await artistApi<{ id: string }>(page, artistId, "/setlists", "POST", { name: setName, status: "draft", items: [] });
  await page.goto("/operations?tab=music");
  const builder = page.getByTestId(`setlist-${setlist.id}`);
  await builder.locator("summary").click();
  await builder.getByLabel(`Notes for setlist ${setName}`).fill("Keep me through an unavailable workspace");
  let injectedFailures = 0;
  let recoveringWorkspace = false;
  let recoveredResponses = 0;
  let setlistWriteAttempts = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH" && request.url() === `${browserTestApiUrl}/setlists/${setlist.id}`) setlistWriteAttempts += 1;
  });
  // Inject the server loader's unavailable result into the real RSC boundary.
  // This tests client recovery, not a claim that the API itself failed.
  await page.route("**/operations?**", async (route) => {
    const headers = route.request().headers();
    // Next also fetches metadata and segment-prefetch responses in parallel.
    // They contain no OperationsClient props and must not consume this fixture.
    if (headers.rsc !== "1" || headers["next-router-prefetch"] === "1" || headers["next-router-segment-prefetch"]) return route.continue();
    const response = await route.fetch();
    const body = await response.text();
    if (!body.includes('"initialSetlists":')) return route.fulfill({ response, body });
    expect(body).toContain('"setlistsAvailable":true');
    expect(body).toMatch(/"initialSetlists":.*?,"initialBookings":/);
    if (injectedFailures) {
      if (recoveringWorkspace) {
        expect(body, "Retry must fetch real available workspace props").toContain('"accessState":"manage"');
        recoveredResponses += 1;
      }
      // Inspect the full streamed response here, while its body is available,
      // then deliver it unchanged. No fixture values are substituted on retry.
      return route.fulfill({ response, body });
    }
    injectedFailures += 1;
    await route.fulfill({ response, body: body
      .replace('"setlistsAvailable":true', '"setlistsAvailable":false')
      .replace(/"initialSetlists":.*?,"initialBookings":/, '"initialSetlists":[],"initialBookings":')
      .replace('"accessState":"manage"', '"accessState":"unavailable"')
      .replace('"loadError":null', '"loadError":"Fixture: the latest setlist read is unavailable."')
    });
  });
  await page.getByLabel(`Edit song ${song.title}`).click();
  await page.getByLabel(`Duration for ${song.title}`).fill("3:20");
  await page.getByRole("button", { name: "Save song", exact: true }).click();
  await expect(page.getByRole("button", { name: "Retry workspace", exact: true })).toBeEnabled();
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("Keep me through an unavailable workspace");
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toBeDisabled();
  await expect(page.getByText(/last loaded view/i)).toBeVisible();
  recoveringWorkspace = true;
  await page.getByRole("button", { name: "Retry workspace", exact: true }).click();
  await expect.poll(() => recoveredResponses).toBe(1);
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toBeEnabled();
  await expect(builder.getByLabel(`Notes for setlist ${setName}`)).toHaveValue("Keep me through an unavailable workspace");
  await expect(builder.getByRole("button", { name: "Save running order" })).toBeEnabled();
  await expect(page.getByText(/last loaded view/i)).toBeHidden();
  expect(injectedFailures).toBe(1);
  await page.unroute("**/operations?**");
  expect(setlistWriteAttempts, "Retrying the workspace must not save an unfinished setlist").toBe(0);
  const unchanged = (await artistApi<Array<{ id: string; notes: string | null }>>(page, artistId, "/setlists")).find((row) => row.id === setlist.id);
  expect(unchanged?.notes).toBeNull();
});

test("catalog preview and explicit apply stay pinned to the music workspace band", async ({ page }) => {
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  await page.goto("/operations?tab=music");
  await page.getByLabel("Show Night JSON").fill(JSON.stringify({
    event: { name: `Fixture pinned show ${Date.now().toString(36)}` },
    radDadSet: [{ number: 1, song: "Fixture pinned opener", transition: false, special: false }]
  }));
  const previewRequest = page.waitForRequest((request) => request.url().endsWith("/songs/import") && request.method() === "POST");
  await page.getByRole("button", { name: "Preview import", exact: true }).click();
  const preview = await previewRequest;
  expect(preview.headers()["x-artist-id"]).toBe(artistId);
  expect(preview.postDataJSON().dryRun).toBe(true);
  await expect(page.getByRole("button", { name: "Apply import", exact: true })).toBeEnabled();
  await page.getByRole("tab", { name: "Shows", exact: true }).click();
  await page.getByRole("tab", { name: "Music & setlists" }).click();
  const applyRequest = page.waitForRequest((request) => request.url().endsWith("/songs/import") && request.method() === "POST");
  await page.getByRole("button", { name: "Apply import", exact: true }).click();
  const apply = await applyRequest;
  expect(apply.headers()["x-artist-id"]).toBe(artistId);
  expect(apply.postDataJSON().dryRun).toBe(false);
});

test("novice manager intake produces grounded work and Band admin records", async ({ page }) => {
  const suffix = Date.now().toString(36);
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const verifiedProspectCount = await ensureQualifiedProspect(page, artistId);
  await page.goto("/manager");
  const intake = page.getByRole("heading", { name: "Tell Duder what matters to your band" });
  const today = page.getByText("Today", { exact: true });
  await expect(today.or(intake)).toBeVisible();
  if (await intake.isVisible().catch(() => false)) {
    const buildPlan = page.getByRole("button", { name: "Build my 90-day operating plan" });
    await expect(buildPlan).toBeEnabled();
    await page.getByLabel("What kind of band?").selectOption("hybrid");
    await page.getByLabel("Career stage").fill("Local working band");
    await page.getByLabel("Home market").fill("Chicago, IL");
    await page.getByLabel("Genres").fill("rock, soul");
    await page.getByLabel("What would a great next 12 months look like?").fill("Release an EP and book six profitable regional shows.");
    await page.getByLabel("Band member names").fill("Alex\nMorgan");
    await page.getByLabel("Constraints").fill("Weeknight work schedules");
    await buildPlan.click();
  }
  await expect(today).toBeVisible();
  const briefPriorities = page.getByTestId("manager-brief-priorities");
  const briefReview = page.getByTestId("manager-brief-review");
  await expect(briefPriorities.getByText("Weekly operating brief", { exact: true })).toBeVisible();
  await expect(briefReview.getByRole("heading", { name: "Work connected to the operating plan" })).toBeVisible();
  await expect(briefReview.getByRole("heading", { name: "Decisions needed" })).toBeVisible();
  await expect(briefReview.getByRole("heading", { name: "Waiting on" })).toBeVisible();
  await expect(briefReview.getByRole("heading", { name: "Risks and opportunities" })).toBeVisible();
  await briefPriorities.getByRole("button", { name: "daily" }).click();
  await expect(briefPriorities.getByText("Daily operating brief", { exact: true })).toBeVisible();
  await briefPriorities.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByText("Daily manager brief refreshed.", { exact: true })).toBeVisible();
  await briefPriorities.getByRole("button", { name: "weekly" }).click();
  await expect(briefPriorities.getByText("Weekly operating brief", { exact: true })).toBeVisible();
  await expect(page.getByTestId("manager-priority-explanation")).toContainText("Ranked first because");
  const cadenceCard = page.getByTestId("manager-cadence");
  await expect(cadenceCard.getByText("On request only", { exact: true })).toBeVisible();
  const providerPolicy = cadenceCard.getByTestId("manager-provider-context-policy");
  await expect(providerPolicy.getByText("Provider context: disabled", { exact: true })).toBeVisible();
  await expect(providerPolicy.getByText(/No Manager snapshot is sent to the model.*Restricted memory never leaves BandDuder/)).toBeVisible();
  await cadenceCard.getByLabel("Prepare Manager briefs on schedule").check();
  await cadenceCard.getByLabel("Manager schedule timezone").fill("America/Chicago");
  await cadenceCard.getByLabel("Manager schedule hour").selectOption("9");
  await cadenceCard.getByLabel("Manager schedule audience").selectOption("owners");
  await cadenceCard.getByRole("button", { name: "Save cadence" }).click();
  await expect(cadenceCard.getByText("Manager cadence saved.", { exact: true })).toBeVisible();
  await expect(cadenceCard.getByText(/Mondays after 9:00 AM in America\/Chicago/)).toBeVisible();
  const planCard = page.getByRole("heading", { name: "90-day plan" }).locator("xpath=ancestor::div[contains(@class,'shadow-')][1]");
  await expect(planCard).toBeVisible();
  await expect(page.getByText(/\d+\/100 · At risk/i)).toBeVisible();
  await expect(planCard.getByText("Grow dependable show revenue", { exact: true })).toHaveCount(1);
  await expect(planCard.getByText("Complete the next release cycle", { exact: true })).toHaveCount(1);
  const liveGoalCard = planCard.getByText("Grow dependable show revenue", { exact: true }).locator("xpath=ancestor::div[contains(@class,'rounded-lg') and contains(@class,'border')][1]");
  await expect(liveGoalCard.getByLabel("Progress source")).toHaveValue("qualified_prospects");
  const liveGoalMeasurement = liveGoalCard.getByLabel("Progress source").locator("xpath=ancestor::div[@data-testid][1]");
  await expect(liveGoalMeasurement.getByText(new RegExp(`BandDuder can verify ${verifiedProspectCount}`, "i"))).toBeVisible();
  await liveGoalMeasurement.getByRole("button", { name: `Reconcile to ${verifiedProspectCount}` }).click();
  await expect(
    liveGoalMeasurement.getByText(
      new RegExp(
        `Recorded progress matches ${verifiedProspectCount} current qualified or converted prospect`,
        "i"
      )
    )
  ).toBeVisible();
  await expect(page.getByText("Finish the booking profile and define what a good-fit show means", { exact: true }).first()).toBeVisible();
  const context = page.getByTestId("manager-context");
  await expect(context.getByText(/45\/100 · Thin/i)).toBeVisible();
  await context.getByRole("button", { name: "Edit context" }).click();
  const alexContext = context.getByLabel("Responsibilities for Alex").locator("xpath=ancestor::div[contains(@class,'grid')][1]");
  await context.getByLabel("Responsibilities for Alex").fill("bandleader, booking");
  await context.getByLabel("Instruments for Alex").fill("vocals, guitar");
  const alexSaved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes("/manager/members/") && response.ok());
  const alexContextRefreshed = page.waitForResponse((response) => response.request().method() === "GET" && response.url().includes("/manager/context-health") && response.ok());
  await alexContext.getByRole("button", { name: "Save" }).click();
  await Promise.all([alexSaved, alexContextRefreshed]);
  await expect(context.getByLabel("Responsibilities for Alex")).toHaveValue("bandleader, booking");
  await expect(context.getByLabel("Instruments for Alex")).toHaveValue("vocals, guitar");
  const morganContext = context.getByLabel("Responsibilities for Morgan").locator("xpath=ancestor::div[contains(@class,'grid')][1]");
  await context.getByLabel("Responsibilities for Morgan").fill("production, finances");
  await context.getByLabel("Instruments for Morgan").fill("drums");
  const morganSaved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes("/manager/members/") && response.ok());
  const morganContextRefreshed = page.waitForResponse((response) => response.request().method() === "GET" && response.url().includes("/manager/context-health") && response.ok());
  await morganContext.getByRole("button", { name: "Save" }).click();
  await Promise.all([morganSaved, morganContextRefreshed]);
  await expect(context.getByLabel("Responsibilities for Morgan")).toHaveValue("production, finances");
  await expect(context.getByLabel("Instruments for Morgan")).toHaveValue("drums");
  await context.getByLabel("Current revenue sources (one per line)").fill("Private events\nTicketed shows");
  await context.getByLabel("Usable assets (one per line)").fill("Finished EP masters\nLive performance video");
  await context.getByRole("spinbutton").fill("500");
  await context.getByLabel("Business or payment name").fill("E2E Band LLC");
  const profileSaved = page.waitForResponse((response) => response.request().method() === "PUT" && response.url().includes("/manager/profile") && response.ok());
  const profileContextRefreshed = page.waitForResponse((response) => response.request().method() === "GET" && response.url().includes("/manager/context-health") && response.ok());
  await context.getByRole("button", { name: "Save operating profile" }).click();
  await Promise.all([profileSaved, profileContextRefreshed]);
  await expect(context.getByText(/75\/100 · Usable/i)).toBeVisible();
  await page.getByRole("button", { name: "Fill missing steps" }).click();
  await expect(planCard.getByText("Grow dependable show revenue", { exact: true })).toHaveCount(1);
});

test("manager conversations retain context and guide team ownership", async ({ page }) => {
  await ensureManagerFoundation(page);
  await page.goto("/manager");
  const newConversation = page.getByRole("button", { name: "New", exact: true });
  if (await newConversation.isVisible().catch(() => false)) await newConversation.click();
  const managerMessage = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");
  const evidenceCard = page.getByTestId("manager-evidence-health");
  await expect(evidenceCard.getByRole("heading", { name: "What the Manager can trust right now" })).toBeVisible();
  await expect(evidenceCard).toContainText("Deals and money");
  await expect(evidenceCard).toContainText("Missing");
  await managerMessage.fill("How sure are you, and what records are missing?");
  await page.getByRole("button", { name: "Send message" }).click();
  const evidenceReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: "operating coverage" }).last();
  await expect(evidenceReply).toContainText(/not a rating of the band/i);
  await expect(evidenceReply).toContainText(/Check these first:/i);
  const conversationHistory = page.getByLabel("Manager conversation history");
  await expect(conversationHistory).toBeVisible();
  const firstConversationId = await conversationHistory.inputValue();
  await page.getByRole("button", { name: "New", exact: true }).click();
  await expect(conversationHistory).toHaveValue("__new__");
  await managerMessage.fill("What needs my attention today?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(conversationHistory).not.toHaveValue("__new__");
  const secondConversationId = await conversationHistory.inputValue();
  expect(secondConversationId).not.toBe(firstConversationId);
  const conversationMessages = page.getByTestId("manager-conversation-messages");
  await conversationHistory.selectOption(firstConversationId);
  await expect(conversationMessages.getByText("How sure are you, and what records are missing?", { exact: true })).toBeVisible();
  await expect(conversationMessages.getByText("What needs my attention today?", { exact: true })).toHaveCount(0);
  await conversationHistory.selectOption(secondConversationId);
  await expect(conversationMessages.getByText("What needs my attention today?", { exact: true })).toBeVisible();
  await expect(conversationMessages.getByText("How sure are you, and what records are missing?", { exact: true })).toHaveCount(0);
  const checkIns = page.getByTestId("manager-capacity-check-ins");
  await expect(checkIns.getByRole("heading", { name: "Who has room for work right now?" })).toBeVisible();
  await checkIns.getByLabel("Capacity for Alex").selectOption("available");
  const alexCheckInSaved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/members/") && response.url().endsWith("/check-ins") && response.ok());
  await checkIns.getByRole("button", { name: "Save check-in" }).first().click();
  await alexCheckInSaved;
  await expect(page.getByText("Alex's capacity check-in was saved.", { exact: true })).toBeVisible();
  await checkIns.getByLabel("Capacity for Morgan").selectOption("limited");
  const morganCheckInSaved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/members/") && response.url().endsWith("/check-ins") && response.ok());
  await checkIns.getByRole("button", { name: "Save check-in" }).nth(1).click();
  await morganCheckInSaved;
  await expect(page.getByText("Morgan's capacity check-in was saved.", { exact: true })).toBeVisible();
  const teamLoad = page.getByTestId("manager-team-load");
  await expect(teamLoad.getByRole("heading", { name: "Team workload" })).toBeVisible();
  await expect(teamLoad).toContainText(/recorded tasks plus voluntary capacity check-ins/i);
  await expect(teamLoad).toContainText(/available/i);
  await managerMessage.fill("Who should own the unassigned work?");
  await page.getByRole("button", { name: "Send message" }).click();
  const assignmentProposal = page.getByText("Suggested task owner", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(assignmentProposal).toContainText(/role match/i);
  await expect(page.locator("p.whitespace-pre-wrap").filter({ hasText: /current voluntary check-ins/i }).last()).toBeVisible();
  await managerMessage.fill("Why that?");
  await page.getByRole("button", { name: "Send message" }).click();
  const continuityReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: "I recommended" }).last();
  await expect(continuityReply).toContainText(/role match/i);
  await expect(page.getByText("Suggested task owner", { exact: true })).toHaveCount(1);
  await assignmentProposal.getByRole("button", { name: "Assign task" }).click();
  await expectManagerActionReceipt(assignmentProposal, "in_motion");
  const coachingPrompts = page.getByTestId("manager-coaching-prompts");
  await expect(coachingPrompts.getByRole("button", { name: "How does a show settlement work?" })).toBeVisible();
  await coachingPrompts.getByRole("button", { name: "How does a show settlement work?" }).click();
  await expect(managerMessage).toHaveValue("How does a show settlement work?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator("p.whitespace-pre-wrap").filter({ hasText: "A settlement is the post-show money check" })).toContainText(/In BandDuder:/);
});

test("manager feedback and reviewed memory feed the release gate", async ({ page }) => {
  const suffix = Date.now().toString(36);
  await ensureManagerFoundation(page);
  await page.goto("/manager");
  const context = page.getByTestId("manager-context");
  const managerMessage = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");
  const conversationMessages = page.getByTestId("manager-conversation-messages");
  const planCard = page.getByRole("heading", { name: "90-day plan" }).locator("xpath=ancestor::div[contains(@class,'shadow-')][1]");
  await managerMessage.fill("What do you still need to know about our band?");
  await page.getByRole("button", { name: "Send message" }).click();
  const contextQuestionReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: "Context coverage is 75/100" }).last();
  await expect(contextQuestionReply).toContainText(/not the band's quality or potential/i);
  await expect(contextQuestionReply).toContainText(/How far ahead should members respond to shows, rehearsals, and travel/i);
  await managerMessage.fill("Members should respond within 48 hours and protect two weekends each month.");
  await page.getByRole("button", { name: "Send message" }).click();
  const contextProposal = page.getByText("Suggested band context", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(contextProposal).toContainText(/availability expectations: Members should respond within 48 hours/i);
  const contextSaved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/recommendations/") && response.url().endsWith("/accept") && response.ok());
  await contextProposal.getByRole("button", { name: "Save context" }).click();
  await contextSaved;
  await expectManagerActionReceipt(contextProposal, "completed");
  await expect(context.getByText(/82\/100 · Strong/i)).toBeVisible();
  await managerMessage.fill("Explain our next priority in plain language.");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Explain our next priority in plain language.", { exact: true })).toBeVisible();
  const plainLanguageReply = conversationMessages
    .getByText("Explain our next priority in plain language.", { exact: true })
    .last()
    .locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]/following-sibling::div[1]");
  await expect(plainLanguageReply).toBeVisible();
  await managerMessage.fill("That answer was helpful because it explained the next step.");
  const naturalFeedbackSaved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/manager/chat") && response.ok());
  await page.getByRole("button", { name: "Send message" }).click();
  await naturalFeedbackSaved;
  await expect(page.locator("p.whitespace-pre-wrap").filter({ hasText: "I marked that answer as helpful" }).last()).toContainText(/does not mark any task or real-world result complete/i);
  await expect(plainLanguageReply.getByText("Saved", { exact: true })).toBeVisible();
  await plainLanguageReply.getByRole("button", { name: "Add answer to evals", exact: true }).click();
  await expect(plainLanguageReply.getByText("answer in eval set", { exact: true })).toBeVisible();
  const responseReview = page.getByTestId("manager-response-review");
  await expect(responseReview.getByText("Review a recent Manager answer", { exact: true })).toBeVisible();
  await expect(responseReview).toContainText(/unrated/);
  const reviewedQuestion = await responseReview.getByText(/You asked:/).textContent();
  const reviewSaved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/messages/") && response.url().endsWith("/feedback") && response.ok());
  await responseReview.getByRole("button", { name: "Helpful", exact: true }).click();
  await reviewSaved;
  await expect(responseReview.getByText(/You asked:/)).not.toHaveText(reviewedQuestion ?? "");
  const responseEvalReview = page.getByTestId("manager-response-eval-review");
  await expect(responseEvalReview.getByText("Add reviewed answers to release checks", { exact: true })).toBeVisible();
  await expect(responseEvalReview).toContainText(reviewedQuestion ?? "You asked:");
  const evalPromoted = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/messages/") && response.url().endsWith("/promote-eval") && response.ok());
  await responseEvalReview.getByRole("button", { name: "Add helpful answer to evals" }).click();
  await evalPromoted;
  await expect(responseEvalReview).toContainText("No rated answers are waiting for evaluation review.");
  const recommendationEvalReview = page.getByTestId("manager-recommendation-eval-review");
  await expect(recommendationEvalReview.getByText("Review a Manager outcome", { exact: true })).toBeVisible();
  await expect(recommendationEvalReview).toContainText(/Save availability expectations|Assign .* to Alex/i);
  const reviewedRecommendationTitle = await recommendationEvalReview.locator("p.font-semibold").textContent();
  const recommendationPromoted = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/recommendations/") && response.url().endsWith("/promote-eval") && response.ok());
  await recommendationEvalReview.getByRole("button", { name: "Keep as useful" }).click();
  await recommendationPromoted;
  if (reviewedRecommendationTitle) await expect(recommendationEvalReview).not.toContainText(reviewedRecommendationTitle);
  await expect(page.getByText("Advice reviewed", { exact: true }).locator("xpath=following-sibling::dd")).toHaveText("1");
  const dismissedTaskTitle = `Skip this E2E task ${suffix}`;
  await managerMessage.fill(`Add a task to ${dismissedTaskTitle}`);
  await page.getByRole("button", { name: "Send message" }).click();
  const dismissedProposal = page.getByText("Suggested shared task", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(dismissedProposal).toContainText(dismissedTaskTitle);
  const dismissed = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/recommendations/") && response.url().endsWith("/dismiss") && response.ok());
  await dismissedProposal.getByRole("button", { name: "Not useful" }).click();
  await dismissed;
  await expect(dismissedProposal.getByText("Dismissed", { exact: true })).toBeVisible();
  await expect(dismissedProposal.getByTestId("manager-action-outcome")).toHaveAttribute("data-tone", "neutral");
  const dismissedEvalPromoted = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/recommendations/") && response.url().endsWith("/promote-eval") && response.ok());
  await dismissedProposal.getByRole("button", { name: "Add to eval set" }).click();
  await dismissedEvalPromoted;
  await expect(dismissedProposal.getByText("in eval set", { exact: true })).toBeVisible();
  await managerMessage.fill("Where does our money stand?");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled();
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Where does our money stand?", { exact: true })).toBeVisible();
  const moneyReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: /unpaid invoices?/i }).last().locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]");
  await expect(moneyReply).toBeVisible();
  await moneyReply.getByRole("button", { name: "Needs work", exact: true }).click();
  await moneyReply.getByLabel("What should improve?").selectOption("too_vague");
  await moneyReply.getByLabel("Correction (optional)").fill("Lead with the current balance and one next step.");
  await moneyReply.getByRole("button", { name: "Save feedback" }).click();
  await expect(moneyReply.getByText("Saved", { exact: true })).toBeVisible();
  await managerMessage.fill("Are we on track with the 90-day plan?");
  await page.getByRole("button", { name: "Send message" }).click();
  const planReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: "plan-health score is" });
  await expect(planReply).toBeVisible();
  // The next action depends on current goal evidence, including unreconciled progress.
  await expect(planReply).toContainText(/plan-health score is \d+\/100/);
  await expect(planReply).toContainText("not elapsed-time pace or probability");
  const adaptationProbeTitle = `Review the E2E Manager answer ${suffix}`;
  await managerMessage.fill(`Add a task to ${adaptationProbeTitle}`);
  await page.getByRole("button", { name: "Send message" }).click();
  const adaptedTaskReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: "I can add that to the shared band task board" }).last();
  await expect(adaptedTaskReply).toContainText(/Next: Review the task and add it without a due date/i);
  const releaseGoalCard = planCard.getByText("Complete the next release cycle", { exact: true }).locator("xpath=ancestor::div[contains(@class,'rounded-lg') and contains(@class,'border')][1]");
  const targetDirection = releaseGoalCard.getByLabel("Target means");
  await targetDirection.selectOption("at_most");
  await expect(page.getByText("Goal target meaning updated. Manager advice now uses this direction everywhere.", { exact: true })).toBeVisible();
  await expect(page.getByText(/final result is not known before the deadline/i).first()).toBeVisible();
  await managerMessage.fill("Are we on track with Complete the next release cycle?");
  await page.getByRole("button", { name: "Send message" }).click();
  const targetReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: "not elapsed-time pace or probability" }).last();
  await expect(targetReply).toContainText(/final result is not known before the deadline/i);
  await managerMessage.fill("Remember that Morgan handles production advances");
  await page.getByRole("button", { name: "Send message" }).click();
  const memoryProposal = page.getByText("Suggested band memory", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(memoryProposal.getByTestId("manager-memory-preview")).toHaveText("Morgan handles production advances");
  await memoryProposal.getByRole("button", { name: "Remember this" }).click();
  await expectManagerActionReceipt(memoryProposal, "completed");
  await page.reload();
  await expect(page.getByText(/plan-health score is/i).last()).toBeVisible();
  await expect(page.getByRole("heading", { name: "What your manager remembers" })).toBeVisible();
  await expect(page.getByText("Morgan handles production advances", { exact: true }).last()).toBeVisible();
  await expect(page.getByTestId("manager-knowledge-health")).toContainText(/healthy/i);
  await expect(page.getByText("Profile source", { exact: true }).first()).toBeVisible();
  const correctAmbition = page.getByRole("button", { name: "Correct Twelve month ambition" });
  if (await correctAmbition.isVisible().catch(() => false)) {
    const correctedAmbition = `Release an EP before the regional run ${suffix}`;
    await correctAmbition.click();
    await page.getByLabel("Correct Twelve month ambition").fill(correctedAmbition);
    await page.getByRole("button", { name: "Save Twelve month ambition" }).click();
    await expect(page.getByText(correctedAmbition, { exact: true })).toBeVisible();
  }
  const updateProgress = page.getByRole("button", { name: "Update progress" }).first();
  if (await updateProgress.isVisible().catch(() => false)) {
    await updateProgress.click();
    await page.getByLabel("Current value").fill("1");
    await page.getByLabel("What changed? (optional)").fill(`E2E progress ${suffix}`);
    await page.getByRole("button", { name: "Record", exact: true }).click();
    await expect(page.getByText(/plan-health score|active goal|needs attention|on track/i).first()).toBeVisible();
  }
  const runChecks = page.getByRole("button", { name: "Run checks" });
  if (await runChecks.isVisible().catch(() => false)) {
    await runChecks.click();
    await expect(page.getByText("manager_os_v33", { exact: true })).toBeVisible();
    await expect(page.getByText("passed", { exact: true })).toBeVisible();
  }

});

test("manager decisions and dependencies stay connected to the operating plan", async ({ page }) => {
  const suffix = Date.now().toString(36);
  await ensureManagerFoundation(page);
  await page.goto("/manager");
  const managerMessage = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");

  const decisionTitle = `Choose E2E market ${suffix}`;
  await managerMessage.fill("Should we book Milwaukee or Detroit?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Suggested open decision", { exact: true })).toBeVisible();
  await expect(page.getByText(/tradeoffs are still unknown/i)).toBeVisible();
  await page.getByRole("button", { name: "Add decision draft" }).click();
  const draftCard = page.getByRole("heading", { name: "Should we book Milwaukee or Detroit" }).locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(draftCard.getByText("needs framing", { exact: true })).toBeVisible();
  await draftCard.getByLabel("Decision framing title").fill(decisionTitle);
  await draftCard.getByLabel("Decision framing context").fill("The band has one open travel weekend.");
  await draftCard.getByLabel("Framing option 1", { exact: true }).fill("Milwaukee");
  await draftCard.getByLabel("Framing option 1 tradeoff").fill("Lower travel cost and a smaller venue list.");
  await draftCard.getByLabel("Framing option 2", { exact: true }).fill("Detroit");
  await draftCard.getByLabel("Framing option 2 tradeoff").fill("Higher travel cost and a stronger genre fit.");
  await draftCard.getByRole("button", { name: "Save framing" }).click();
  const decisionCard = page.getByRole("heading", { name: decisionTitle }).locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(decisionCard).toBeVisible();
  await decisionCard.getByRole("radio", { name: /Milwaukee/ }).check();
  await decisionCard.getByLabel("Why this choice?").fill("It fits the lineup's work schedules.");
  await decisionCard.getByLabel("What result do you expect?").fill("Draw 75 people and earn a return invitation.");
  await decisionCard.getByLabel("Check the result on").fill("2026-07-01");
  await decisionCard.getByRole("button", { name: "Record the choice" }).click();
  await expect(decisionCard.getByText("review due", { exact: true })).toBeVisible();
  await decisionCard.getByRole("button", { name: "Review the result" }).click();
  await decisionCard.getByLabel("What was the result?").selectOption("mixed");
  await decisionCard.getByLabel("What actually happened, and what should the band carry forward?").fill("Attendance reached 80, but the return invitation is still unknown.");
  await decisionCard.getByRole("button", { name: "Save the lesson" }).click();
  await expect(page.getByText("Recently reviewed", { exact: true })).toBeVisible();
  await expect(page.getByText("Attendance reached 80, but the return invitation is still unknown.", { exact: false })).toBeVisible();
  await managerMessage.fill("What did we learn from that decision?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator("p.whitespace-pre-wrap").filter({ hasText: "recorded result is mixed" })).toContainText("Attendance reached 80");

  await page.goto("/tasks");
  const downstreamTaskTitle = "Choose one target market and qualify real prospects";
  const prerequisiteTaskTitle = "Finish the booking profile and define what a good-fit show means";
  await page.getByLabel(`Prerequisite for ${downstreamTaskTitle}`).selectOption({ label: prerequisiteTaskTitle });
  const downstreamTaskRow = page.getByLabel(`Prerequisite for ${downstreamTaskTitle}`).locator("xpath=ancestor::tr");
  await downstreamTaskRow.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("button", { name: `Remove prerequisite ${prerequisiteTaskTitle} from ${downstreamTaskTitle}` })).toBeVisible();
  const firstPlanOwner = page.getByLabel("Owner for Finish the booking profile and define what a good-fit show means");
  const firstPlanTaskRow = firstPlanOwner.locator("xpath=ancestor::tr");
  await firstPlanOwner.selectOption({ label: "Alex" });
  await firstPlanTaskRow.getByLabel("Status for Finish the booking profile and define what a good-fit show means").selectOption("blocked");
  await firstPlanTaskRow.getByLabel("Waiting on for Finish the booking profile and define what a good-fit show means").fill("Bandleader");
  await firstPlanTaskRow.getByLabel("Blocker for Finish the booking profile and define what a good-fit show means").fill("The band has not agreed on the target room size.");
  const deferredDate = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  await firstPlanTaskRow.getByLabel("Due date for Finish the booking profile and define what a good-fit show means").fill(deferredDate);
  const taskSaved = page.waitForResponse((response) => {
    if (response.request().method() !== "PATCH" || !response.ok()) return false;
    return /\/tasks\/[^/]+$/.test(new URL(response.url()).pathname);
  });
  await firstPlanTaskRow.getByRole("button", { name: "Save" }).click();
  await taskSaved;
  // The Blocked heading is server data. It shows up only after the save refreshes the page.
  // The owner select already says Alex from local state, so that check waits until the heading does.
  await expect(page.getByRole("heading", { name: "Blocked", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("Owner for Finish the booking profile and define what a good-fit show means").locator("option:checked")).toHaveText("Alex");
  await expect(page.getByLabel("Blocker for Finish the booking profile and define what a good-fit show means")).toHaveValue("The band has not agreed on the target room size.");

  await page.goto("/manager");
  const goalPath = page.getByTestId("manager-goal-path");
  await expect(goalPath.getByRole("heading", { name: "Goals connected to real work" })).toBeVisible();
  await expect(goalPath).toContainText(/linked goal task|ready prerequisite|next:/i);
  const workSequence = page.getByTestId("manager-work-sequence");
  await expect(workSequence.getByRole("heading", { name: "What can move now" })).toBeVisible();
  await expect(workSequence).toContainText(downstreamTaskTitle);
  await expect(workSequence).toContainText(/waiting for.*Finish the booking profile/i);
  const followThrough = page.getByTestId("manager-commitments");
  await expect(followThrough.getByText(/open commitment.*intervention now/i)).toBeVisible();
  await expect(followThrough.getByText("The band has not agreed on the target room size.", { exact: false }).first()).toBeVisible();
  const blockedQuestion = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");
  await blockedQuestion.fill("What is blocked or slipping?");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator("p.whitespace-pre-wrap").filter({ hasText: "target room size" })).toContainText("Bandleader");
  await blockedQuestion.fill("What can we do now, and what is waiting on another task?");
  await page.getByRole("button", { name: "Send message" }).click();
  const sequenceReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: "Ready now:" }).last();
  await expect(sequenceReply).toContainText("Waiting:");
  await expect(sequenceReply).toContainText(downstreamTaskTitle);
  await blockedQuestion.fill("What is the next move for our goal?");
  await page.getByRole("button", { name: "Send message" }).click();
  const goalPathReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: /goal path|active goal path/i }).last();
  await expect(goalPathReply).toContainText(/does not estimate effort, conversion, duration, or private capacity/i);
});

test("manager-created gigs become practical day-of workspaces", async ({ page }) => {
  const suffix = Date.now().toString(36);
  await ensureManagerFoundation(page);
  await page.goto("/manager");
  const blockedQuestion = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");
  const eventTitle = `E2E rehearsal ${suffix}`;
  // Advance checklist includes a 30-day task. A hardcoded 2026-09-15 show made
  // that task overdue after 2026-08-16 and broke Quality e2e.
  const { chatDate, eventStart } = futureChicagoShow(45);
  await blockedQuestion.fill(`Record a confirmed gig called "${eventTitle}" on ${chatDate} at 7:00 PM at "E2E Working Room"`);
  await page.getByRole("button", { name: "Send message" }).click();
  const eventProposal = page.getByText("Suggested band event", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(eventProposal).toContainText(`Event: ${eventTitle}`);
  await expect(eventProposal).toContainText("Status: confirmed");
  await expect(eventProposal).toContainText("2 active members will start as unknown");
  await expect(eventProposal).toContainText("does not contact anyone or add an external calendar event");
  const eventCreated = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/recommendations/") && response.url().endsWith("/accept") && response.ok());
  await eventProposal.getByRole("button", { name: "Create event" }).click();
  await eventCreated;
  await expectManagerActionReceipt(eventProposal, "in_motion");
  await expect(page.getByText("Event and availability list created.", { exact: true })).toBeVisible();
  await blockedQuestion.fill(`Mark Morgan available for "${eventTitle}"`);
  await page.getByRole("button", { name: "Send message" }).click();
  const availabilityProposal = page.getByText("Suggested availability update", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(availabilityProposal).toContainText(`Event: ${eventTitle}`);
  await expect(availabilityProposal).toContainText("Member: Morgan");
  await expect(availabilityProposal).toContainText("Unknown → Available");
  await expect(availabilityProposal).toContainText("does not notify the member or save a private explanation");
  const availabilityUpdated = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/recommendations/") && response.url().endsWith("/accept") && response.ok());
  await availabilityProposal.getByRole("button", { name: "Update availability" }).click();
  await availabilityUpdated;
  await expectManagerActionReceipt(availabilityProposal, "in_motion");
  await expect(page.getByText("Member availability updated.", { exact: true })).toBeVisible();

  await page.goto("/operations");
  const localTime = (date: Date) => dateTimeLocalInZone(date, "America/Chicago");
  const localEventStart = localTime(eventStart);
  const eventCard = operationsEventCard(page, eventTitle);
  const eventCardTitle = eventCard.locator(":scope > div.flex.items-start p.font-medium");
  const eventCardMeta = eventCard.locator("p.text-xs.capitalize");
  await expect(page.getByTestId("ops-show-control")).toContainText(eventTitle);
  await expect(eventCardTitle).toHaveText(eventTitle);
  await expect(eventCard.getByText(/not show-ready yet/i)).toBeVisible();
  await expect(eventCard.getByText(/confidence/i).first()).toBeVisible();
  await eventCard.getByRole("button", { name: "Generate advance checklist" }).click();
  await expect(page.getByRole("button", { name: "Generate advance checklist" })).toHaveCount(0);
  await eventCard.getByText("Manage readiness details", { exact: true }).click();
  await page.getByLabel(`Availability for Alex at E2E rehearsal ${suffix}`).selectOption("available");
  await expect(page.getByLabel(`Availability for Alex at E2E rehearsal ${suffix}`)).toHaveValue("available");
  await expect(page.getByLabel(`Availability for Morgan at E2E rehearsal ${suffix}`)).toHaveValue("available");
  await page.getByLabel(`Location name for E2E rehearsal ${suffix}`).fill("E2E Working Room");
  await page.getByLabel(`Load-in for E2E rehearsal ${suffix}`).fill(localTime(new Date(eventStart.getTime() - 3 * 3600000)));
  await page.getByLabel(`Soundcheck for E2E rehearsal ${suffix}`).fill(localTime(new Date(eventStart.getTime() - 2 * 3600000)));
  await page.getByLabel(`Doors for E2E rehearsal ${suffix}`).fill(localTime(new Date(eventStart.getTime() - 1 * 3600000)));
  await page.getByLabel(`Set time for E2E rehearsal ${suffix}`).fill(localEventStart);
  await page.getByLabel(`Curfew for E2E rehearsal ${suffix}`).fill(localTime(new Date(eventStart.getTime() + 2 * 3600000)));
  await page.getByLabel(`Guarantee for E2E rehearsal ${suffix}`).fill("500");
  await page.getByLabel(`Deposit for E2E rehearsal ${suffix}`).fill("100");
  await page.getByLabel(`Production notes for E2E rehearsal ${suffix}`).fill("House PA, four vocal microphones, and shared backline.");
  await eventCard.getByRole("button", { name: "Save event details" }).click();
  await expect(page.getByTestId("ops-show-control")).toContainText("E2E Working Room");
  await expect(eventCardMeta).toContainText("E2E Working Room");
  await expect(eventCard.getByText("Availability: 2/2 active members available", { exact: true })).toBeVisible();
  await expect(eventCard.getByText("20/20", { exact: true })).toBeVisible();
  await eventCard.getByRole("link", { name: "Open day-of view" }).click();
  await expect(page.getByRole("heading", { name: "Run of show" })).toBeVisible();
  await expect(page.getByText(/Next checkpoint: Load-in/i)).toBeVisible();
  await page.getByRole("button", { name: "Add checkpoint" }).click();
  await page.getByLabel("Checkpoint title").fill(`Band meal ${suffix}`);
  await page.getByLabel("Location (optional)").fill("Green room");
  await page.getByLabel("Checkpoint starts").fill(localTime(new Date(eventStart.getTime() - 2.5 * 3600000)));
  await page.getByLabel("Checkpoint ends (optional)").fill(localTime(new Date(eventStart.getTime() - 2.25 * 3600000)));
  await page.getByLabel("Checkpoint notes (optional)").fill("Confirm dietary order with the venue.");
  await page.getByRole("button", { name: "Save checkpoint" }).click();
  const checkpointEditor = page.getByTestId("run-of-show-editor");
  await expect(checkpointEditor.getByText(`Band meal ${suffix}`, { exact: true })).toBeVisible();
  await checkpointEditor.getByRole("button", { name: `Edit Band meal ${suffix}` }).click();
  await checkpointEditor.getByLabel(`Location for Band meal ${suffix}`).fill("Artist lounge");
  await checkpointEditor.getByRole("button", { name: "Save changes" }).click();
  await expect(checkpointEditor.getByText(/Artist lounge/)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("run-of-show-editor").getByText(`Band meal ${suffix}`, { exact: true })).toBeVisible();
  await expect(page.getByTestId("run-of-show-editor").getByText(/Artist lounge/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Lineup and assignments" })).toBeVisible();
  await expect(page.getByText("8 open · 0 overdue", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).first().click();
  await expect(page.getByText("7 open · 0 overdue", { exact: true })).toBeVisible();

  await page.goto("/manager");
  const showQuestion = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");
  await showQuestion.fill("Are we ready for our next show?");
  await page.getByRole("button", { name: "Send message" }).click();
  const liveCalendarAnswer = page.getByTestId("manager-conversation-messages").locator("p.whitespace-pre-wrap").filter({ hasText: "Here is the live calendar I would manage first:" });
  await expect(liveCalendarAnswer).toContainText(`E2E rehearsal ${suffix}`);
  await expect(liveCalendarAnswer).toContainText(/\d+\/100/);
});

test("manager-created release projects stay grounded in operations", async ({ page }) => {
  const suffix = Date.now().toString(36);
  await ensureManagerFoundation(page);
  await page.goto("/manager");
  const showQuestion = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");
  const projectDue = new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);
  await showQuestion.fill(`Create a release project called "E2E release ${suffix}" due ${projectDue}`);
  await page.getByRole("button", { name: "Send message" }).click();
  const projectProposal = page.getByText("Suggested band project", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(projectProposal).toContainText(`Project: E2E release ${suffix}`);
  await expect(projectProposal).toContainText("Milestones (6)");
  const projectCreated = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/recommendations/") && response.url().endsWith("/accept") && response.ok());
  await projectProposal.getByRole("button", { name: "Create project and plan" }).click();
  await projectCreated;
  await expectManagerActionReceipt(projectProposal, "in_motion");
  await expect(page.getByText("Project and milestone plan created.", { exact: true })).toBeVisible();

  await page.goto("/operations");
  await page.getByRole("tab", { name: "Music & setlists" }).click();
  await page.getByPlaceholder("Song title").fill(`E2E song ${suffix}`);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator('[data-testid^="song-"]').filter({ hasText: `E2E song ${suffix}` })).toBeVisible();
  await page.getByRole("tab", { name: "Projects" }).click();
  await expect(page.getByText(`E2E release ${suffix}`, { exact: true })).toBeVisible();
  const openProject = page.getByRole("link", { name: "Open project" });
  await openProject.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await openProject.click();
  await expect(page.getByRole("heading", { name: "Milestone plan", exact: true })).toBeVisible();
  await expect(page.getByText(/0\/6 milestones complete/)).toBeVisible();
  const firstReleaseMilestone = "Lock the release goal, audience, and story";
  await page.getByLabel(`Owner for project milestone ${firstReleaseMilestone}`).selectOption({ label: "Alex" });
  await page.getByLabel(`Status for project milestone ${firstReleaseMilestone}`).selectOption("done");
  await expect(page.getByText(/1\/6 milestones complete/)).toBeVisible();
  await page.getByLabel("Project budget").fill("750");
  await page.getByLabel("Project success metrics").fill("100 first-week saves\n25 mailing-list signups");
  await page.getByLabel("Project description").fill("Release the finished EP with a focused regional campaign.");
  await page.getByRole("button", { name: "Save project facts" }).click();
  await page.getByLabel("Asset label").fill("Working folder");
  await page.getByLabel("Asset URL").fill("https://example.test/e2e-release");
  await page.getByRole("button", { name: "Add asset" }).click();
  await expect(page.getByRole("link", { name: "Working folder" })).toBeVisible();

  await page.goto("/manager");
  const releaseQuestion = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");
  await releaseQuestion.fill("How is our release project going?");
  await page.getByRole("button", { name: "Send message" }).click();
  const projectAnswer = page.getByTestId("manager-conversation-messages").locator("p.whitespace-pre-wrap").filter({ hasText: "Here is the recorded project picture:" });
  await expect(projectAnswer).toContainText(`E2E release ${suffix}`);
  await expect(projectAnswer).toContainText(/\d+\/100/);
});

test("show finance records produce grounded outcome answers", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const eventTitle = `E2E finance show ${suffix}`;
  const localTime = (date: Date) => dateTimeLocalInZone(date, "America/Chicago");
  const { artistId } = await ensureManagerFoundation(page);
  const financeEvent = await artistApi<{ id: string }>(page, artistId, "/events", "POST", {
    type: "gig",
    status: "confirmed",
    title: eventTitle,
    startsAt: new Date(Date.now() + 30 * 86400000).toISOString(),
    timezone: "America/Chicago",
    locationName: "E2E Working Room"
  });
  await page.goto("/operations");
  await page.getByRole("tab", { name: "Deals" }).click();
  await page.getByPlaceholder("Show or deal").fill(`E2E offer ${suffix}`);
  await page.getByPlaceholder("Buyer name").fill("E2E Buyer");
  await page.getByPlaceholder("Buyer email").fill(`buyer-${suffix}@example.test`);
  await page.getByPlaceholder("Offer amount (USD)").fill("500");
  await page.getByRole("button", { name: "Record offer" }).click();
  await expect(page.getByText(`E2E offer ${suffix}`, { exact: true }).first()).toBeVisible();

  const currentDeal = page.getByText(`E2E offer ${suffix}`, { exact: true }).first().locator("..").locator("..").locator("..");
  const generateAgreement = currentDeal.getByRole("button", { name: "Generate agreement PDF" });
  if (await generateAgreement.isDisabled()) {
    await page.getByPlaceholder("Template name").fill(`E2E agreement ${suffix}`);
    await page.getByRole("button", { name: "Create reviewed version" }).click();
    await page.getByRole("button", { name: "Activate" }).last().click();
  }
  await generateAgreement.click();
  await expect(currentDeal.getByText(/agreement v1/i)).toBeVisible();

  const invoiceForm = page.getByLabel("Invoice deal").locator("..");
  await page.getByLabel("Invoice deal").selectOption({ label: `E2E offer ${suffix}` });
  await invoiceForm.getByPlaceholder("Invoice number").fill(`E2E-${suffix}`);
  await invoiceForm.getByPlaceholder("Recipient").fill("E2E Buyer");
  await invoiceForm.getByPlaceholder("Amount (USD)").fill("500");
  await invoiceForm.getByRole("button", { name: "Create invoice" }).click();
  await page.getByPlaceholder("Payment").last().fill("100");
  await page.getByRole("button", { name: "Record", exact: true }).last().click();
  await expect(page.getByText("Balance USD 400.00")).toBeVisible();
  await expect(page.getByTestId("deals-next-action")).toContainText("Record a payment for the remaining balance.");

  const expenseForm = page.getByLabel("Expense event or project").locator("..");
  await page.getByLabel("Expense event or project").selectOption({ label: eventTitle });
  await expenseForm.getByPlaceholder("Expense description").fill("Fuel");
  await expenseForm.getByPlaceholder("Amount (USD)").fill("25");
  await expenseForm.getByRole("button", { name: "Record expense" }).click();
  await expect(page.getByText(/^Fuel/).first()).toBeVisible();
  await page.getByLabel("Settlement event").selectOption({ label: eventTitle });
  await page.getByPlaceholder("Gross USD").fill("500");
  await page.getByRole("button", { name: "Create draft settlement" }).click();
  await page.getByRole("button", { name: "Finalize PDF" }).last().click();
  await expect(page.getByText("finalized", { exact: true }).last()).toBeVisible();

  await page.getByRole("tab", { name: "Shows" }).click();
  const completedShow = operationsEventCard(page, eventTitle);
  await completedShow.getByText("Manage readiness details", { exact: true }).click();
  const completedSetAt = new Date(Date.now() - 2 * 3600000);
  await page.getByLabel(`Event start for ${eventTitle}`).fill(localTime(completedSetAt));
  await page.getByLabel(`Load-in for ${eventTitle}`).fill(localTime(new Date(completedSetAt.getTime() - 3 * 3600000)));
  await page.getByLabel(`Soundcheck for ${eventTitle}`).fill(localTime(new Date(completedSetAt.getTime() - 2 * 3600000)));
  await page.getByLabel(`Doors for ${eventTitle}`).fill(localTime(new Date(completedSetAt.getTime() - 3600000)));
  await page.getByLabel(`Set time for ${eventTitle}`).fill(localTime(completedSetAt));
  await page.getByLabel(`Curfew for ${eventTitle}`).fill(localTime(new Date(completedSetAt.getTime() + 3600000)));
  await page.getByLabel(`Status for ${eventTitle}`).selectOption("completed");
  const eventSaved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().endsWith(`/events/${financeEvent.id}`) && response.ok());
  await completedShow.getByRole("button", { name: "Save event details" }).click();
  const savedEvent = await (await eventSaved).json() as { status: string };
  expect(savedEvent).toMatchObject({ status: "completed" });
  await expect(completedShow.locator("span").filter({ hasText: /^completed$/ })).toBeVisible();
  await completedShow.getByLabel(`Attendance for ${eventTitle}`).fill("135");
  await completedShow.getByLabel(`Gross revenue for ${eventTitle}`).fill("500");
  await completedShow.getByLabel(`Post-show notes for ${eventTitle}`).fill("Strong audience response; tighten the changeover next time.");
  await completedShow.getByLabel(`Relationship outcome for ${eventTitle}`).fill("Buyer invited a return pitch.");
  const wrapSaved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/events/${financeEvent.id}/after-show`) && response.ok());
  await completedShow.getByRole("button", { name: "Save after-show facts" }).click();
  const wrapPayload = await (await wrapSaved).json() as { event: { attendance: number | null; grossRevenueMinor: number | null; status: string } };
  expect(wrapPayload.event).toMatchObject({ attendance: 135, grossRevenueMinor: 50_000, status: "completed" });

  await page.goto("/manager");
  const outcomes = page.getByTestId("manager-outcome-review");
  await expect(outcomes.getByRole("heading", { name: "Recent outcomes" })).toBeVisible();
  await expect(outcomes.getByText("135", { exact: true })).toBeVisible();
  await expect(outcomes.getByText(/Finalized net \$475\.00/)).toBeVisible();
  const outcomeQuestion = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");
  await outcomeQuestion.fill(`What is the balance on Invoice E2E-${suffix}?`);
  await page.getByRole("button", { name: "Send message" }).click();
  const invoiceReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: `Invoice E2E-${suffix} is` }).last();
  await expect(invoiceReply).toContainText(/remaining balance is USD 400\.00/);
  await expect(invoiceReply).not.toContainText(/An invoice is a request for payment/);
  await outcomeQuestion.fill("What did we learn from our recent shows?");
  await page.getByRole("button", { name: "Send message" }).click();
  const outcomeReply = page.locator("p.whitespace-pre-wrap").filter({ hasText: "Recorded attendance totals 135" });
  await expect(outcomeReply).toContainText(/finalized net USD 475\.00/);
});

test("manager task proposals remain idempotent, assignable, and reviewable", async ({ page }) => {
  const suffix = Date.now().toString(36);
  await ensureManagerFoundation(page, true);
  await page.goto("/manager");
  const outcomeQuestion = page.getByPlaceholder("Ask about priorities, shows, booking, money, or the band...");
  const capturedTaskTitle = `Confirm the E2E rehearsal debrief ${suffix}`;
  await outcomeQuestion.fill(`Add a task to ${capturedTaskTitle} by 2099-12-31`);
  await page.getByRole("button", { name: "Send message" }).click();
  const capturedTaskProposal = page.getByText("Suggested shared task", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(capturedTaskProposal).toContainText(`Task: ${capturedTaskTitle}`);
  await expect(capturedTaskProposal).toContainText("Due: Dec 31, 2099");
  await expect(capturedTaskProposal).toContainText("Owner: Unassigned");
  await capturedTaskProposal.getByRole("button", { name: "Add task" }).click();
  const acceptedReceipt = await expectManagerActionReceipt(capturedTaskProposal, "in_motion");
  await expect(acceptedReceipt).toContainText(/Linked task ready/i);
  await expect(acceptedReceipt.getByTestId("manager-action-receipt-destination")).toHaveAttribute("href", "/tasks");
  const acceptedWork = page.getByTestId("manager-follow-through-item").filter({ hasText: capturedTaskTitle }).first();
  await expect(acceptedWork).toHaveAttribute("data-state", "in_motion");
  await expect(acceptedWork.getByTestId("manager-follow-through-destination")).toHaveAttribute("href", "/tasks");

  await page.reload();
  const reloadedTaskProposal = page.getByText("Suggested shared task", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(reloadedTaskProposal.getByRole("button", { name: "Add task" })).toHaveCount(0);
  const reloadedReceipt = await expectManagerActionReceipt(reloadedTaskProposal, "in_motion");
  await expect(reloadedReceipt).toContainText(/Linked task ready/i);
  await expect(page.getByTestId("manager-follow-through-item").filter({ hasText: capturedTaskTitle }).first()).toHaveAttribute("data-state", "in_motion");
  await outcomeQuestion.fill(`Create a task: ${capturedTaskTitle}!`);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.locator("p.whitespace-pre-wrap").filter({ hasText: "already open" }).last()).toContainText("will not add a duplicate task");
  await outcomeQuestion.fill(`Assign "${capturedTaskTitle}" to Morgan`);
  await page.getByRole("button", { name: "Send message" }).click();
  const capturedTaskAssignment = page.getByText("Suggested task owner", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(capturedTaskAssignment).toContainText(`Task: ${capturedTaskTitle}`);
  await expect(capturedTaskAssignment).toContainText("Owner: Unassigned → Morgan");
  await expect(capturedTaskAssignment).toContainText("Availability: Limited");
  await capturedTaskAssignment.getByRole("button", { name: "Assign task" }).click();
  await expectManagerActionReceipt(capturedTaskAssignment, "in_motion");
  await outcomeQuestion.fill(`Mark "${capturedTaskTitle}" done`);
  await page.getByRole("button", { name: "Send message" }).click();
  const capturedTaskUpdate = page.getByText("Suggested task update", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-xl')][1]");
  await expect(capturedTaskUpdate).toContainText(`Task: ${capturedTaskTitle}`);
  await expect(capturedTaskUpdate).toContainText("Change: Mark done");
  await capturedTaskUpdate.getByRole("button", { name: "Update task" }).click();
  await expectManagerActionReceipt(capturedTaskUpdate, "completed");
  await page.goto("/tasks");
  const capturedTaskRow = page.getByRole("row", { name: new RegExp(capturedTaskTitle) });
  await expect(capturedTaskRow).toBeVisible();
  await expect(capturedTaskRow.getByLabel(`Due date for ${capturedTaskTitle}`)).toHaveValue("2099-12-31");
  await expect(capturedTaskRow.getByLabel(`Owner for ${capturedTaskTitle}`).locator("option:checked")).toHaveText("Morgan");
  await expect(capturedTaskRow.getByLabel(`Status for ${capturedTaskTitle}`).locator("option:checked")).toHaveText("done");
  await page.goto("/manager");
  await expect(page.getByTestId("manager-follow-through-item").filter({ hasText: capturedTaskTitle }).first()).toHaveAttribute("data-state", "completed");
});

test("confirmed event logistics move through approvals before provider execution", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const eventTitle = `E2E logistics ${suffix}`;
  const eventStart = new Date(Date.now() + 10 * 86400000);
  eventStart.setMinutes(0, 0, 0);
  const eventEnd = new Date(eventStart.getTime() + 3 * 3600000);
  const localTime = (date: Date) => dateTimeLocalInZone(date, "America/Chicago");

  const { artistId } = await ensureManagerFoundation(page);
  await page.goto("/operations");
  const showControl = page.getByTestId("ops-show-control");
  const primaryAction = showControl.getByTestId("ops-show-control-action");
  const recordedPosture = showControl.getByTestId("ops-show-control-posture");
  await expect(showControl).toBeVisible();
  // Shows only navigates. The stage review checks the send boundary before a save.
  await expect(primaryAction.getByRole("heading", { name: "No upcoming shows" })).toBeVisible();
  await expect(primaryAction.getByRole("button", { name: "Add an event", exact: true })).toBeVisible();
  await expect(recordedPosture).toBeEmpty();
  await expect(showControl).not.toContainText(/will not send a pitch|a person still books/i);
  await expect(primaryAction).toBeVisible();
  await expect(primaryAction.getByTestId("ops-show-control-primary")).toHaveCount(1);
  await expect(recordedPosture.locator("a, button")).toHaveCount(0);
  expect(await primaryAction.evaluate((node) => {
    const posture = node.parentElement?.querySelector('[data-testid="ops-show-control-posture"]');
    return Boolean(posture && (node.compareDocumentPosition(posture) & Node.DOCUMENT_POSITION_FOLLOWING));
  })).toBe(true);
  await page.getByLabel("Title", { exact: true }).fill(eventTitle);
  await page.getByLabel("Starts", { exact: true }).fill(localTime(eventStart));
  await page.getByRole("button", { name: "Add event" }).click();

  let eventCard = operationsEventCard(page, eventTitle);
  await expect(eventCard).toBeVisible();
  await expect(eventCard.locator(":scope > div.flex.items-start p.font-medium")).toHaveText(eventTitle);
  await expect(page.getByTestId("ops-show-control")).toContainText(eventTitle);
  await expect(page.getByTestId("ops-show-control-next")).toBeVisible();
  await eventCard.getByText("Manage readiness details", { exact: true }).click();
  await eventCard.getByLabel(`Status for ${eventTitle}`).selectOption("confirmed");
  await eventCard.getByLabel(`Event end for ${eventTitle}`).fill(localTime(eventEnd));
  await eventCard.getByLabel(`Event timezone for ${eventTitle}`).selectOption("America/Chicago");
  await expect(eventCard.getByRole("button", { name: /Prepare .* approval/ })).toHaveCount(0);
  const eventSaved = page.waitForResponse((response) => response.request().method() === "PATCH" && response.url().includes("/events/") && response.ok());
  await eventCard.getByRole("button", { name: "Save event details" }).click();
  await eventSaved;

  eventCard = operationsEventCard(page, eventTitle);
  if ((await eventCard.locator("details").getAttribute("open")) === null) await eventCard.getByText("Manage readiness details", { exact: true }).click();
  const logistics = eventCard.locator('[data-testid^="event-logistics-"]');
  await expect(logistics.getByText("No external Calendar event is linked yet.", { exact: true })).toBeVisible();
  await expect(logistics.getByText("No Drive folder is linked yet.", { exact: true })).toBeVisible();
  const calendarTitle = `Add ${eventTitle} to Google Calendar`;
  const driveTitle = `Create Drive folder for ${eventTitle}`;
  const queue = await artistApi<{ pendingDecision: Array<{ title: string }> }>(page, artistId, "/approvals/work-queue");
  expect(queue.pendingDecision.filter(({ title }) => title === calendarTitle)).toHaveLength(1);
  expect(queue.pendingDecision.some(({ title }) => title === driveTitle)).toBe(false);

  const pendingCard = (title: string) => page
    .getByRole("region", { name: "Needs a decision" })
    .getByRole("article", { name: title });
  const readyCard = (title: string) => page
    .getByRole("region", { name: "Approved - ready to carry out" })
    .getByRole("article", { name: title });
  async function approveAndExecuteLogistics(title: string) {
    const card = pendingCard(title);
    await expect(card.getByRole("link", { name: "Open event" })).toHaveAttribute("href", /\/operations\/events\//);
    const approved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/approve") && response.ok());
    await card.getByRole("button", { name: "Approve" }).click();
    await approved;
    await expect(pendingCard(title)).toHaveCount(0);
    await expect(readyCard(title)).toBeVisible();
    const executed = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/execute") && response.ok());
    await readyCard(title).getByRole("button", { name: "Carry out", exact: true }).click();
    await executed;
    await expect(readyCard(title)).toHaveCount(0);
  }

  // Manager surfaces the existing approval first. Finish the mock Calendar
  // workflow before asking Manager to prepare the remaining Drive approval.
  await page.goto("/approvals");
  await approveAndExecuteLogistics(calendarTitle);
  await page.goto("/manager");
  await page.getByTestId("manager-brief-priorities").getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByText(/manager brief refreshed\./i)).toBeVisible();
  const recommendationTitle = `Prepare ${eventTitle} logistics`;
  const logisticsRecommendation = page.getByText(recommendationTitle, { exact: true }).locator("xpath=ancestor::div[contains(@class,'sm:flex-row')][1]");
  await expect(logisticsRecommendation).toContainText("prepare the Drive folder approval");
  await expect(logisticsRecommendation).toContainText(/Nothing is written to Google until/i);
  const prepared = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/recommendations/") && response.url().endsWith("/accept") && response.ok());
  await logisticsRecommendation.getByRole("button", { name: "Prepare approvals" }).click();
  await prepared;
  await expect(logisticsRecommendation.getByTestId("manager-recommendation-outcome")).toHaveAttribute("data-tone", "warning");
  let logisticsFollowThrough = page.getByTestId("manager-follow-through-item").filter({ hasText: recommendationTitle }).first();
  await expect(logisticsFollowThrough).toHaveAttribute("data-state", "needs_action");
  await expect(logisticsFollowThrough).toHaveAttribute("data-stage", "awaiting_approval");
  await expect(logisticsFollowThrough).toHaveAttribute("data-tone", "warning");

  await page.goto("/approvals");
  await approveAndExecuteLogistics(driveTitle);

  await page.goto("/operations");
  eventCard = operationsEventCard(page, eventTitle);
  await eventCard.getByText("Manage readiness details", { exact: true }).click();
  const completedLogistics = eventCard.locator('[data-testid^="event-logistics-"]');
  await expect(completedLogistics.getByText("simulated", { exact: true })).toHaveCount(2);
  await expect(completedLogistics.getByText(/mock execution for local testing/i)).toBeVisible();
  await expect(completedLogistics.getByText(/Event ID: mock-cal-/)).toBeVisible();
  await expect(completedLogistics.getByRole("link", { name: "Open Drive folder" })).toHaveAttribute("href", /^https:\/\/drive\.mock\/folder\//);
  await expect(completedLogistics.getByRole("button", { name: /Prepare .* approval/ })).toBeVisible();

  await page.goto("/manager");
  logisticsFollowThrough = page.getByTestId("manager-follow-through-item").filter({ hasText: recommendationTitle }).first();
  await expect(logisticsFollowThrough).toHaveAttribute("data-state", "blocked");
  await expect(logisticsFollowThrough).toHaveAttribute("data-stage", "approval_simulated");
  await expect(logisticsFollowThrough).toHaveAttribute("data-tone", "warning");
  await expect(logisticsFollowThrough).toHaveAttribute("data-can-mutate", "true");
  await expect(logisticsFollowThrough).toContainText(/not a real Calendar or Drive result/i);
  page.once("dialog", (dialog) => dialog.accept("Verified that only mock adapters ran; no external result exists."));
  const reconciled = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/manager/recommendations/") && response.url().endsWith("/complete") && response.ok());
  await logisticsFollowThrough.getByRole("button", { name: "Close after review" }).click();
  await reconciled;
  logisticsFollowThrough = page.getByTestId("manager-follow-through-item").filter({ hasText: recommendationTitle }).first();
  await expect(logisticsFollowThrough).toHaveAttribute("data-state", "completed");
  await expect(logisticsFollowThrough).toHaveAttribute("data-stage", "reconciled");
  await expect(logisticsFollowThrough).toHaveAttribute("data-tone", "neutral");
  await expect(logisticsFollowThrough).toContainText(/not evidence that a provider action ran or succeeded/i);
});

test("stale event logistics execution is quarantined, reconciled append-only, and never retried", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const eventTitle = `E2E stale logistics ${suffix}`;
  const eventStart = new Date(Date.now() + 12 * 86400000);
  eventStart.setMinutes(0, 0, 0);
  const eventEnd = new Date(eventStart.getTime() + 3 * 3600000);

  // Its own band: the shared seeded band is reused by many parallel specs, and Home merges
  // Manager Today across every band on the shared dev operator, so asserting against a
  // shared band risks a same-looking item from another band making the dashboard locator
  // below resolve to more than one element.
  const artistId = await createBrowserTestWorkspace(page, "Test Band Stale Logistics");
  const event = await artistApi<{ id: string }>(page, artistId, "/events", "POST", {
    type: "gig",
    status: "confirmed",
    title: eventTitle,
    startsAt: eventStart.toISOString(),
    endsAt: eventEnd.toISOString(),
    timezone: "America/Chicago"
  });
  await artistApi(page, artistId, `/events/${event.id}/prepare-logistics-approvals`, "POST", {});

  const approvalTitle = `Add ${eventTitle} to Google Calendar`;
  const queue = await artistApi<{
    pendingDecision: Array<{ id: string; title: string; revision: number; contentHash: string }>;
  }>(page, artistId, "/approvals/work-queue");
  const calendarApproval = queue.pendingDecision.find((approval) => approval.title === approvalTitle);
  expect(calendarApproval, "Preparing event logistics must create a Calendar approval").toBeTruthy();
  await artistApi(page, artistId, `/approvals/${calendarApproval!.id}/approve`, "POST", reviewApproval(calendarApproval!));

  // Change an authoritative provider-write input after approval. The approved
  // fingerprint is now stale, so execution must fail before the mock/real
  // Calendar adapter is called and the one-shot claim must stay quarantined.
  await artistApi(page, artistId, `/events/${event.id}`, "PATCH", {
    endsAt: new Date(eventEnd.getTime() + 30 * 60000).toISOString()
  });
  const failed = await artistApi<{ status: string; executionAttemptedAt: string | null }>(
    page,
    artistId,
    `/approvals/${calendarApproval!.id}/execute`,
    "POST",
    reviewApproval(calendarApproval!)
  );
  expect(failed.status).toBe("failed");
  expect(failed.executionAttemptedAt).toBeTruthy();

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Approval results to check" })).toBeVisible();
  await expect(page.getByText(/BandDuder will not retry this work automatically/i)).toBeVisible();
  await expect(page.getByRole("link", { name: "Check in Approvals" })).toHaveAttribute("href", "/approvals#needs-reconciliation");
  await expectTodayBand(page, artistId);
  await expect(page.getByTestId("manager-today").getByText("Check 1 approval result")).toBeVisible();

  await page.goto("/approvals");
  await expect(page.getByRole("heading", { name: "Results to check" })).toBeVisible();
  const approvalCard = page.getByRole("article", { name: approvalTitle });
  await expect(approvalCard).toContainText("Did not finish");
  await expect(approvalCard).toContainText("This request cannot run again");
  await expect(approvalCard.getByRole("button", { name: /^Carry out$/ })).toHaveCount(0);
  await expect(approvalCard.getByRole("button", { name: /Preview only|Retry/i })).toHaveCount(0);

  const reconciliationNote =
    "Searched the provider calendar by title and date; no matching event exists.";
  await approvalCard.getByLabel("What did you find?").selectOption("no_external_effect_observed");
  await approvalCard.getByLabel("Where did you check?").fill("Google Calendar event search");
  await approvalCard.getByLabel("Review note").fill(reconciliationNote);
  const reconciliationRecorded = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith(`/approvals/${calendarApproval!.id}/reconciliations`) &&
      response.ok()
  );
  await approvalCard.getByRole("button", { name: "Save what you found" }).click();
  await reconciliationRecorded;

  const needsReconciliation = page.getByRole("region", { name: "Results to check" });
  await expect(needsReconciliation.getByRole("article", { name: approvalTitle })).toHaveCount(0);
  const reconciledChecks = page.getByRole("region", { name: "Checked results" });
  await expect(reconciledChecks).toBeVisible();
  let reconciledCard = reconciledChecks.getByRole("article", { name: approvalTitle });
  await expect(reconciledCard).toContainText("Nothing was created");
  await expect(reconciledCard.getByRole("region", { name: "Append-only reconciliation history" })).toContainText("append-only · 1");
  await expect(reconciledCard).toContainText(reconciliationNote);
  await expect(reconciledCard).toContainText("Google Calendar event search");
  await expect(reconciledCard.getByRole("button", { name: /^Carry out$/ })).toHaveCount(0);
  await expect(reconciledCard.getByRole("button", { name: /Preview only|Retry|Save what you found/i })).toHaveCount(0);

  await page.reload();
  reconciledCard = page.getByRole("region", { name: "Checked results" }).getByRole("article", { name: approvalTitle });
  await expect(reconciledCard).toContainText("Nothing was created");
  await expect(reconciledCard).toContainText(reconciliationNote);
  await expect(reconciledCard.getByRole("button", { name: /Carry out|Preview only|Retry|Save what you found/i })).toHaveCount(0);

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Approval results to check" })).toHaveCount(0);
  await expectTodayBand(page, artistId);
  await expect(page.getByTestId("manager-today").getByText("Check 1 approval result")).toHaveCount(0);

  const reconciledQueue = await artistApi<{
    needsReconciliation: Array<{ id: string }>;
    reconciled: Array<{ id: string; lifecycleStage: string }>;
  }>(page, artistId, "/approvals/work-queue");
  expect(reconciledQueue.needsReconciliation.some((approval) => approval.id === calendarApproval!.id)).toBe(false);
  expect(
    reconciledQueue.reconciled.some(
      (approval) =>
        approval.id === calendarApproval!.id &&
        approval.lifecycleStage === "reconciled_no_external_effect"
    )
  ).toBe(true);

  await page.goto("/operations");
  const eventCard = operationsEventCard(page, eventTitle);
  await expect(eventCard).toBeVisible();
  await eventCard.getByText("Manage readiness details", { exact: true }).click();
  const logistics = eventCard.locator(`[data-testid="event-logistics-${event.id}"]`);
  await expect(logistics.getByText("no external effect found", { exact: true })).toBeVisible();
  await expect(logistics.getByRole("status")).toContainText(/separate new approval can be prepared safely/i);
  await expect(logistics.getByRole("button", { name: /Retry|Execute/i })).toHaveCount(0);
  await expect(
    logistics.getByRole("button", {
      name: /Prepare (?:Drive and )?Calendar approval/
    })
  ).toBeVisible();
});

async function immediateSendFlow(page: Page, oneTap: boolean) {
  const suffix = Date.now().toString(36);
  const prospectName = `E2E immediate buyer ${suffix}`;
  const campaignName = `E2E immediate campaign ${suffix}`;
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);

  await artistApi(page, artistId, "/booking-profile", "PUT", {
    homeCity: "Chicago",
    homeRegion: "IL",
    homeCountry: "US",
    genres: ["rock"],
    targetCapacityMin: 100,
    targetCapacityMax: 500,
    bookingPitch: "A sharp, audience-ready live set."
  });
  const prospect = await artistApi<{ id: string }>(page, artistId, "/booking-prospects", "POST", {
    kind: "venue",
    status: "qualified",
    name: prospectName,
    city: "Chicago"
  });
  await artistApi(page, artistId, `/booking-prospects/${prospect.id}/contact`, "PUT", {
    contact: {
      fullName: "Immediate Buyer",
      email: `immediate-${suffix}@example.test`,
      role: "Talent buyer"
    }
  });
  const campaign = await artistApi<{ id: string }>(page, artistId, "/booking-campaigns", "POST", {
    name: campaignName,
    subjectTemplate: "Booking inquiry — {{artistName}}",
    bodyTemplate: "Hi {{contactName}}, {{bookingPitch}}",
    defaultFollowUpDays: 7,
    deliveryMode: "send_on_execution"
  });
  await artistApi(page, artistId, `/booking-campaigns/${campaign.id}/recipients`, "POST", {
    prospectId: prospect.id
  });
  await artistApi(page, artistId, `/booking-campaigns/${campaign.id}/prepare-approval`, "POST", {});

  await page.goto("/approvals");
  const approvalTitle = `Send 1 pitch email(s) - ${campaignName}`;
  const pendingCard = page
    .getByRole("region", { name: "Needs a decision" })
    .getByRole("article", { name: approvalTitle });
  await expect(pendingCard).toBeVisible();
  const readyCard = page
    .getByRole("region", { name: "Approved - ready to carry out" })
    .getByRole("article", { name: approvalTitle });
  // The card reads as an email: who it goes to, the subject and the message.
  await expect(pendingCard.getByTestId("approval-email-preview")).toContainText(`immediate-${suffix}@example.test`);
  const approved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/approve") && response.ok());
  const executed = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/execute") && response.ok());
  if (oneTap) {
    await expect(pendingCard).toContainText("Sends 1 email to");
    await pendingCard.getByRole("button", { name: "Approve and send", exact: true }).click();
    await approved;
    await executed;
    await expect(pendingCard).toHaveCount(0);
    await expect(page.getByText(`Approved and run: ${approvalTitle}.`)).toBeVisible();
  } else {
    await pendingCard.getByRole("button", { name: "Approve only", exact: true }).click();
    await approved;
    await expect(readyCard).toBeVisible();
    await expect(readyCard.getByText("outbound email send batch", { exact: true })).toBeVisible();
    await readyCard.getByRole("button", { name: "Carry out", exact: true }).click();
    await executed;
  }
  await expect(readyCard).toHaveCount(0);

  await page.goto("/booking-campaigns");
  const campaignCard = page.getByRole("article", { name: campaignName });
  // The browser harness uses the simulated Gmail transport for both approval paths.
  await expect(campaignCard.getByText("Test only", { exact: true })).toBeVisible();
  await expect(campaignCard).toContainText("No email went out from this test");
  await expect(campaignCard.getByText("Sent", { exact: true })).toHaveCount(0);
  await expect(campaignCard.getByRole("button", { name: `Mark ${prospectName} as replied`, exact: true })).toBeVisible();
  await page.goto("/tasks");
  await expect(page.getByRole("rowheader", { name: `Follow up with ${prospectName}`, exact: true })).toBeVisible();
}

test("approved immediate-send campaigns remain executable and create follow-up work", async ({ page }) => {
  await immediateSendFlow(page, false);
});

test("Approve and send runs approve then execute from one tap and creates the same follow-up work", async ({ page }) => {
  await immediateSendFlow(page, true);
});

test("day-of live run advances the assigned set without inventing a song", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const artistId = await createBrowserTestWorkspace(page, "Test Band Live Set");
  const openerTitle = `Live opener ${suffix}`;
  const closerTitle = `Live closer ${suffix}`;
  const eventTitle = `Live run gig ${suffix}`;
  const opener = await artistApi<{ id: string }>(page, artistId, "/songs", "POST", {
    title: openerTitle,
    durationSeconds: 180,
    musicalKey: "G",
    leadVocalist: "Morgan",
    active: true
  });
  const closer = await artistApi<{ id: string }>(page, artistId, "/songs", "POST", {
    title: closerTitle,
    durationSeconds: 240,
    musicalKey: "A",
    leadVocalist: "Alex",
    active: true
  });
  const setlist = await artistApi<{ id: string }>(page, artistId, "/setlists", "POST", {
    name: `Live run set ${suffix}`,
    status: "active",
    items: [
      { songId: opener.id, itemType: "song" },
      { songId: closer.id, itemType: "song" }
    ]
  });
  const liveEvent = await artistApi<{ id: string }>(page, artistId, "/events", "POST", {
    type: "gig",
    status: "confirmed",
    title: eventTitle,
    startsAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    endsAt: new Date(Date.now() + 90 * 60_000).toISOString(),
    timezone: "America/Chicago",
    locationName: "E2E Working Room",
    setlistId: setlist.id,
    currency: "USD"
  });

  await page.goto("/operations");
  const eventCard = operationsEventCard(page, eventTitle);
  await expect(eventCard.locator(":scope > div.flex.items-start p.font-medium")).toHaveText(eventTitle);
  await expect(page.getByTestId("ops-show-control")).toContainText(eventTitle);
  await eventCard.getByRole("link", { name: "Open day-of view" }).click();

  const liveRun = page.getByTestId("ops-live-run");
  await expect(liveRun.getByTestId("ops-live-run-title")).toHaveText(eventTitle);
  await expect(liveRun).toContainText(/live now/i);

  const liveSet = page.getByTestId("ops-live-set");
  await expect(liveSet.locator("li[data-state='current']")).toHaveCount(0);
  await liveSet.getByRole("button", { name: `Start ${openerTitle}` }).click();
  await expect(liveSet.locator("li[data-state='current']")).toContainText(openerTitle);
  await liveSet.getByRole("button", { name: `Advance to ${closerTitle}` }).click();
  await expect(liveSet.locator("li[data-state='current']")).toContainText(closerTitle);
  await expect(liveSet.locator("li[data-state='played']")).toContainText(openerTitle);

  const wrap = page.getByTestId("ops-live-wrap");
  await expect(wrap).not.toContainText(/will not invent|close the gig/i);
  await expect(wrap.getByLabel("Attendance")).toHaveValue("");
  await expect(wrap.getByLabel(/Gross revenue/)).toHaveValue("");
  await expect(wrap.getByTestId("ops-live-wrap-recorded")).toHaveCount(0);
  await expect(wrap).toContainText("Record attendance, money, and lessons from this show.");
  await wrap.getByLabel("Attendance").fill("142");
  await wrap.getByLabel(/Gross revenue/).fill("350");
  await wrap.getByLabel(/What happened/).fill("House was late; last song held.");
  await wrap.getByLabel(/relationship outcome/).fill("Asked back for October.");
  await wrap.getByRole("button", { name: "Save after-show facts" }).click();
  await expect(wrap.getByLabel("Attendance")).toHaveValue("142");
  await expect(wrap.getByTestId("ops-live-wrap-recorded")).toBeVisible();
  await expect(wrap.getByTestId("ops-live-wrap-recorded")).toHaveText("142 attended · USD 350.00 gross");
  await expect(wrap).not.toContainText(/will not invent|close the gig/i);
  await expect(wrap.getByTestId("ops-live-wrap-next")).toContainText("Open draft settlement");
  await page.reload();
  await expect(page.getByTestId("ops-live-run").getByTestId("ops-live-run-title")).toHaveText(eventTitle);
  await expect(page.getByTestId("ops-live-set").locator("li[data-state='current']")).toContainText(closerTitle);
  await expect(page.getByTestId("ops-live-wrap").getByLabel("Attendance")).toHaveValue("142");
  await expect(page.getByTestId("ops-live-wrap").getByLabel(/Gross revenue/)).toHaveValue("350.00");
  await expect(page.getByTestId("ops-live-wrap-next")).toContainText("Open draft settlement");
  await artistApi(page, artistId, `/events/${liveEvent.id}`, "PATCH", { status: "completed" });
});

test("an overdue show leads to after-show wrap-up before stale readiness work", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const artistId = await createBrowserTestWorkspace(page, "Test Band Overdue Show");
  const eventTitle = `Overdue wrap-up ${suffix}`;
  const upcomingTitle = `Upcoming show without advance ${suffix}`;
  await artistApi(page, artistId, "/events", "POST", {
    type: "gig",
    status: "confirmed",
    title: upcomingTitle,
    startsAt: futureChicagoShow(7).eventStart.toISOString(),
    timezone: "America/Chicago"
  });
  await artistApi(page, artistId, "/events", "POST", {
    type: "gig",
    status: "confirmed",
    title: eventTitle,
    startsAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
    endsAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    timezone: "America/Chicago",
    locationName: "E2E Working Room",
    setlistId: null,
    currency: "USD"
  });

  await page.goto("/operations");
  await expect(operationsEventCard(page, upcomingTitle).getByRole("button", { name: "Generate advance checklist" })).toBeVisible();
  const control = page.getByTestId("ops-show-control");
  await expect(control).toContainText(eventTitle);
  await expect(control.getByTestId("ops-show-control-wrap-up")).toContainText("After-show wrap-up is ready");
  await expect(control.getByTestId("ops-show-control-next")).toContainText(/attendance, money, lessons/i);
  await control.getByRole("link", { name: "Open after-show wrap-up" }).click();
  await expect(page.getByTestId("ops-live-run-title")).toHaveText(eventTitle);
  await expect(page.getByTestId("ops-live-wrap")).toBeVisible();
  await expect(page.getByRole("link", { name: /attach a setlist/i })).toHaveCount(1);
  await expect(page.getByTestId("ops-live-set").getByRole("link", { name: "Attach a setlist" })).toBeVisible();
});

test("recorded after-show facts hand off to draft settlement and refuse a stale overwrite", async ({ page }) => {
  const suffix = Date.now().toString(36);
  const artistId = await createBrowserTestWorkspace(page, "Test Band Recorded Wrap-up");
  const eventTitle = `Recorded wrap-up ${suffix}`;
  const event = await artistApi<{ id: string; updatedAt: string }>(page, artistId, "/events", "POST", {
    type: "gig",
    status: "confirmed",
    title: eventTitle,
    startsAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
    endsAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    timezone: "America/Chicago",
    locationName: "E2E Working Room",
    setlistId: null,
    currency: "USD"
  });

  await page.goto(`/operations/events/${event.id}`);
  const wrap = page.getByTestId("ops-live-wrap");
  await expect(wrap).toBeVisible();
  await wrap.getByLabel("Attendance").fill("142");
  await wrap.getByLabel(/Gross revenue/).fill("350");
  await wrap.getByLabel(/What happened/).fill("House was late; last song held.");
  await wrap.getByLabel(/relationship outcome/).fill("Asked back for October.");
  const saved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/events/${event.id}/after-show`) && response.ok());
  await wrap.getByRole("button", { name: "Save after-show facts" }).click();
  await saved;
  await expect(wrap.getByTestId("ops-live-wrap-recorded")).toBeVisible();

  const current = await artistApi<{ id: string; updatedAt: string; attendance: number | null }>(page, artistId, `/events/${event.id}`);
  await artistApi(page, artistId, `/events/${event.id}/after-show`, "POST", {
    expectedUpdatedAt: current.updatedAt,
    attendance: 200,
    grossRevenueMinor: 40000,
    postShowNotes: "Updated by another band member",
    relationshipOutcome: "Asked back for October."
  });
  await wrap.getByLabel("Attendance").fill("1");
  const rejected = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes(`/events/${event.id}/after-show`) && response.status() === 409);
  await wrap.getByRole("button", { name: "Save after-show facts" }).click();
  await rejected;
  await expect(page.getByRole("alert").filter({ hasText: /changed since you opened them/i })).toBeVisible();
  const preserved = await artistApi<{ attendance: number | null; postShowNotes: string | null; status: string }>(page, artistId, `/events/${event.id}`);
  expect(preserved).toMatchObject({ attendance: 200, postShowNotes: "Updated by another band member", status: "confirmed" });

  await page.goto("/operations");
  const control = page.getByTestId("ops-show-control");
  await expect(control).toContainText(eventTitle);
  await expect(control.getByTestId("ops-show-control-wrap-up")).toContainText("Show notes saved");
  await expect(control.getByTestId("ops-show-control-next")).toContainText("Next, draft the settlement. You check the numbers before it is final.");
  await control.getByRole("button", { name: "Open draft settlement" }).click();
  await expect(page.getByRole("heading", { name: "Settle a recorded gig" })).toBeVisible();
  await expect(page.getByLabel("Settlement event")).toHaveValue(event.id);
  await expect(page.getByPlaceholder("Gross USD")).toHaveValue("400.00");
});

test("day-of setlist keeps a mixed-duration subtotal explicit", async ({ page }) => {
  const suffix = Date.now().toString(36);
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const knownSong = await artistApi<{ id: string }>(page, artistId, "/songs", "POST", {
    title: `Day-of timed song ${suffix}`,
    durationSeconds: 245,
    active: true
  });
  const untimedSong = await artistApi<{ id: string }>(page, artistId, "/songs", "POST", {
    title: `Day-of untimed song ${suffix}`,
    durationSeconds: null,
    active: true
  });
  const setlist = await artistApi<{ id: string }>(page, artistId, "/setlists", "POST", {
    name: `Day-of mixed set ${suffix}`,
    status: "draft",
    items: [
      { songId: knownSong.id, itemType: "song" },
      { songId: untimedSong.id, itemType: "song" }
    ]
  });
  const event = await artistApi<{ id: string }>(page, artistId, "/events", "POST", {
    type: "gig",
    status: "draft",
    title: `Day-of duration check ${suffix}`,
    setlistId: setlist.id,
    currency: "USD"
  });

  await page.goto(`/operations/events/${event.id}`);
  await expect(page.getByText("4:05 known + 1 song duration missing", { exact: true })).toBeVisible();
  await expect(page.getByText("4 min", { exact: true })).toHaveCount(0);
});

test("phone pipeline opens a populated stage and keeps review drafts while browsing stages", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await signInForBrowserTest(page);
  const originalArtistId = await activeArtistId(page);
  const { createRequire } = await import("node:module");
  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  const artistId = `phone-pipeline-${Date.now()}`;
  const bookingTitle = `Offline Friday hold ${"BookingReference".repeat(10)}`;
  const me = await (await page.request.get(`${browserTestApiUrl}/auth/me`)).json();
  try {
    await db.query('INSERT INTO "Artist" (id, name, slug, "createdAt", "updatedAt") VALUES ($1, $2, $1, NOW(), NOW())', [artistId, "Offline phone pipeline fixture"]);
    await db.query('INSERT INTO "ArtistMembership" (id, "artistId", "operatorId", role, "createdAt") VALUES ($1, $1, $2, $3, NOW())', [artistId, me.operator.id, "owner"]);
    await artistApi(page, artistId, "/auth/session/artist", "POST", { artistId });
    await page.goto("/booking");
    await expect(page.getByText("No bookings yet", { exact: true })).toBeVisible();
    await expect(page.getByText(/No open bookings/i)).toHaveCount(0);
    await expect(page.getByLabel("View booking stage", { exact: true })).toHaveCount(0);
    const booking = await artistApi<{ id: string }>(page, artistId, "/booking-opportunities", "POST", { title: bookingTitle, stage: "hold" });
    let writes = 0;
    page.on("request", (request) => { if (request.method() !== "GET" && request.url().includes("/booking-opportunities")) writes += 1; });
    await page.reload();
    const picker = page.getByLabel("View booking stage", { exact: true });
    await expect(picker).toHaveValue("hold");
    await expect(picker.locator("option")).toHaveText(["Want to play (0)", "Pitched (0)", "Talking (0)", "Maybe later (0)", "Offer (0)", "On hold (1)", "Booked (0)", "Done (0)"]);
    await expect(page.locator("#booking-stage-count")).toHaveText("1 of 1 bookings shown.");
    await expect(page.locator('[data-testid^="booking-column-"]:visible')).toHaveCount(1);
    const editor = page.getByTestId(`booking-stage-editor-${booking.id}`);
    await editor.getByRole("combobox").selectOption("confirmed");
    await editor.getByRole("button", { name: "Review stage change", exact: true }).click();
    const review = editor.getByRole("region", { name: `Review stage for ${bookingTitle}` });
    await expect(review).toBeVisible();
    await picker.selectOption("target");
    await expect(page.getByTestId("booking-column-target")).toContainText("Nothing in Want to play. Choose another stage");
    await expect(page.locator("#booking-stage-count")).toHaveText("0 of 1 bookings shown.");
    await expect(review).toBeHidden();
    await picker.selectOption("hold");
    await expect(review).toBeVisible();
    await expect(editor.getByRole("combobox")).toHaveValue("confirmed");
    expect(writes).toBe(0);
    await expect(page.getByRole("heading", { name: bookingTitle, exact: true })).toHaveText(bookingTitle);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await picker.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: `test-results/booking-stage-picker-${width}.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(picker).toBeHidden();
    await expect(page.locator('[data-testid^="booking-column-"]:visible')).toHaveCount(8);
    await expect(review).toBeVisible();
    expect(writes).toBe(0);

    await page.setViewportSize({ width: 390, height: 844 });
    const lead = page.getByRole("region", { name: "Current booking" });
    await expect(lead).toContainText(bookingTitle);
    for (const stage of ["target", "conversation"]) {
      await picker.selectOption(stage);
      await lead.getByRole("link", { name: "Review and confirm show" }).click();
      await expect(picker).toHaveValue("hold");
      await expect(page.locator(`#opportunity-${booking.id}`)).toBeInViewport();
      await expect(review).toBeVisible();
      expect(writes).toBe(0);
    }

    // From Shows, the browser can follow the fragment before the pipeline streams in.
    await page.goto("/operations");
    const summary = page.getByTestId("ops-show-control");
    await expect(summary.getByRole("heading", { name: bookingTitle, exact: true })).toBeVisible();
    await expect(summary).not.toContainText(/will not send a pitch|a person still books/i);
    await summary.getByRole("link", { name: "Review and confirm show" }).click();
    const held = page.locator(`#opportunity-${booking.id}`);
    await expect(held).toBeInViewport();
    await expect(held).toBeFocused();
    await expect(held.getByRole("form", { name: "Review held show" })).toBeVisible();
    expect(writes).toBe(0);
  } finally {
    await artistApi(page, originalArtistId, "/auth/session/artist", "POST", { artistId: originalArtistId });
    await db.end();
  }
});

test("booking stage review explains confirmation and writes only after reviewed Save", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const booking = await artistApi<{ id: string; updatedAt: string }>(page, artistId, "/booking-opportunities", "POST", { title: "E2E Travis booked this room", stage: "hold" });
  let writes = 0;
  page.on("request", (request) => { if (request.method() === "PATCH" && request.url().endsWith(`/booking-opportunities/${booking.id}/stage`)) { writes += 1; expect(request.headers()["x-artist-id"]).toBe(artistId); } });
  await page.goto("/booking");
  await page.getByLabel("View booking stage", { exact: true }).selectOption("hold");
  const editor = page.getByTestId(`booking-stage-editor-${booking.id}`);
  const choice = editor.getByRole("combobox");
  await expect(choice.locator("option")).toHaveText(["On hold (recorded)", "Offer", "Booked", "Done"]);
  await choice.selectOption("confirmed");
  await editor.getByRole("button", { name: "Review stage change", exact: true }).click();
  const review = editor.getByRole("region", { name: "Review stage for E2E Travis booked this room" });
  await expect(review).toContainText("On hold → Booked");
  const missingTarget = review.getByTestId("booking-review-target-date");
  await expect(missingTarget).toHaveText("Not recorded - set show start/end/timezone in Shows & calendar after confirming");
  await expect(missingTarget.locator("time")).toHaveCount(0);
  await expect(review).toContainText("only after the booker has confirmed");
  await expect(review).toContainText("BandDuder will not send a pitch; a person still books");
  expect(writes).toBe(0);
  await editor.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/booking-stage-mobile-review.png", fullPage: true });
  await review.getByRole("button", { name: "Cancel review" }).click();
  expect(writes).toBe(0);
  expect((await artistApi<{ stage: string }>(page, artistId, `/booking-opportunities/${booking.id}`)).stage).toBe("hold");
  await choice.selectOption("confirmed");
  await editor.getByRole("button", { name: "Review stage change", exact: true }).click();
  await editor.getByRole("button", { name: "Save reviewed stage" }).click();
  await expect(page.getByText("E2E Travis booked this room: recorded as Booked.", { exact: true })).toBeVisible();
  await expect(page.getByLabel("View booking stage", { exact: true })).toHaveValue("confirmed");
  await expect(editor).toBeVisible();
  expect(writes).toBe(1);
  const events = await artistApi<Array<{ id: string; opportunityId: string; startsAt: string | null; status: string }>>(page, artistId, "/events");
  const gig = events.find((event) => event.opportunityId === booking.id);
  expect(gig).toMatchObject({ status: "confirmed", startsAt: null });
  await expect(choice.locator("option")).toHaveText(["Booked (recorded)", "Done"]);
  await choice.selectOption("closed");
  await editor.getByRole("button", { name: "Review stage change", exact: true }).click();
  await expect(editor).toContainText("does not cancel an existing gig");
  await expect(editor.getByTestId("booking-stage-review-copy")).toContainText("When you are ready");
  await expect(editor.getByTestId("booking-stage-review-copy")).toContainText("BandDuder will not send a pitch; a person still books");
  await editor.getByRole("button", { name: "Save reviewed stage" }).click();
  await expect(page.getByText("E2E Travis booked this room: recorded as Done.", { exact: true })).toBeVisible();
  expect((await artistApi<{ status: string }>(page, artistId, `/events/${gig!.id}`)).status).toBe("confirmed");
  await expect(editor.getByRole("combobox")).toBeDisabled();
});

test("pipeline cards show the recorded target date and flag a passed one on an open deal", async ({ page }) => {
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const passed = await artistApi<{ id: string }>(page, artistId, "/booking-opportunities", "POST", {
    title: "E2E slipped window",
    stage: "outreach",
    targetDate: "2026-01-10T20:00:00Z"
  });
  const upcoming = await artistApi<{ id: string }>(page, artistId, "/booking-opportunities", "POST", {
    title: "E2E future window",
    stage: "outreach",
    targetDate: "2099-06-01T20:00:00Z"
  });
  const undated = await artistApi<{ id: string }>(page, artistId, "/booking-opportunities", "POST", {
    title: "E2E no window yet",
    stage: "outreach"
  });
  await page.goto("/booking");
  await expect(page.getByTestId(`booking-target-${passed.id}`)).toContainText("(UTC) - Target date passed");
  const upcomingLine = page.getByTestId(`booking-target-${upcoming.id}`);
  await expect(upcomingLine).toContainText("(UTC)");
  await expect(upcomingLine).not.toContainText("passed");
  await expect(page.getByTestId(`booking-target-${undated.id}`)).toHaveText("No target date");
});

test("booking review preserves the selection through repeated competing changes", async ({ page }) => {
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const booking = await artistApi<{ id: string; updatedAt: string }>(page, artistId, "/booking-opportunities", "POST", { title: "E2E original booking terms", stage: "hold" });
  await page.goto("/booking");
  const editor = page.getByTestId(`booking-stage-editor-${booking.id}`);
  await editor.getByRole("combobox").selectOption("confirmed");
  await editor.getByRole("button", { name: "Review stage change", exact: true }).click();
  const changed = await artistApi<{ updatedAt: string }>(page, artistId, `/booking-opportunities/${booking.id}`, "PATCH", { title: "E2E teammate revised booking terms", targetDate: "2026-12-04T20:00:00Z" });
  await editor.getByRole("button", { name: "Save reviewed stage" }).click();
  await expect(editor.getByRole("alert")).toContainText("changed after you reviewed");
  await expect(editor.getByRole("combobox")).toHaveValue("confirmed");
  await expect(editor.getByRole("button", { name: "Save reviewed stage" })).toBeDisabled();
  await editor.getByRole("button", { name: "Load latest details" }).click();
  const latestDetails = editor.getByRole("region", { name: "Latest saved booking details" });
  await expect(latestDetails).toContainText("E2E teammate revised booking terms");
  await expect(latestDetails.getByTestId("booking-review-target-date").locator("time")).toHaveAttribute("datetime", "2026-12-04T20:00:00.000Z");
  const review = editor.getByRole("region", { name: "Review stage for E2E original booking terms" });
  await expect(review.getByTestId("booking-review-target-date").locator("time")).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Save reviewed stage" })).toBeDisabled();
  await editor.getByRole("button", { name: "Review latest details" }).click();
  const reviewedTarget = review.getByTestId("booking-review-target-date").locator("time");
  await expect(reviewedTarget).toHaveText("Target Fri, Dec 4, 2026 (UTC)");
  await expect(reviewedTarget).toHaveAttribute("datetime", "2026-12-04T20:00:00.000Z");
  expect((await artistApi<{ stage: string }>(page, artistId, `/booking-opportunities/${booking.id}`)).stage).toBe("hold");
  await artistApi(page, artistId, `/booking-opportunities/${booking.id}/stage`, "PATCH", { stage: "closed", expectedUpdatedAt: changed.updatedAt });
  await editor.getByRole("button", { name: "Save reviewed stage" }).click();
  await expect(editor.getByRole("alert")).toContainText("changed after you reviewed");
  await editor.getByRole("button", { name: "Load latest details" }).click();
  await expect(editor).toContainText("selected move is no longer available");
  await expect(editor.getByRole("combobox")).toHaveValue("confirmed");
  await expect(editor.getByRole("button", { name: "Save reviewed stage" })).toBeDisabled();
  const events = await artistApi<Array<{ opportunityId: string }>>(page, artistId, "/events");
  expect(events.filter((event) => event.opportunityId === booking.id)).toHaveLength(0);
});

test("booking save with a lost response is reconciled by reading without a duplicate confirmation", async ({ page }) => {
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const booking = await artistApi<{ id: string }>(page, artistId, "/booking-opportunities", "POST", { title: "E2E interrupted confirmation" });
  await page.goto("/booking");
  const editor = page.getByTestId(`booking-stage-editor-${booking.id}`);
  await editor.getByRole("combobox").selectOption("confirmed");
  await editor.getByRole("button", { name: "Review stage change", exact: true }).click();
  let writes = 0;
  await page.route(`**/booking-opportunities/${booking.id}/stage`, async (route) => {
    writes += 1;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort("failed");
  });
  await editor.getByRole("button", { name: "Save reviewed stage" }).click();
  await expect(editor.getByRole("alert")).toContainText("Save is not confirmed here");
  await expect(editor.getByRole("combobox")).toHaveValue("confirmed");
  await editor.getByRole("button", { name: "Load latest details" }).click();
  await expect(editor).toContainText("latest record already has the selected stage");
  await expect(editor.getByRole("button", { name: "Save reviewed stage" })).toBeDisabled();
  expect(writes).toBe(1);
  const events = await artistApi<Array<{ opportunityId: string }>>(page, artistId, "/events");
  expect(events.filter((event) => event.opportunityId === booking.id)).toHaveLength(1);
});

test("booking viewer has no mutation controls and stage API refuses writes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const booking = await artistApi<{ id: string; updatedAt: string }>(page, artistId, "/booking-opportunities", "POST", { title: "E2E viewer booking boundary" });
  const { createRequire } = await import("node:module");
  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  const me = await (await page.request.get(`${browserTestApiUrl}/auth/me`)).json();
  const operatorId = me.operator.id;
  try {
    await db.query('UPDATE "ArtistMembership" SET role = $1 WHERE "artistId" = $2 AND "operatorId" = $3', ["viewer", artistId, operatorId]);
    await page.goto("/booking");
    await page.getByLabel("View booking stage", { exact: true }).selectOption("target");
    await expect(page.getByTestId("booking-column-target")).toContainText("E2E viewer booking boundary");
    await expect(page.getByText("You have read-only access.", { exact: false })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create", exact: true })).toHaveCount(0);
    await expect(page.getByTestId(`booking-stage-editor-${booking.id}`)).toHaveCount(0);
    const response = await page.request.patch(`${browserTestApiUrl}/booking-opportunities/${booking.id}/stage`, { headers: { "x-artist-id": artistId, origin: browserTestWebUrl }, data: { stage: "confirmed", expectedUpdatedAt: booking.updatedAt } });
    expect(response.status()).toBe(403);
    expect((await artistApi<{ stage: string }>(page, artistId, `/booking-opportunities/${booking.id}`)).stage).toBe("target");
  } finally {
    await db.query('UPDATE "ArtistMembership" SET role = $1 WHERE "artistId" = $2 AND "operatorId" = $3', ["owner", artistId, operatorId]);
    await db.end();
  }
});

test("a market search with zero signals says so instead of looking unchanged", async ({ page }) => {
  await signInForBrowserTest(page);
  await page.goto("/prospects");
  await page.route(`${browserTestApiUrl}/booking-prospects/discover?**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ mode: "ticketmaster", signals: [] })
    })
  );
  // "Search one market" renders before "Add a lead" in the DOM, and
  // both forms have a City field, so scope to the first (search) occurrence.
  await page.getByLabel("City", { exact: true }).first().fill("A City With No Shows");
  await page.getByRole("button", { name: "Search listings" }).click();
  const results = page.getByTestId("market-search-results");
  await expect(results).toBeVisible();
  await expect(results).toContainText(/no listings found/i);
  await page.unroute(`${browserTestApiUrl}/booking-prospects/discover?**`);
});

test("Tasks and Contacts report a load failure instead of a fake-empty workspace", async ({ page }) => {
  await signInForBrowserTest(page);

  // Inject each server loader's unavailable result into the real RSC boundary,
  // the same technique used for the Operations workspace above. This only
  // works on a client-side (rsc:1) transition, so navigate via the sidebar
  // link rather than page.goto (a hard reload serves escaped flight data
  // inline in the HTML document, not the bare flight body this matches).
  async function expectLoadErrorRendersInstead(
    linkName: string,
    path: string,
    initialDataMarker: string,
    emptyStateText: string | RegExp
  ) {
    let injected = false;
    await page.route(`**${path}?*`, async (route) => {
      const headers = route.request().headers();
      if (headers.rsc !== "1" || headers["next-router-prefetch"] === "1" || headers["next-router-segment-prefetch"]) {
        return route.continue();
      }
      const response = await route.fetch();
      const body = await response.text();
      if (injected || !body.includes(initialDataMarker)) {
        return route.fulfill({ response, body });
      }
      injected = true;
      await route.fulfill({
        response,
        body: body.replace('"loadError":""', '"loadError":"Fixture: this workspace could not be loaded."')
      });
    });
    await page.getByRole("link", { name: linkName, exact: true }).click();
    await expect(page.getByText(/fixture: this workspace could not be loaded/i)).toBeVisible();
    await expect(page.getByText(emptyStateText)).toHaveCount(0);
    await page.unroute(`**${path}?*`);
    expect(injected, `expected to inject a loadError fixture into ${path}`).toBe(true);
  }

  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await expectLoadErrorRendersInstead("Tasks", "/tasks", '"initialTasks":', "No tasks");
  await page.goto("/"); // return to a neutral page so the next link click is a fresh transition
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await expectLoadErrorRendersInstead("Contacts", "/contacts", '"initialContacts":', "No contacts");
});

for (const timezoneId of ["UTC", "Asia/Tokyo"]) {
  test.describe(`recorded show time on a ${timezoneId} device`, () => {
    test.use({ timezoneId, viewport: { width: timezoneId === "UTC" ? 390 : 320, height: 844 } });
    test("event card and editor retain the show's recorded date and time", async ({ page }) => {
      await signInForBrowserTest(page);
      const artistId = await activeArtistId(page);
      const title = `E2E Chicago time ${timezoneId} ${Date.now().toString(36)}`;
      const event = await artistApi<{ id: string }>(page, artistId, "/events", "POST", {
        type: "gig", status: "draft", title,
        startsAt: "2030-06-16T00:30:00.000Z", timezone: "America/Chicago"
      });
      const writes: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).origin === new URL(browserTestApiUrl).origin && !["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(request.method());
      });
      await page.goto(`/operations?tab=events&event=${event.id}&focus=details`);
      const card = operationsEventCard(page, title);
      await expect(card).toContainText("Jun 15, 2030");
      await expect(card).toContainText("7:30 PM CDT");
      await expect(card.getByLabel(`Event start for ${title}`, { exact: true })).toHaveValue("2030-06-15T19:30");
      await expect(card.getByLabel(`Event timezone for ${title}`)).toHaveValue("America/Chicago");
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      expect(writes, "Viewing the recorded time must not submit or rewrite the event").toEqual([]);
    });
  });
}

test("a member can report and remove a manually sent campaign draft", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInForBrowserTest(page);
  const artistId = await activeArtistId(page);
  const suffix = Date.now().toString(36);
  await artistApi(page, artistId, "/booking-profile", "PUT", {
    homeCity: "Chicago", homeRegion: "IL", homeCountry: "US", genres: ["rock"],
    targetCapacityMin: 100, targetCapacityMax: 500, bookingPitch: "A live rock set."
  });
  const prospect = await artistApi<{ id: string }>(page, artistId, "/booking-prospects", "POST", {
    kind: "venue", status: "qualified", name: `Manual Hall ${suffix}`, city: "Chicago"
  });
  await artistApi(page, artistId, `/booking-prospects/${prospect.id}/contact`, "PUT", {
    contact: { fullName: "Example Buyer", email: `manual-${suffix}@example.test` }
  });
  const campaignName = `Manual campaign ${suffix}`;
  const campaign = await artistApi<{ id: string }>(page, artistId, "/booking-campaigns", "POST", {
    name: campaignName, subjectTemplate: "Booking inquiry", bodyTemplate: "Hi {{contactName}}",
    defaultFollowUpDays: 7, deliveryMode: "draft_only"
  });
  await artistApi(page, artistId, `/booking-campaigns/${campaign.id}/recipients`, "POST", { prospectId: prospect.id });
  const prepared = await artistApi<{ approval: { id: string; revision: number; contentHash: string } }>(page, artistId, `/booking-campaigns/${campaign.id}/prepare-approval`, "POST", {});
  await artistApi(page, artistId, `/approvals/${prepared.approval.id}/approve`, "POST", reviewApproval(prepared.approval));
  await artistApi(page, artistId, `/approvals/${prepared.approval.id}/execute`, "POST", reviewApproval(prepared.approval));
  await page.goto("/booking-campaigns");
  const card = page.getByRole("article", { name: campaignName });
  await card.getByRole("button", { name: /Record manual send for/ }).click();
  await expect(card.getByText(/Confirm only after you sent this draft/)).toBeVisible();
  const recorded = page.waitForResponse((response) => response.url().endsWith("/manual-send") && response.request().method() === "POST");
  await card.getByRole("button", { name: "I already sent it" }).click();
  expect((await recorded).ok()).toBe(true);
  await expect(card.getByText("Manually sent, reported by a member")).toBeVisible();
  await page.reload();
  await expect(card.getByText("Manually sent, reported by a member")).toBeVisible();
  const followUpDate = card.getByLabel(/Follow-up date for Manual Hall/);
  await followUpDate.fill("2020-01-01");
  const dateSaved = page.waitForResponse((response) => response.url().includes("/recipients/") && response.request().method() === "PATCH");
  await followUpDate.blur();
  expect((await dateSaved).ok()).toBe(true);
  const manualLink = page.getByRole("link", { name: new RegExp(`Manual Hall ${suffix} · ${campaignName}`) });
  await expect(manualLink).toBeVisible();
  const target = await manualLink.getAttribute("href");
  expect(target).toMatch(/^#campaign-recipient-/);
  await manualLink.click();
  await expect(page).toHaveURL(new RegExp(target!.slice(1) + "$"));
  await expect(page.locator(`[id="${target!.slice(1)}"]`)).toBeInViewport();
  await expect(card.getByText("Manually sent, reported by a member")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await card.getByRole("button", { name: /Remove manual send report for/ }).click();
  const removed = page.waitForResponse((response) => response.url().endsWith("/manual-send") && response.request().method() === "DELETE");
  await card.getByRole("button", { name: "Confirm removal" }).click();
  expect((await removed).ok()).toBe(true);
  await expect(card.getByRole("button", { name: /Record manual send for/ })).toBeVisible();
});

test("phone booking keeps one dated pitch and opens its existing show after confirmation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const artistId = await createBrowserTestWorkspace(page, "Booking review");
  await artistApi(page, artistId, "/auth/session/artist", "POST", { artistId });
  await page.goto("/booking");
  const title = "Maple Room — Glass Harbor";
  const add = async () => {
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Target date (optional)").fill("2099-08-14");
    await page.getByRole("button", { name: "Add booking", exact: true }).click();
  };
  await add();
  const lead = page.locator("#booking-summary");
  await expect(lead).toContainText(title);
  await add();
  await expect(page.getByRole("alert").filter({ hasText: "already on the booking board" })).toBeVisible();
  const rows = await artistApi<{ id: string }[]>(page, artistId, "/booking-opportunities");
  expect(rows).toHaveLength(1);
  const card = page.locator(`#opportunity-${rows[0]!.id}`);
  await card.getByRole("button", { name: "Booked it" }).click();
  await card.getByLabel("Show date").fill("2099-09-11");
  await card.getByRole("button", { name: "Confirm show" }).click();
  await expect(lead).toContainText(/Maple Room.*Booked.*Sep 11, 2099/);
  await lead.getByRole("link", { name: "Check show details in Shows" }).click();
  const summary = page.getByTestId("ops-show-control");
  await expect(summary).toContainText(/Maple Room.*Booked.*Sep 11, 2099/);
  await expect(summary).not.toContainText(/No upcoming shows|Add an event/);
  await summary.getByRole("button", { name: "Add start time" }).click();
  const starts = page.getByLabel(`Starts for ${title}`, { exact: true });
  await expect(starts).toBeFocused();
  await expect(starts).toBeInViewport({ ratio: 1 });

  await page.getByLabel(`Status for ${title}`, { exact: true }).selectOption("cancelled");
  const cancelled = page.waitForResponse(response =>
    response.request().method() === "PATCH" && response.url().includes("/events/"));
  await page.getByRole("button", { name: "Save event details", exact: true }).click();
  expect((await cancelled).ok()).toBe(true);
  await page.goto("/booking");
  await expect(lead).toContainText("No open bookings");
  await expect(card).toContainText("Stage: Cancelled");
});

test("a room parked under Maybe later leads Booking and its button opens the card on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const artistId = await createBrowserTestWorkspace(page, "Parked room");
  await artistApi(page, artistId, "/auth/session/artist", "POST", { artistId });
  const { id, updatedAt } = await artistApi<{ id: string; updatedAt: string }>(page, artistId, "/booking-opportunities", "POST", {
    title: "Maple Room", targetDate: "2099-09-11T12:00:00.000Z"
  });
  await artistApi(page, artistId, `/booking-opportunities/${id}/stage`, "PATCH", { stage: "nurture", expectedUpdatedAt: updatedAt });
  await page.goto("/booking");
  const lead = page.locator("#booking-summary");
  await expect(lead).toContainText(/Maple Room.*Maybe later.*Sep 11, 2099/);
  await expect(page.getByText("No open bookings")).toHaveCount(0);
  await lead.getByRole("link", { name: "View booking" }).click();
  await expect(page.locator(`#opportunity-${id}`)).toBeInViewport();
  await page.goto("/operations");
  const shows = page.getByTestId("ops-show-control");
  await expect(shows).toContainText(/No upcoming shows.*Maple Room.*Maybe later.*Sep 11, 2099/);
  await shows.getByRole("link", { name: "View booking" }).click();
  await expect(page.locator(`#opportunity-${id}`)).toBeInViewport();
});

test("retrying a booking after a lost response checks the saved list before posting again", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const artistId = await createBrowserTestWorkspace(page, "Booking retry");
  await artistApi(page, artistId, "/auth/session/artist", "POST", { artistId });
  await page.goto("/booking");
  let writes = 0;
  await page.route("**/booking-opportunities", async route => {
    if (route.request().method() !== "POST") return route.continue();
    writes++;
    const saved = await route.fetch();
    expect(saved.ok()).toBe(true);
    await route.abort("failed");
  });
  const add = page.getByRole("button", { name: "Add booking", exact: true });
  for (const [index, date] of ["", "2099-09-11"].entries()) {
    await page.getByLabel("Title", { exact: true }).fill("Maple Room");
    await page.getByLabel("Target date (optional)").fill(date);
    await add.click();
    await expect(page.getByRole("alert").filter({ hasText: "couldn’t confirm" })).toBeVisible();
    await add.click();
    await expect(page.getByRole("alert").filter({ hasText: "already on the booking board" })).toBeVisible();
    expect(writes).toBe(index + 1);
    expect(await artistApi(page, artistId, "/booking-opportunities")).toHaveLength(index + 1);
  }
});
