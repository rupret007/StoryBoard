import { expect, test, type Request } from "@playwright/test";
import { appVersion } from "../src/lib/app-version";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

test.use({ hasTouch: true });

test("plays a saved set on a phone and restores the stage position after reload", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: {
      sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId,
      name: `Test Band Stage ${Date.now()}`
    }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  async function post(path: string, data: object) {
    const response = await page.request.post(`${api}${path}`, { headers: { origin: web, "x-artist-id": artistId }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }

  const opener = await post("/songs", { title: "Example Opener", musicalKey: "Am", bpm: 120, leadVocalist: "Test Member" });
  const closer = await post("/songs", { title: "Example Closer" });
  const setlist = await post("/setlists", {
    name: "Example Set",
    items: [
      { songId: opener.id },
      { itemType: "break", label: "Example Break" },
      { songId: closer.id }
    ]
  });

  await page.goto("/operations?tab=music");
  await page.getByRole("button", { name: "Edit song Example Opener" }).click();
  const lyrics = `Example opening verse\n${"ExampleLongWord".repeat(40)}`;
  await page.getByLabel("Lyrics or notes for the stage (optional)").fill(lyrics);
  await page.getByRole("button", { name: "Save song" }).click();
  await expect(page.getByRole("button", { name: "Edit song Example Opener" })).toBeVisible();
  const builder = page.getByTestId(`setlist-${setlist.id}`);
  await builder.locator("summary").click();
  await builder.getByRole("link", { name: "Stage mode" }).click();

  await expect(page.getByText("1 / 3", { exact: true })).toBeVisible();
  await expect(page.getByText("Next song · Example Closer")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Example Opener" })).toBeVisible();
  const stageLyrics = page.getByText("Example opening verse", { exact: false });
  await expect(stageLyrics).toBeVisible();
  await expect(stageLyrics).toHaveCSS("white-space", "pre-wrap");
  const openReport = page.getByRole("button", { name: "Report a problem" });
  const report = page.getByRole("dialog", { name: "Report a problem" });
  for (const dismiss of ["Escape", "Close"]) {
    await openReport.tap();
    await expect(report.getByLabel("Report text")).toHaveValue(/Page: \/setlists\/\[id\]\/stage\n/);
    await report.getByRole("button", { name: "Copy text" }).press("ArrowRight");
    await expect(page.getByText("1 / 3", { exact: true })).toBeVisible();
    if (dismiss === "Escape") await page.keyboard.press("Escape");
    else await report.getByRole("button", { name: "Close" }).tap();
    await page.keyboard.press("Space");
    await expect(report).toBeHidden();
    await expect(page.getByText("2 / 3", { exact: true })).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByText("1 / 3", { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Increase text size" }).click();
  await expect(stageLyrics).toHaveCSS("font-size", "30px");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("2 / 3", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Example Break" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/#3$/);
  await page.reload();
  await expect(page.getByText("3 / 3", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Example Closer" })).toBeVisible();
  await page.getByRole("button", { name: "Prev" }).click();
  await page.keyboard.press("ArrowLeft");
  await expect(stageLyrics).toHaveCSS("font-size", "30px");
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole("button", { name: "Next" })).toBeInViewport();
  await page.keyboard.press("Space");
  await expect(page.getByText("2 / 3", { exact: true })).toBeVisible();
  await page.keyboard.press("PageDown");
  await expect(page.getByText("3 / 3", { exact: true })).toBeVisible();
});

test("offline reload keeps the packet, running order and inline lyrics", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Offline Band ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  async function create(path: string, data: object) {
    const response = await page.request.post(`${api}${path}`, {
      headers: { origin: web, "x-artist-id": artistId }, data
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const song = await create("/songs", { title: "Signal Lost", lyrics: "Light the room with a match" });
  const set = await create("/setlists", {
    name: "Tonight at the Hall", status: "active",
    items: [{ songId: song.id }, { itemType: "break", label: "Change guitars" }]
  });
  const gig = await create("/events", {
    type: "gig", status: "confirmed", title: "Hall show", setlistId: set.id,
    startsAt: "2030-06-16T01:00:00Z", timezone: "UTC", parkingNotes: "Use the west gate"
  });
  async function checkOfflineReport(route: string) {
    const open = page.getByRole("button", { name: "Report a problem" });
    await expect(open).toBeVisible();
    const requests: string[] = [];
    const track = (request: Request) => requests.push(request.url());
    page.on("request", track);
    await open.tap();
    const dialog = page.getByRole("dialog", { name: "Report a problem" });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    const expected = `Problem report\nPage: ${route}\nVersion: ${appVersion}\n\nWhat went wrong?`;
    await expect(dialog.getByLabel("Report text")).toHaveValue(expected);
    await page.screenshot({ path: `e2e-artifacts/mobile-390/report-offline-${route.split("/")[1]}.png` });
    await dialog.getByRole("button", { name: "Copy text" }).tap();
    await expect(dialog.getByRole("status")).toContainText("Copied.");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    await dialog.getByRole("button", { name: "Close" }).tap();
    await expect(dialog).toBeHidden();
    page.off("request", track);
    expect(requests).toEqual([]);
  }
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const stage = `/setlists/${set.id}/stage`;
  const packet = `/show-day?eventId=${gig.id}`;
  await page.goto(stage);
  await expect(page.getByText("Saved for offline")).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText("Offline — showing saved setlist")).toBeVisible();
  // Prove a cold reload works independently of the old in-page fallback.
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("storyboard:stage-setlist:")) localStorage.removeItem(key);
    }
  });
  expect((await page.reload())?.fromServiceWorker()).toBe(true);
  await expect(page.getByTestId("stage-offline-copy")).toBeVisible();
  await checkOfflineReport("/setlists/[id]/stage");
  await expect(page.getByText("Tonight at the Hall")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Signal Lost" })).toBeVisible();
  await expect(page.getByText("Light the room with a match")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Change guitars" })).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("Saved for offline")).toBeVisible();

  await page.goto(packet);
  await expect(page.getByText("Saved for offline")).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/Offline — showing saved packet/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Hall show" })).toBeVisible();
  await expect(page.getByText("Use the west gate")).toBeVisible();
  await checkOfflineReport("/show-day");
  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("show-day-live-tools")).toBeHidden();
  await expect(page.getByTestId("show-day-timeline")).toBeVisible();
  await expect(page.getByTestId("show-day-settlement")).toBeVisible();
  const pdf = await page.pdf({ format: "Letter" });
  expect(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
  await page.emulateMedia({ media: "screen" });
  await page.getByRole("link", { name: "Open Stage mode" }).click();
  await expect(page.getByText("Light the room with a match")).toBeVisible();
  await page.getByRole("button", { name: "Show packet" }).click();
  await expect(page.getByTestId("show-packet")).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".stage-packet")).toHaveCSS("position", "static");
  await page.evaluate(async () => { await document.fonts.ready; });
  const stagePdf = await page.pdf({ format: "Letter" });
  expect(stagePdf.toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(1);

  await page.emulateMedia({ media: "screen" });
  await context.setOffline(false);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL("/");
  await context.setOffline(true);
  await page.goto(packet);
  await expect(page.getByText(/No current copy/)).toBeVisible();
  await expect(page.getByText("Use the west gate")).toHaveCount(0);
  await context.setOffline(false);
});
