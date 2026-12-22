import { expect, test } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

test("Home hub scopes questions and verified results and fits a phone", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Test Band Home ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web }, data: { artistId }
  });
  expect(selected.ok(), await selected.text()).toBe(true);

  const hub = page.getByTestId("home-hub");
  const actions = hub.getByRole("navigation");
  const question = hub.getByRole("textbox");
  const replies = actions.getByRole("button", { name: "Check Email & Social Replies" });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /manager\/ask|approve|prepare|send|publish/.test(request.url())) writes.push(request.url());
  });
  await page.goto("/dashboard");
  await expect(hub.getByRole("heading", { name: "Ask Duder" })).toBeVisible();
  await expect(actions.locator(":scope > a, :scope > button")).toHaveCount(4);
  for (const action of await actions.locator(":scope > a, :scope > button").all()) {
    await expect(action).toBeInViewport({ ratio: 1 });
  }
  const results = hub.getByRole("region", { name: "Measurable Results Scorecard" });
  await expect(results).toBeInViewport();
  await expect(results.locator("strong")).toHaveText(["0", "0", "0", "0", "Not tracked yet", "0"]);
  await expect(hub.locator("#home-automation dd")).toHaveText(["Approve first", "Approve first", "Approve first"]);
  expect(writes).toEqual([]);
  const undersized = await page.locator("main, [data-app-chrome]")
    .locator("a:visible, button:visible, input:visible, select:visible, summary:visible")
    .evaluateAll((controls) => controls.flatMap((control) => {
      const { width, height } = control.getBoundingClientRect();
      return width < 44 || height < 44 ? [{ label: control.getAttribute("aria-label") || control.textContent, width, height }] : [];
    }));
  expect(undersized).toEqual([]);
  await replies.click();
  const dialog = hub.getByRole("dialog", { name: "Check replies" });
  await expect(dialog).toBeVisible();
  for (const control of await hub.locator("a:visible, button:visible, input:visible").all()) {
    const box = await control.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press("Escape");
  await expect(replies).toBeFocused();
  const answer = "Your next rehearsal needs a date.";
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/manager/ask", async (route) => {
    expect(route.request().headers()["x-artist-id"]).toBe(artistId);
    await pending;
    await route.fulfill({ json: { bandName: "Band", answer, citations: [],
      proposal: { kind: "campaign_follow_up", recipientId: "pending", label: "Prepare draft" } } });
  });
  await question.fill("What needs my attention?");
  await question.press("Enter");
  await expect(hub.getByRole("button", { name: "Checking…" })).toBeDisabled();
  await expect(question).toBeDisabled();
  await hub.locator("form").evaluate((form: HTMLFormElement) => form.requestSubmit());
  release();
  await expect(hub.getByText(answer)).toBeVisible();
  await expect(hub.getByRole("button", { name: "Prepare draft" })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  for (const [label, href] of [
    ["Start Social Campaign", "/social?tab=week"], ["Find City Venues & Promoters", "/booking?tab=venues"],
    ["Booking email", "/booking?tab=replies"], ["Social comments and messages", "/social?tab=inbox"],
    ["Adjust Automation Level", "/settings#controlled-automation"]
  ] as const) {
    if (href.endsWith("replies") || href.endsWith("inbox")) await replies.click();
    await actions.getByRole("link", { name: label, exact: true }).click();
    await expect(page).toHaveURL(web + href);
    if (href.startsWith("/settings")) await expect(page.getByTestId("controlled-automation")).toBeVisible();
    await page.goto("/dashboard");
  }

  const headers = { origin: web, "x-artist-id": artistId };
  expect((await page.request.post(api + "/automation/pause", { headers })).ok()).toBe(true);
  const { createRequire } = await import("node:module");
  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    await db.query(`INSERT INTO "BandEvent" (id,"artistId",type,status,title,"updatedAt") VALUES
      ($1,$1,'gig','confirmed','Club show',NOW()), ($2,$1,'gig','completed','Sample data',NOW())`, [artistId, "sample-" + artistId]);
    for (const role of ["member", "viewer"]) {
      await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3', [role, artistId, me.operator.id]);
      await page.reload();
      if (role === "viewer") {
        await expect(results).toHaveCount(0);
        await expect(hub.locator("#home-automation")).toHaveCount(0);
        await expect(hub.getByRole("link", { name: "View Setlists" })).toHaveAttribute("href", "/setlists");
      } else {
        await expect(results.getByText("1", { exact: true })).toHaveCount(1);
        await expect(hub.getByText("Channel automation paused")).toBeVisible();
        await expect(hub.locator("dd")).toHaveText(["Paused", "Paused", "Paused"]);
        await expect(hub.getByText("View Automation")).toBeVisible();
      }
      await expect(hub.locator('a[href*="controlled-automation"]')).toHaveCount(0);
      await expect(question).toHaveCount(role === "viewer" ? 0 : 1);
    }
  } finally {
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3', ["owner", artistId, me.operator.id]);
    await db.end();
  }
  await page.reload();
  await question.fill("Private band question");
  await question.press("Enter");
  await expect(hub.getByText(answer)).toBeVisible();
  const switcher = page.getByRole("combobox", { name: "Band", exact: true });
  const original = me.currentArtistId ?? me.memberships[0].artistId;
  await switcher.selectOption(original);
  await expect(switcher).toHaveValue(original);
  await expect(hub.getByText(answer)).toHaveCount(0);
  await expect(hub.locator('input[value="Private band question"]')).toHaveCount(0);
  await switcher.selectOption(artistId);
  await expect(question).toHaveValue("");
  await expect(dialog).toBeHidden();
  await expect(hub.getByText(answer)).toHaveCount(0);
});
