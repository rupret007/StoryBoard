import { expect, test } from "@playwright/test";
import { bandAddDays, bandDay, dateTimeLocalToIso, socialWeekContaining } from "@storyboard/shared";
import { createRequire } from "node:module";

const local = createRequire(__filename);
const { requireTestDatabaseUrl } = local("../../../scripts/test-database.mjs");
const { Client } = local("pg");

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("Hey Duder keeps a private revision local and carries a verified read across turns", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const added = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "River Crossing " + Date.now() }
  });
  expect(added.ok()).toBe(true);
  const { artistId } = await added.json();
  const select = async (id: string) => {
    expect((await page.request.post(api + "/auth/session/artist", { headers: { origin }, data: { artistId: id } })).ok()).toBe(true);
  };
  await select(artistId);
  const calls: string[] = [];
  page.on("request", r => {
    const path = new URL(r.url()).pathname;
    if (r.method() === "POST" && /manager|approv|calendar|social|book|publish|send|draft/.test(path)) calls.push(path);
  });
  const year = String(new Date().getUTCFullYear() + 1);
  const input = page.locator("#storyboard-question");
  const panel = page.locator('section[aria-labelledby="ask-storyboard-heading"]');
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  const body = panel.getByRole("textbox", { name: "Pitch draft", exact: true });
  const shot = async (name: string) => {
    await panel.evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/hey-" + name + ".png" });
  };
  try {
    await page.goto("/duder");
    await expect(panel.getByRole("heading", { name: "Hey Duder" })).toBeInViewport();
    await expect(input).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("connect-gmail-banner")).not.toBeVisible();
    const setup = page.getByText("Email · Optional");
    await setup.click();
    await expect(page.getByTestId("connect-gmail-banner")).toBeVisible();
    await setup.click();
    await expect(panel).toContainText("River Crossing");
    await expect(panel.getByRole("link", { name: "Open saved band chat" })).toHaveAttribute("href", "#saved-duder-chat");
    await expect(page.locator("#saved-duder-chat")).toHaveCount(1);
    console.log("Hey Duder input", await input.boundingBox());
    await page.screenshot({ path: "e2e-artifacts/mobile-390/hey-entry.png" });
    const large = await page.addStyleTag({ content: "html{font-size:200%!important}" });
    await expect.soft(input).toBeInViewport({ ratio: 1, timeout: 2000 });
    expect.soft((await input.boundingBox())!.width).toBeGreaterThanOrEqual(220);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/hey-large-entry.png" });
    await input.fill("Next show?");
    await expect(button("Ask")).toBeEnabled();
    expect(await button("Ask").evaluate(button => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 2));
    })).toBe(true);
    await large.evaluate(el => { el.parentNode?.removeChild(el); });
    const goal = "Hey, Duder! Find us a Friday or Saturday opening slot in OKC in March " + year;
    await input.fill(goal);
    await input.press("Enter");
    await expect(body).toHaveValue(/Friday or Saturday/);
    const edit = panel.getByRole("textbox", { name: "Change this plan" });
    await body.fill("Keep my personal edit");
    await edit.fill("Actually, Saturdays only");
    await button("Update draft").click();
    await expect.soft(edit).toBeFocused({ timeout: 1000 });
    await expect(body).toHaveValue(new RegExp("opening slot in Oklahoma City on a Saturday in March " + year));
    await expect(body).not.toHaveValue(/Friday/);
    await shot("revision");
    const zoom = await page.addStyleTag({ content: "html{font-size:200%!important}" });
    const update = panel.getByRole("status").filter({ hasText: "Updated the opening pitch" });
    await update.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    expect((await update.boundingBox())!.width).toBeGreaterThanOrEqual(220);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/hey-large-revision.png" });
    await zoom.evaluate(el => { el.parentNode?.removeChild(el); });
    await edit.fill("except the first Saturday and send it");
    await button("Update draft").click();
    await expect(panel).toContainText("I kept your draft");
    await expect(body).not.toHaveValue(/Friday/);
    await button("Undo change").click();
    await expect.soft(edit).toBeFocused({ timeout: 1000 });
    await expect(body).toHaveValue("Keep my personal edit");
    expect(calls).toEqual(["/manager/ask"]);
    await page.goto("/duder");
    await expect(body).toHaveCount(0);
    await button("Who hasn’t answered?").click();
    await expect(panel).toContainText("No verified open pitches found at least 7 days old");
    await expect.soft(panel.getByRole("status")).toBeFocused({ timeout: 1000 });
    await input.fill("What about 10 days?");
    await input.press("Enter");
    await expect(panel).toContainText("No verified open pitches found at least 10 days old");
    await panel.locator("summary").filter({ hasText: "Earlier on this page" }).click();
    await expect(panel.getByText("Who hasn’t answered?", { exact: true })).toBeVisible();
    await shot("history");
    expect(calls).toEqual(Array(3).fill("/manager/ask"));
    await panel.locator("summary").filter({ hasText: "Earlier on this page" }).click();
    await input.fill("What about two weeks?");
    await input.press("Enter");
    await expect(panel).toContainText("14 days old");
    await input.fill("What about two months?");
    await input.press("Enter");
    await expect(panel.getByRole("alert")).toContainText("365");
    await expect(panel).toContainText("14 days old");
    expect(calls).toEqual(Array(4).fill("/manager/ask"));
    await input.fill("What about the last month?");
    await input.press("Enter");
    await expect(panel.getByRole("alert")).toContainText("365");
    expect(calls).toEqual(Array(4).fill("/manager/ask"));
    await input.fill("What about 1000 days?");
    await input.press("Enter");
    await expect(panel.getByRole("alert")).toContainText("365");
    expect.soft(calls).toEqual(Array(4).fill("/manager/ask"));
    await page.route("**/manager/ask", route => route.abort(), { times: 1 });
    await input.fill("What about 9 days?");
    await input.press("Enter");
    await expect(panel.getByRole("alert")).toContainText("latest records");
    await expect(input).toHaveValue("What about 9 days?");
    await expect(panel).toContainText("14 days old");
    await shot("retry");
    await input.press("Enter");
    await expect(panel).toContainText("9 days old");
    // A different tab may change the session artist while this page is still open.
    const db = new Client({ connectionString: requireTestDatabaseUrl() });
    await db.connect();
    try {
      await select(sourceArtistId);
      const changed = await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3 AND role=$4',
        ["viewer", artistId, me.operator.id, "owner"]);
      expect(changed.rowCount).toBe(1);
      const denied = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/manager/ask"));
      await input.fill("What about 8 days?");
      await input.press("Enter");
      expect((await denied).status()).toBe(403);
      await expect(panel.getByRole("alert")).toBeVisible();
      await shot("denied");
      await expect(panel).not.toContainText("9 days old");
      await expect(panel).not.toContainText("Earlier on this page");
      await expect(input).toHaveValue("");
    } finally {
      await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3',
        ["owner", artistId, me.operator.id]);
      await db.end();
      await select(artistId);
    }
    await page.reload();
    await button("Who hasn’t answered?").click();
    await expect(panel).toContainText("7 days old");
    await expect(panel.getByRole("status")).toBeFocused();
    const switcher = page.getByRole("combobox", { name: "Band", exact: true });
    await switcher.selectOption(sourceArtistId);
    await expect(switcher).toHaveValue(sourceArtistId);
    await expect(panel).not.toContainText("River Crossing");
    await expect(panel).not.toContainText("7 days old");
    await expect(input).toHaveValue("");
  } finally {
    await select(sourceArtistId);
  }
});

