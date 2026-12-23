import { expect, test, type Locator, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const title = "The Hallway Session";
const hook = "Our amp took a snow day.";
const revision = "The neighbors asked for an encore.";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, timezoneId: "Asia/Tokyo" });

async function openLaunch(page: Page) {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Hallway Parade " + Date.now() }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { artistId } = await created.json();
  expect((await page.request.post(api + "/auth/session/artist", { headers: { origin }, data: { artistId } })).ok()).toBe(true);

  // No connected accounts, shows or uploads. In particular, a draft must never call
  // the usual /social/drops path because a standing rule could send a teaser early.
  const forbidden: string[] = [];
  await page.route(/^https?:/, route => {
    const request = route.request();
    const url = new URL(request.url());
    if ([new URL(api).origin, new URL(origin).origin].includes(url.origin) && ["GET", "HEAD", "OPTIONS"].includes(request.method())) return route.continue();
    forbidden.push(request.method() + " " + url.origin + url.pathname);
    return route.abort();
  });
  await page.goto("/social?tab=launch");
  const panel = page.getByTestId("video-launch");
  await expect(page.getByRole("tab", { name: "Video launch" })).toHaveAttribute("aria-selected", "true");
  await expect(panel).toBeVisible();
  await page.clock.setFixedTime(new Date("2032-12-20T22:55:00Z"));
  const field = (key: string) => panel.getByTestId("launch-" + key);
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  const capture = async (name: string, anchor: Locator) => {
    await anchor.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(anchor).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const controls = "button:visible, select:visible, textarea:visible, input:not([type=checkbox]):visible, label:has(input[type=checkbox]):visible";
    for (const item of await panel.locator(controls).all()) {
      const box = await item.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
    const png = await page.screenshot({ path: "e2e-artifacts/mobile-390/video-launch-" + name + ".png", scale: "css" });
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([390, 844]);
  };
  await field("title").fill(title);
  await field("hook").fill(hook);
  await field("link").fill("@HallwayParade");
  await field("local").fill("2032-12-20T17:00");
  await expect(field("time-issue")).toContainText(/time zone/i);
  await field("zone").selectOption("America/Chicago");
  await expect(field("embargo")).toContainText(/5:00\s*PM CST \(America\/Chicago\)/i);
  await expect(field("personal")).not.toBeChecked();
  return { panel, field, button, capture, forbidden };
}

test("a phone launch catches the wrong profile and stale copy before owner review, without sending", async ({ page }) => {
  const { panel, field, button, capture, forbidden } = await openLaunch(page);
  await field("personal").press("Space");
  await expect(field("personal")).toBeChecked();
  await capture("plan", field("hook"));
  await button("Draft launch copy").press("Enter");
  const versions = ["description", "facebook", "instagram", "share"];
  const drafts = await Promise.all(versions.map(key => field(key).inputValue()));
  for (const text of drafts) expect(text).toContain(hook);
  expect(new Set(drafts).size).toBe(4);
  const custom = "One take on the stairs. " + hook;
  await field("instagram").fill(custom);
  await field("external").fill("Outside draft. " + hook);
  await page.getByRole("tab", { name: "Compose", exact: true }).press("Enter");
  await expect(panel).toBeHidden();
  await page.getByRole("tab", { name: "Video launch" }).press("Enter");
  await expect(field("instagram")).toHaveValue(custom);

  await button("Review checks").press("Enter");
  const profiles = { youtube: "@HallwayParade", instagram: "@hallway.parade", facebook: "Hallway Parade", personal: "Member account" };
  for (const [key, profile] of Object.entries(profiles)) {
    await field(key + "-intended").fill(profile);
    await field(key + "-observed").fill(key === "facebook" ? "Unrelated account" : profile);
  }
  const checks = [...Object.keys(profiles).map(key => key + "-clear"), "teaser", "sharing", "external-checked"];
  await expect(field("facebook-clear")).toBeDisabled();
  for (const key of checks) if (key !== "facebook-clear") await field(key).press("Space");
  // Other destinations can be checked, but a different profile still blocks the owner brief.
  await expect(field("issues")).toContainText(/Facebook needs matching/i);
  await capture("blocked", field("issues"));
  await button("Review brief").press("Enter");
  await expect(button("Copy checked brief")).toBeDisabled();
  await button("Checks").press("Enter");
  for (const side of ["intended", "observed"]) await field("facebook-" + side).fill("https://example.invalid/profile");
  const profile = panel.getByRole("group", { name: "Facebook", exact: true });
  await expect(profile.getByRole("alert")).toContainText("instead of a link");
  await expect(field("facebook-clear")).toBeDisabled();
  await field("facebook-intended").fill(profiles.facebook);
  await field("facebook-observed").fill(profiles.facebook);
  await expect(field("facebook-clear")).toBeEnabled();
  await expect(field("facebook-clear")).not.toBeChecked();
  await expect(field("sharing")).not.toBeChecked();
  for (const key of checks) if (!(await field(key).isChecked())) await field(key).press("Space");
  await expect(field("issues")).toContainText("Ready for owner review");
  await button("Review brief").press("Enter");
  await field("reviewed").press("Space");
  await expect(button("Copy checked brief")).toBeEnabled();

  await button("Idea").press("Enter");
  await field("hook").fill(revision);
  await button("Draft launch copy").press("Enter");
  await expect(field("changed")).toContainText(/confirmations were cleared/i);
  for (const key of ["description", "facebook", "share"]) {
    expect(await field(key).inputValue()).toContain(revision);
    expect(await field(key).inputValue()).not.toContain(hook);
  }
  await expect(field("instagram")).toHaveValue(custom);
  await expect(field("old")).toHaveValue("");
  await expect(field("matches")).toContainText(/Instagram/i);
  await expect(field("matches")).toContainText(/external/i);
  await capture("revision", field("matches"));
  await field("instagram").fill(custom.replace(hook, revision));
  await field("external").fill("Outside draft. " + revision);
  await button("Review checks").press("Enter");
  for (const key of checks) await expect(field(key)).not.toBeChecked();
  for (const key of checks) await field(key).press("Space");
  await expect(field("issues")).toContainText("Not approved, scheduled or posted.");
  await button("Review brief").press("Enter");
  await expect(field("reviewed")).not.toBeChecked();
  const copy = button("Copy checked brief");
  await expect(copy).toBeDisabled();
  const preview = await field("preview").inputValue();
  expect(preview).toContain(revision);
  expect(preview).not.toContain(hook);
  expect(preview).toContain("America/Chicago");
  expect(preview).toMatch(/5:00\s*PM CST/i);
  expect(preview).toContain("Optional member share");
  expect(preview).toContain(custom.replace(hook, revision));
  expect(preview).not.toContain("Outside draft");
  await field("reviewed").press("Space");
  await expect(copy).toBeEnabled();
  await capture("owner", field("reviewed"));

  // The clipboard can fail on mobile. Keep the exact preview available for manual copying.
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    configurable: true, value: { writeText: async () => { throw new Error("Denied"); } }
  }));
  await copy.press("Enter");
  await expect(field("copy-status")).toContainText(/select the text/i);
  await expect(field("preview")).toHaveValue(preview);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    configurable: true, value: { writeText: async (text: string) => { document.body.dataset.copied = text; } }
  }));
  await copy.press("Enter");
  await expect(field("copy-status")).toContainText(/copied/i);
  expect(await page.evaluate(() => document.body.dataset.copied)).toBe(preview);
  await page.evaluate(() => { delete document.body.dataset.copied; });
  await page.clock.setFixedTime(new Date("2032-12-20T23:01:00Z"));
  await copy.press("Enter");
  await expect(copy).toBeDisabled();
  await expect(field("preview")).toHaveCount(0);
  await expect(field("issues")).toContainText(/time has passed/i);
  expect(await page.evaluate(() => document.body.dataset.copied)).toBeUndefined();
  expect(forbidden).toEqual([]);
});

