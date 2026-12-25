import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const artifactDir = path.resolve(process.cwd(), "e2e-artifacts/mobile-390");
const homeMarkerDir = path.resolve(process.cwd(), "test-results/bandmate-home");

function safeBandId(artistId: string) {
  return /^[A-Za-z0-9_-]{1,128}$/.test(artistId) ? artistId : null;
}

function homeMarkerFile(artistId: string, suffix: ".reads" | ".unavailable") {
  const id = safeBandId(artistId);
  if (!id) throw new Error("Home fixture band id is invalid");
  const file = path.resolve(homeMarkerDir, id + suffix);
  if (!file.startsWith(homeMarkerDir + path.sep)) throw new Error("Home fixture path escaped the test directory");
  return file;
}

function homeReadCount(artistId: string) {
  const file = homeMarkerFile(artistId, ".reads");
  if (!existsSync(file)) return 0;
  return readFileSync(file, "utf8").split("\n").filter(Boolean).length;
}

function forceHomeUnavailable(artistId: string, unavailable: boolean) {
  mkdirSync(homeMarkerDir, { recursive: true });
  const file = homeMarkerFile(artistId, ".unavailable");
  if (unavailable) writeFileSync(file, "");
  else if (existsSync(file)) unlinkSync(file);
}

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "Asia/Tokyo" });

async function expectNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

async function capture(page: Page, name: string) {
  await mkdir(artifactDir, { recursive: true });
  await expectNoHorizontalOverflow(page);
  await page.screenshot({ path: path.join(artifactDir, name), animations: "disabled", caret: "hide", fullPage: false });
}

async function expectGigInViewport(page: Page) {
  const gig = page.getByTestId("bandmate-gig-view");
  await expect(gig.getByTestId("bandmate-load-in")).toBeInViewport({ ratio: 1 });
  const setlist = gig.getByRole("link", { name: "Open setlist" });
  await expect(setlist).toBeInViewport({ ratio: 1 });
  expect(await setlist.evaluate(el => {
    const r = el.getBoundingClientRect();
    return [r.top + 1, r.bottom - 1].every(y => el.contains(document.elementFromPoint(r.left + r.width / 2, y)));
  })).toBe(true);
  await expect(page.getByRole("navigation", { name: "Quick actions" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Measurable Results Scorecard" })).toHaveCount(0);
}

async function signIn(page: Page) {
  await page.goto(`${api}/auth/dev/login`);
  return (await page.request.get(`${api}/auth/me`)).json();
}

async function createBand(page: Page, sourceArtistId: string, name: string) {
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId, name }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web }, data: { artistId }
  });
  expect(selected.ok(), await selected.text()).toBe(true);
  return artistId as string;
}

function artistPost(page: Page, artistId: string) {
  return async (pathname: string, data: object) => {
    const result = await page.request.post(`${api}${pathname}`, {
      headers: { origin: web, "x-artist-id": artistId }, data
    });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  };
}

async function openBandmateMode(page: Page) {
  await expect(page.locator('[data-home-ready="true"]')).toBeVisible();
  const gig = page.getByTestId("bandmate-gig-view");
  if (await gig.count()) {
    await expect(gig).toBeVisible();
    return;
  }
  const toggle = page.getByTestId("bandmate-mode-toggle");
  await expect(toggle).toBeVisible();
  await toggle.focus();
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("bandmate-gig-view")).toBeVisible();
}

async function homeJson(page: Page, artistId: string) {
  const result = await page.request.get(`${api}/dashboard/home`, {
    headers: { "x-artist-id": artistId }
  });
  expect(result.ok(), await result.text()).toBe(true);
  return result.json();
}