test("Home clears a stale answer if the next question fails", async ({page}) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  await page.goto("/dashboard");
  const panel = page.locator('section[aria-labelledby="ask-storyboard-heading"]');
  const input = panel.locator("#storyboard-question");
  await input.fill("Who hasn't answered?");
  await input.press("Enter");
  await expect(panel).toContainText("Pitches sent at least 7 days ago");
  await input.fill("What about two months?");
  await input.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("365");
  await expect.soft(panel).not.toContainText("Pitches sent at least 7 days ago", { timeout: 1000 });
  await input.fill("What about the last two weeks?");
  await input.press("Enter");
  await expect(panel).toContainText("Pitches sent at least 14 days ago");
  await page.route("**/manager/ask", route => route.abort(), { times: 1 });
  await input.fill("What about 9 days?");
  await input.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("latest records");
  await expect(panel).not.toContainText("Pitches sent at least 14 days ago");
  const retry = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/manager/ask"));
  await input.press("Enter");
  expect((await retry).postDataJSON()).toEqual({ question: "Which venues haven't replied in 9 days?" });
  await expect(panel).toContainText("Pitches sent at least 9 days ago");
  await page.route("**/manager/ask", route => route.abort(), { times: 1 });
  await input.fill("What's our next show?");
  await input.press("Enter");
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel).not.toContainText("Pitches sent at least 9 days ago");
});

test("weekend promotion lets the band open either show’s promotion kit", async ({ page }) => {
  const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
  const origin = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const added = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Weekend Lights " + Date.now() }
  });
  expect(added.ok()).toBe(true);
  const { artistId } = await added.json();
  const headers = { origin, "x-artist-id": artistId };
  expect((await page.request.post(api + "/auth/session/artist", { headers, data: { artistId } })).ok()).toBe(true);
  const timezone = "America/Chicago";
  const today = bandDay(new Date(), timezone);
  const { weekEnd } = socialWeekContaining(today);
  // On Saturday or Sunday, ask for next weekend so both starts are still ahead.
  const next = today >= bandAddDays(weekEnd, -1);
  const sunday = bandAddDays(weekEnd, next ? 7 : 0);
  async function show(title: string, offset: number) {
    const start = dateTimeLocalToIso(bandAddDays(sunday, offset) + "T20:00", timezone);
    if (!start.ok) throw new Error(start.message);
    const response = await page.request.post(api + "/events", { headers, data: {
      title, locationName: title, type: "gig", status: "confirmed", startsAt: start.value, timezone
    } });
    expect(response.ok(), await response.text()).toBe(true);
    return { title, id: (await response.json()).id };
  }
  const shows = [await show("Copper Hall", -1), await show("River Room", 0)];
  await show("Monday Club", 1);
  await page.goto("/duder");
  const panel = page.locator('section[aria-labelledby="ask-storyboard-heading"]');
  async function ask() {
    await panel.locator("#storyboard-question").fill(`Help us promote our shows ${next ? "next" : "this"} weekend`);
    await panel.getByRole("button", { name: "Ask", exact: true }).click();
  }
  await ask();
  for (const [index, show] of shows.entries()) {
    const link = panel.getByRole("link", { name: new RegExp(show.title) });
    await expect(link).toHaveAttribute("href", "/operations/events/" + show.id + "/promotion");
    await expect(link).toContainText(index === 0 ? "Sat" : "Sun");
  }
  await expect(panel).not.toContainText("Monday Club");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/hey-weekend-promotion.png" });
  for (const show of shows) {
    if (show !== shows[0]) {
      await page.goto("/duder");
      await ask();
    }
    await panel.getByRole("link", { name: new RegExp(show.title) }).click();
    await expect(page.locator("[data-promotion-preview] header")).toContainText(show.title);
  }
});