test("a launch without personal sharing keeps private copy and profiles out of the assistant prompt", async ({ page }) => {
  const { field, button, forbidden } = await openLaunch(page);
  await field("local").fill("2033-03-13T02:30");
  await expect(field("time-issue")).toContainText("does not exist");
  await field("local").fill("2033-11-06T01:30");
  await expect(field("time-issue")).toContainText("occurs twice");
  await field("hook").fill("One more take. Contact editor@example.invalid. access_token=syntheticTestValue");
  await button("Draft launch copy").press("Enter");
  await expect(field("share")).toHaveCount(0);
  await field("facebook").fill("Private caption for the band.");
  await field("external").fill("External version for review.");
  await button("Review checks").press("Enter");
  await expect(field("personal-intended")).toHaveCount(0);
  await field("facebook-intended").fill("Private profile");
  await expect(field("custom")).not.toBeChecked();
  await button("Review brief").press("Enter");
  await button("Assistant prompt").press("Enter");
  const prompt = await field("preview").inputValue();
  expect(prompt).toContain(title);
  expect(prompt).toContain("Do not post");
  expect(prompt).toContain("[redacted]");
  expect(prompt).toContain("One more take.");
  expect(prompt).not.toMatch(/editor@example|syntheticTestValue|HallwayParade|Private caption|Private profile|External version/i);
  expect(await page.evaluate(() => [localStorage, sessionStorage].some(storage =>
    Object.values(storage).some(value => String(value).includes("Private caption for the band."))))).toBe(false);
  await button("Owner review").press("Enter");
  await expect(button("Copy checked brief")).toBeDisabled();
  await button("Reset draft").press("Enter");
  await button("Clear draft").press("Enter");
  await expect(field("title")).toHaveValue("");
  await expect(field("hook")).toHaveValue("");
  expect(forbidden).toEqual([]);
});