test("Bandmate mode shows the next Chicago show on a Tokyo phone and keeps Home to one aggregate", async ({ page }) => {
  test.setTimeout(120_000);
  const me = await signIn(page);
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const artistId = await createBand(page, sourceArtistId, `Bandmate Show ${Date.now()}`);
  const post = artistPost(page, artistId);
  const song = await post("/songs", { title: "Bandmate Opener" });
  const setlist = await post("/setlists", { name: "Friday set", items: [{ songId: song.id }] });
  const show = await post("/events", {
    type: "gig",
    status: "confirmed",
    title: "Metro Friday",
    startsAt: "2030-06-16T01:30:00.000Z",
    loadInAt: "2030-06-16T00:30:00.000Z",
    timezone: "America/Chicago",
    locationName: "Metro Chicago",
    setlistId: setlist.id,
    productionNotes: "Private door split 80/20"
  });
  await post("/events", {
    type: "gig",
    status: "hold",
    title: "Hold Room",
    startsAt: "2030-06-10T01:30:00.000Z",
    timezone: "America/Chicago",
    locationName: "Hold Room"
  });

  const homeRequests: string[] = [];
  const managementRequests: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/dashboard/home")) homeRequests.push(url);
    if (/\/events\/|\/day-of|\/settlement-sheets|\/advance-packets|\/dashboard\/band-week/.test(url)) {
      managementRequests.push(url);
    }
  });

  const started = Date.now();
  const readsBeforeHome = homeReadCount(artistId);
  await page.goto("/dashboard");
  const hub = page.getByTestId("home-hub");
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await expect(hub.getByRole("navigation").locator(":scope > a, :scope > button")).toHaveCount(4);
  await expect(page.getByRole("banner")).toHaveCount(1);
  const snapshotAtOpen = await page.locator("[data-home-snapshot]").getAttribute("data-home-snapshot");
  expect(snapshotAtOpen).toBeTruthy();
  const homeBeforeToggle = homeRequests.length;
  const readsAfterHome = homeReadCount(artistId);
  expect(readsAfterHome).toBe(readsBeforeHome + 1);
  const toggle = page.getByTestId("bandmate-mode-toggle");
  await expect(toggle).toHaveAccessibleName("Bandmate mode");
  await expect(toggle).not.toHaveAttribute("aria-pressed");
  await openBandmateMode(page);
  await expect(toggle).toBeFocused();
  expect(homeReadCount(artistId)).toBe(readsAfterHome);
  const gig = page.getByTestId("bandmate-gig-view");
  const generatedAt = await gig.getAttribute("data-generated-at");
  expect(generatedAt).toBe(snapshotAtOpen);
  await expect(gig.getByTestId("bandmate-load-in")).toContainText("7:30 PM");
  await expect(gig.getByTestId("bandmate-load-in")).toContainText("CDT");
  await expect(gig.getByTestId("bandmate-load-in")).not.toContainText("JST");
  await expect(gig.getByTestId("bandmate-setlist")).toContainText("Friday set");
  await expect(gig.getByTestId("bandmate-venue")).toContainText("Metro Chicago");
  await expect(gig.getByTestId("bandmate-date")).toContainText("Jun 15, 2030");
  await expect(gig).not.toContainText("Hold Room");
  await expect(gig).not.toContainText("Private door split");
  await expectGigInViewport(page);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(homeRequests.length).toBe(homeBeforeToggle);
  expect(managementRequests).toEqual([]);
  expect(await gig.getAttribute("data-generated-at")).toBe(generatedAt);
  const toggleBox = await page.getByTestId("bandmate-mode-toggle").boundingBox();
  expect(toggleBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  await expect(page.getByTestId("bandmate-mode-toggle")).toHaveAccessibleName("Full view");
  await expect(page.getByTestId("bandmate-mode-toggle")).not.toHaveAttribute("aria-pressed");
  await capture(page, "bandmate-mode-success.png");

  await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
  await expectNoHorizontalOverflow(page);
  await expectGigInViewport(page);
  await expect(page.getByTestId("connect-gmail-banner")).toBeHidden();
  await capture(page, "bandmate-mode-large.png");
  for (const field of ["setlist", "venue", "date"]) {
    const entry = gig.getByTestId("bandmate-" + field);
    await entry.evaluate(element => element.scrollIntoView({ block: "center" }));
    await expect(entry).toBeInViewport({ ratio: 1 });
    expect(await entry.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  const largeToggle = await page.getByTestId("bandmate-mode-toggle").boundingBox();
  expect(largeToggle?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });

  const showLink = gig.getByRole("link", { name: "Open show" });
  await expect(showLink).toHaveAttribute("href", `/show-day?eventId=${show.id}`);
  await showLink.click();
  await expect(page).toHaveURL(new RegExp(`/show-day\\?eventId=${show.id}`));
  await expect(page.getByRole("heading", { name: "Metro Friday" })).toBeVisible();
  await expect(page.getByText("Metro Chicago")).toBeVisible();
  await expect(page.getByText(/Jun 15/)).toBeVisible();
  await expect(page.getByTestId("show-day-timeline")).toContainText("Load-in");
  await expect(page.getByTestId("show-day-timeline")).toContainText("7:30 PM");
  await page.goto("/dashboard");
  await openBandmateMode(page);
  const setlistLink = page.getByTestId("bandmate-gig-view").getByRole("link", { name: "Open setlist" });
  await expect(setlistLink).toHaveAttribute("href", `/setlists/${setlist.id}/stage?from=home`);
  await setlistLink.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/setlists/${setlist.id}/stage`));
  await expect(page.getByText("Friday set")).toBeVisible();
  const exit = page.getByRole("link", { name: "Exit stage" });
  await expect(exit).toHaveAttribute("href", "/dashboard#bandmate-mode-toggle");
  await exit.press("Enter");
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await expect(page.locator("[data-home-ready] p[title]").first()).toContainText("Bandmate Show");
  await expect(page.getByTestId("bandmate-gig-view")).toBeVisible();
  await expect(page.getByTestId("bandmate-mode-toggle")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("bandmate-gig-view")).toHaveCount(0);
  await expect(page.getByTestId("home-hub").getByRole("navigation").locator(":scope > a, :scope > button")).toHaveCount(4);
  await expect(page.getByRole("heading", { name: "Coming up" })).toBeVisible();
  const ownerRole = (await (await page.request.get(`${api}/auth/me`)).json())
    .memberships.find((row: { artistId: string }) => row.artistId === artistId)?.role;
  expect(ownerRole).toBe("owner");
});

test("Bandmate mode marks empty, missing, error, offline and denied states", async ({ page, context }) => {
  test.setTimeout(120_000);
  const me = await signIn(page);
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const emptyId = await createBand(page, sourceArtistId, `Bandmate Empty ${Date.now()}`);
  await page.goto("/dashboard");
  await openBandmateMode(page);
  await expect(page.getByTestId("bandmate-gig-view")).toContainText("No confirmed show coming up");
  await expect(page.getByTestId("bandmate-load-in")).toHaveCount(0);
  await capture(page, "bandmate-mode-empty.png");

  const missingId = await createBand(page, emptyId, `Bandmate Missing ${Date.now()}`);
  const postMissing = artistPost(page, missingId);
  await postMissing("/events", {
    type: "gig", status: "confirmed", title: "Unconfirmed Room",
    startsAt: "2030-06-16T01:30:00.000Z", timezone: "America/Chicago"
  });
  await page.goto("/dashboard");
  await openBandmateMode(page);
  const missing = page.getByTestId("bandmate-gig-view");
  await expect(missing.getByTestId("bandmate-load-in")).toContainText("Load-in unconfirmed");
  await expect(missing.getByTestId("bandmate-load-in")).not.toContainText("8:30 PM");
  await expect(missing.getByTestId("bandmate-setlist")).toContainText("Setlist not assigned");
  await expect(missing.getByTestId("bandmate-venue")).toContainText("Venue not recorded");
  await expect(missing).toContainText("Unconfirmed Room");
  await capture(page, "bandmate-mode-missing.png");

  const showId = await createBand(page, missingId, `Bandmate Offline ${Date.now()}`);
  const postShow = artistPost(page, showId);
  const song = await postShow("/songs", { title: "Offline Opener" });
  const setlist = await postShow("/setlists", { name: "Offline set", items: [{ songId: song.id }] });
  await postShow("/events", {
    type: "gig", status: "confirmed", title: "Offline Hall",
    startsAt: "2030-06-16T01:30:00.000Z", loadInAt: "2030-06-16T00:30:00.000Z",
    timezone: "America/Chicago", locationName: "Offline Hall", setlistId: setlist.id
  });
  await page.goto("/dashboard");
  await openBandmateMode(page);
  await expect(page.getByTestId("bandmate-venue")).toContainText("Offline Hall");
  await expect(page.getByTestId("bandmate-setlist")).toContainText("Offline set");
  await context.setOffline(true);
  await expect(page.getByTestId("bandmate-gig-view")).toBeVisible();
  await expect(page.getByTestId("bandmate-venue")).toContainText("Offline Hall");
  await expect(page.getByTestId("bandmate-setlist")).toContainText("Offline set");
  await expect(page.getByTestId("bandmate-gig-view").getByRole("status")).toContainText("You are offline");
  await expect(page.getByTestId("bandmate-gig-view").getByRole("status")).toContainText("This copy may be stale");
  await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("No confirmed show coming up");
  await capture(page, "bandmate-mode-offline.png");
  await context.setOffline(false);

  const foreignId = await createBand(page, showId, `Bandmate Foreign ${Date.now()}`);
  const postForeign = artistPost(page, foreignId);
  const foreignSong = await postForeign("/songs", { title: "Foreign Opener" });
  const foreignSet = await postForeign("/setlists", { name: "Foreign set", items: [{ songId: foreignSong.id }] });
  const foreignShow = await postForeign("/events", {
    type: "gig", status: "confirmed", title: "Foreign Hall",
    startsAt: "2030-07-01T01:30:00.000Z", timezone: "America/Chicago",
    locationName: "Foreign Hall", setlistId: foreignSet.id
  });
  await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId: showId } });
  await page.goto("/dashboard");
  await openBandmateMode(page);
  await expect(page.getByTestId("bandmate-venue")).toContainText("Offline Hall");
  forceHomeUnavailable(showId, true);
  try {
    await page.evaluate(({ operatorId, artistId, foreignArtistId, foreignShowId, foreignSetId }) => {
      localStorage.setItem(`storyboard:bandmate-gig:v1:${operatorId}:${artistId}`, JSON.stringify({
        version: 1, operatorId, artistId,
        snapshot: {
          artistId,
          state: "ready",
          generatedAt: "2030-06-15T12:00:00.000Z",
          show: {
            artistId: foreignArtistId, eventId: foreignShowId, title: "Foreign Hall",
            startsAt: "2030-07-01T01:30:00.000Z", timezone: "America/Chicago",
            venueName: "Foreign Hall", loadInAt: null, setlistId: foreignSetId, setlistName: "Foreign set"
          }
        }
      }));
    }, {
      operatorId: me.operator.id, artistId: showId, foreignArtistId: foreignId,
      foreignShowId: foreignShow.id, foreignSetId: foreignSet.id
    });
    await page.goto("/dashboard");
    await openBandmateMode(page);
    await expect(page.getByTestId("bandmate-gig-view")).toContainText("could not be loaded");
    await expect(page.getByTestId("bandmate-gig-view").getByRole("alert")).toBeInViewport({ ratio: 1 });
    await capture(page, "bandmate-mode-error.png");
    await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("Foreign Hall");
    await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("Foreign set");
    await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("Showing saved show details");
    await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("Offline Hall");
    await context.setOffline(true);
    await expect(page.getByTestId("bandmate-gig-view")).toContainText("could not be loaded");
    await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("Showing saved show details");
    await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("Foreign Hall");
    await context.setOffline(false);
  } finally {
    forceHomeUnavailable(showId, false);
  }

  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3', ["viewer", showId, me.operator.id]);
    const viewerHome = await homeJson(page, showId);
    expect(viewerHome.bandmateShow?.show?.venueName).toBe("Offline Hall");
    expect(viewerHome).not.toHaveProperty("stats");
    expect(viewerHome).not.toHaveProperty("today");
    expect(viewerHome).not.toHaveProperty("bandWeek");
    expect(viewerHome).not.toHaveProperty("pitches");
    expect(viewerHome).not.toHaveProperty("insights");
    expect(viewerHome).not.toHaveProperty("automation");
    expect(viewerHome).not.toHaveProperty("scorecard");
    expect(JSON.stringify(viewerHome)).not.toMatch(/productionNotes|Private door|Foreign Hall|Foreign set/);
    await page.goto("/dashboard");
    await expect(page.getByTestId("dashboard-viewer-home")).toBeVisible();
    await expect(page.getByText("The dashboard could not be loaded")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Coming up" })).toHaveCount(0);
    await openBandmateMode(page);
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Approve|Send|Adjust Automation Level/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Approve|Send/ })).toHaveCount(0);
    await expect(page.getByTestId("bandmate-gig-view")).toContainText("Offline Hall");
    await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("Foreign Hall");
    await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("Foreign set");
    await expect(page.getByRole("heading", { name: "Measurable Results Scorecard" })).toHaveCount(0);
    await expect(page.getByText("Automation status unavailable")).toHaveCount(0);
    const viewerShell = await (await page.request.get(`${api}/auth/me?shell=1`)).json();
    expect(viewerShell.shell?.approvalAttention ?? null).toBeNull();
    expect(viewerShell.shell?.gmail ?? null).toBeNull();
    expect(JSON.stringify(viewerShell.shell ?? {})).not.toMatch(/pendingDecision|accountLabel|googleConnection/);
    const setlistLink = page.getByTestId("bandmate-gig-view").getByRole("link", { name: "Open setlist" });
    await expect(setlistLink).toHaveAttribute("href", `/setlists/${setlist.id}/stage?from=home`);
    await setlistLink.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp("/setlists/" + setlist.id + "/stage"));
    await expect(page.getByText("Offline set")).toBeVisible();
    await expect(page.getByText("Saved for offline", { exact: true })).toBeVisible();
    const viewerExit = page.getByRole("link", { name: "Exit stage" });
    await expect(viewerExit).toHaveAttribute("href", "/dashboard#bandmate-mode-toggle");
    await viewerExit.press("Enter");
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByTestId("bandmate-gig-view")).toContainText("Offline Hall");
    const viewerRole = (await (await page.request.get(`${api}/auth/me`)).json())
      .memberships.find((row: { artistId: string }) => row.artistId === showId)?.role;
    expect(viewerRole).toBe("viewer");
    await expect(page.getByTestId("bandmate-mode-toggle")).toBeFocused();
    await page.getByTestId("bandmate-mode-toggle").click();
    await expect(page.getByTestId("dashboard-viewer-home")).toBeVisible();
    await expect(page.getByText("The dashboard could not be loaded")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Approve|Send|Adjust Automation Level/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Adjust Automation Level" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Measurable Results Scorecard" })).toHaveCount(0);
    await expect(page.getByTestId("home-hub").getByRole("navigation").locator(":scope > a, :scope > button")).toHaveCount(4);
    expect((await (await page.request.get(`${api}/auth/me`)).json())
      .memberships.find((row: { artistId: string }) => row.artistId === showId)?.role).toBe("viewer");
    await page.goto(`/show-day?eventId=${foreignShow.id}`);
    await expect(page.getByRole("heading", { name: "Foreign Hall" })).toHaveCount(0);
    await page.goto(`/setlists/${foreignSet.id}/stage`);
    await expect(page.getByText("Couldn't load this setlist")).toBeVisible();
    await capture(page, "bandmate-mode-denied.png");

    await db.query('DELETE FROM "ArtistMembership" WHERE "artistId"=$1 AND "operatorId"=$2', [showId, me.operator.id]);
    await page.goto("/dashboard");
    await expect(page.getByText("Offline Hall")).toHaveCount(0);
    await expect(page.getByText("Offline set")).toHaveCount(0);
    await expect(page.getByTestId("bandmate-gig-view")).toHaveCount(0);
    const deniedHome = await page.request.get(`${api}/dashboard/home`, { headers: { "x-artist-id": showId } });
    expect(deniedHome.status()).toBe(403);
    expect(await deniedHome.text()).not.toMatch(/Offline Hall|Offline set|Friday set/);
  } finally {
    await db.query(
      `INSERT INTO "ArtistMembership" ("id", "artistId", "operatorId", "role", "createdAt")
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT ("operatorId", "artistId") DO UPDATE SET role=$4`,
      [`restore-${showId}`, showId, me.operator.id, "owner"]
    );
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3', ["owner", showId, me.operator.id]);
    await db.end();
  }
});

test("switching bands clears the previous gig cache and toggling mode leaves permissions unchanged", async ({ page }) => {
  test.setTimeout(90_000);
  const me = await signIn(page);
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const bandA = await createBand(page, sourceArtistId, `Bandmate A ${Date.now()}`);
  const postA = artistPost(page, bandA);
  const songA = await postA("/songs", { title: "A Opener" });
  const setA = await postA("/setlists", { name: "A set", items: [{ songId: songA.id }] });
  await postA("/events", {
    type: "gig", status: "confirmed", title: "A Hall",
    startsAt: "2030-06-16T01:30:00.000Z", loadInAt: "2030-06-16T00:30:00.000Z",
    timezone: "America/Chicago", locationName: "A Hall", setlistId: setA.id
  });
  const bandB = await createBand(page, bandA, `Bandmate B ${Date.now()}`);
  await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId: bandA } });
  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    for (const role of ["owner", "member", "viewer"]) {
      await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3', [role, bandA, me.operator.id]);
      await page.goto("/dashboard");
      const before = (await (await page.request.get(`${api}/auth/me`)).json())
        .memberships.find((row: { artistId: string }) => row.artistId === bandA)?.role;
      expect(before).toBe(role);
      await openBandmateMode(page);
      expect((await (await page.request.get(`${api}/auth/me`)).json())
        .memberships.find((row: { artistId: string }) => row.artistId === bandA)?.role).toBe(role);
      await page.getByTestId("bandmate-mode-toggle").click();
      expect((await (await page.request.get(`${api}/auth/me`)).json())
        .memberships.find((row: { artistId: string }) => row.artistId === bandA)?.role).toBe(role);
    }
  } finally {
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3', ["owner", bandA, me.operator.id]);
    await db.end();
  }
  await page.goto("/dashboard");
  await openBandmateMode(page);
  await expect(page.getByTestId("bandmate-setlist")).toContainText("A set");
  const before = await (await page.request.get(`${api}/auth/me`)).json();
  const roleBefore = before.memberships.find((row: { artistId: string }) => row.artistId === bandA)?.role;
  await page.getByTestId("bandmate-mode-toggle").click();
  const afterToggle = await (await page.request.get(`${api}/auth/me`)).json();
  expect(afterToggle.memberships.find((row: { artistId: string }) => row.artistId === bandA)?.role).toBe(roleBefore);
  await page.getByRole("combobox", { name: "Band", exact: true }).selectOption(bandB);
  await expect(page.getByRole("heading", { name: "Home" }).locator("..")).toContainText("Bandmate B");
  await expect(page.getByText("A set")).toHaveCount(0);
  await expect(page.getByText("A Hall")).toHaveCount(0);
  await openBandmateMode(page);
  await expect(page.getByTestId("bandmate-gig-view")).toContainText("No confirmed show coming up");
  await page.getByTestId("bandmate-mode-toggle").click();
  const after = await (await page.request.get(`${api}/auth/me`)).json();
  expect(after.memberships.find((row: { artistId: string }) => row.artistId === bandA)?.role).toBe(roleBefore);
  expect(after.memberships.find((row: { artistId: string }) => row.artistId === bandB)?.role).toBe("owner");
  await expectNoHorizontalOverflow(page);
});

test("signing out in another tab hides the open gig even when it arrived with the page", async ({ page, context }) => {
  test.setTimeout(90_000);
  const me = await signIn(page);
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const artistId = await createBand(page, sourceArtistId, `Bandmate Tabs ${Date.now()}`);
  const post = artistPost(page, artistId);
  await post("/events", {
    type: "gig", status: "confirmed", title: "Tab Hall",
    startsAt: "2030-06-16T01:30:00.000Z", loadInAt: "2030-06-16T00:30:00.000Z",
    timezone: "America/Chicago", locationName: "Tab Hall Chicago"
  });
  await page.goto("/dashboard");
  await openBandmateMode(page);
  await expect(page.getByTestId("bandmate-venue")).toContainText("Tab Hall Chicago");
  const otherTab = await context.newPage();
  try {
    await otherTab.goto("/dashboard");
    await expect(otherTab.getByRole("heading", { name: "Home" })).toBeVisible();
    await otherTab.getByRole("button", { name: "Menu", exact: true }).click();
    await otherTab.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(otherTab).toHaveURL("/");
    await expect(page.getByText("Tab Hall Chicago")).toHaveCount(0);
    await expect(page.getByTestId("bandmate-venue")).toHaveCount(0);
    await expect(page.getByTestId("bandmate-gig-view")).toContainText("could not be loaded");
    await expect(page.getByTestId("bandmate-gig-view")).not.toContainText("Showing saved show details");
  } finally {
    await otherTab.close();
  }
});
