import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");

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