test("desktop revisions check each completed opening, including an edited title and a second change", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { field, button, forbidden } = await openLaunch(page);
  await button("Draft launch copy").click();
  await field("external").fill("Outside version. " + hook);
  await field("new").fill(revision);
  await expect(field("matches")).toContainText("external draft");
  await field("external").fill("Outside version. " + revision);
  await expect(field("matches")).not.toContainText("Old wording");
  await field("facebook").fill(title + " " + revision);
  await button("Idea").click();
  await field("title").fill("From the roof");
  await field("hook").fill("Play it for the whole block.");
  await button("Draft launch copy").click();
  await expect(field("matches")).toContainText("external draft");
  await expect(field("matches")).toContainText("Facebook");
  await expect(field("old")).toHaveValue("");
  await field("matches").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "e2e-artifacts/video-launch-desktop.png", scale: "css" });
  await button("Brief").click();
  await expect(field("embargo")).toBeVisible();
  await page.getByRole("tab", { name: "Compose", exact: true }).click();
  await page.clock.setFixedTime(new Date("2032-12-20T23:00:00Z"));
  await page.getByRole("tab", { name: "Video launch" }).click();
  await expect(field("embargo")).toHaveCount(0);
  await expect(field("issues")).toContainText(/time has passed/i);
  expect(forbidden).toEqual([]);
});

test("a phone can locate the retired one-word title without exposing the rest of an outside draft", async ({ page }) => {
  const { field, button, capture, forbidden } = await openLaunch(page);
  await field("title").fill("Live");
  await button("Draft launch copy").click();
  await field("external").fill("Come see us live tonight.");
  await button("Idea").click();
  await field("title").fill("Asia-Pacific Tour: Instrumental");
  await field("hook").fill("Wrong key = jazz");
  await button("Draft launch copy").click();
  await expect(field("matches")).toContainText("Check “live”");
  await expect(field("matches")).not.toContainText("tonight");
  await capture("one-word", field("matches"));
  await button("Brief").click();
  await button("Assistant prompt").click();
  await expect(field("preview")).toHaveValue(/Asia-Pacific Tour: Instrumental/);
  await expect(field("preview")).toHaveValue(/Wrong key = jazz/);
  await expect(field("preview")).not.toHaveValue(/tonight/);
  expect(forbidden).toEqual([]);
});

test("phone drafts give fans YouTube search wording and catch a pasted local profile tag", async ({ page }) => {
  const { field, button, capture, forbidden } = await openLaunch(page);
  await field("personal").press("Space");
  await button("Draft launch copy").click();
  const search = "Search YouTube for “HallwayParade · The Hallway Session”";
  for (const id of ["instagram", "facebook", "share"]) {
    const text = await field(id).inputValue();
    expect(text).toContain(search);
    expect(text).not.toContain("@");
  }
  const edited = hook + " Watch the full video on YouTube at @HallwayParade. Thanks @Ari!";
  await field("instagram").fill(edited);
  await expect(field("mention-instagram")).toContainText("Instagram");
  await expect(field("instagram")).toHaveValue(edited);
  await capture("channel-warning", field("mention-instagram"));
  await button("Review checks").click();
  await expect(field("issues")).toContainText("local profile");
  await button("Copy").click();
  await field("instagram").fill(hook + " " + search + ". Thanks @Ari!");
  await expect(field("mention-instagram")).toHaveCount(0);
  await capture("channel-fixed", field("instagram"));
  await button("Review checks").click();
  await expect(field("issues")).not.toContainText("local profile");
  expect(forbidden).toEqual([]);
});
