import { reviewApproval } from "./approval-review";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
// `pnpm --filter @storyboard/web` runs Playwright with this package as cwd.
const artifactDir = path.resolve(process.cwd(), "e2e-artifacts/mobile-390");
const tapPx = 44;
const pitchVersionSummary = /No saved versions|current$/;

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  timezoneId: "UTC"
});

test("band-manager views fit a 390 by 844 phone", async ({ page }) => {
  test.setTimeout(120_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const location = message.location();
    consoleErrors.push(`${message.text()} (${location.url})`);
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await mkdir(artifactDir, { recursive: true });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId, name: "Mobile Visual Band" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers,
    data: { artistId }
  });
  expect(selected.ok(), await selected.text()).toBe(true);

  const post = async (pathname: string, data: Record<string, string>) => {
    const result = await page.request.post(`${api}${pathname}`, { headers, data });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  };
  await page.goto("/dashboard");
  const hub = page.getByTestId("home-hub");
  await expect(hub.getByText("Not tracked yet")).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, "00-empty-home.png") });
  await hub.getByRole("button", { name: "Check Email & Social Replies" }).click();
  await expect(hub.getByRole("dialog")).toBeVisible();
  await page.screenshot({ path: path.join(artifactDir, "00-replies.png") });
  await page.keyboard.press("Escape");
  await post("/venues", { name: "Example Visual Hall", city: "Example City" });
  const event = await post("/events", {
    type: "gig",
    title: "Example Visual Show",
    startsAt: "2030-06-16T01:00:00Z",
    timezone: "UTC",
    locationName: "Example Visual Hall"
  });
  // An overdue task makes Today render its overdue card and "Open tasks" link.
  await post("/tasks", {
    title: "Example overdue task",
    dueAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
  });
  drain(consoleErrors, pageErrors, "sign-in");

  const views: { slug: string; path: string; ready: Locator }[] = [
    {
      slug: "01-today",
      path: "/dashboard",
      ready: page.getByRole("heading", { name: "Needs you", exact: true })
    },
    {
      slug: "02-deals-offers",
      path: "/booking-inbox",
      ready: page.getByRole("heading", { name: "Offers and deals", exact: true })
    },
    {
      slug: "03-shows",
      path: "/operations?tab=events",
      ready: page.getByTestId("ops-show-control-action").getByRole("heading", { name: "Example Visual Show", exact: true, level: 2 })
    },
    {
      slug: "04-show-day",
      path: `/operations/events/${event.id}`,
      ready: page.getByRole("heading", { name: "Example Visual Show", exact: true })
    },
    {
      slug: "05-advance-settlement",
      path: "/operations?tab=deals",
      ready: page.getByRole("heading", { name: "Advance packet", exact: true })
    },
    {
      slug: "06-venues",
      path: "/venues",
      ready: page.getByRole("heading", { name: "Venues", exact: true })
    },
    {
      slug: "07-campaigns",
      path: "/booking-campaigns",
      ready: page.locator("main summary").filter({ hasText: pitchVersionSummary }).first()
    },
    {
      slug: "08-network",
      path: "/network",
      ready: page.getByRole("heading", { name: "Network", exact: true })
    },
    {
      slug: "09-market-sprint",
      path: "/market-sprints",
      ready: page.getByRole("heading", { name: "Start a market sprint", exact: true })
    },
    {
      slug: "10-manager-market",
      path: "/manager",
      ready: page.getByRole("heading", { name: "Market pitch", exact: true })
    },
    {
      slug: "11-booking-profile",
      path: "/band#booking-profile",
      ready: page.getByRole("button", { name: "Save profile", exact: true })
    },
    {
      slug: "12-activity",
      path: "/activity",
      ready: page.getByRole("heading", { name: "Recent activity", exact: true })
    }
  ];

  for (const view of views) {
    await test.step(view.slug, async () => {
      await page.goto(view.path);
      await expect(view.ready).toBeVisible();
      if (view.slug === "03-shows") {
        const control = page.getByTestId("ops-show-control");
        await expect(control.getByTestId("ops-show-control-next")).toHaveText("No readiness check for this show yet.");
        await expect(control).not.toContainText(/Nothing needs attention|One clear next move|Do this next/);
        await expect(page.getByText("Example Visual Show", { exact: true }).first()).toBeVisible();
        const summary = page.getByTestId("ops-show-control-action");
        await expect(summary).toContainText("Example Visual Hall");
        await expect(summary).toContainText("Sun, Jun 16, 2030, 1:00 AM UTC");
        await expect(summary.getByTestId("ops-show-control-primary")).toBeInViewport({ ratio: 1 });
      }
      if (view.slug === "05-advance-settlement") {
        await expect(page.getByRole("heading", { name: "Show-night settlement sheet", exact: true })).toBeVisible();
        await expect(page.locator("#advance-packet option")).toHaveText(["Pick a show", "Example Visual Show"]);
        await expect(page.locator("#settlement-sheet select option")).toHaveText(["Choose a show", "Example Visual Show · Sun, Jun 16, 2030, 1:00 AM UTC"]);
      }
      if (view.slug === "06-venues") {
        await expect(page.getByText("Example Visual Hall", { exact: true }).first()).toBeVisible();
      }
      if (view.slug === "11-booking-profile") {
        await page.locator("#booking-profile summary").filter({ hasText: "Music and press links" }).click();
        await page.locator("#booking-profile summary").filter({ hasText: "Pitch style" }).click();
        await expectMinTapTarget(page.getByLabel("Featured link", { exact: true }), "Featured link");
      }
      if (view.slug === "12-activity") {
        await expectMinTapTarget(page.getByRole("combobox", { name: "Activity category" }), "Activity category");
      }
      if (view.slug === "10-manager-market") {
        await expect(page.getByRole("heading", { name: "Social status", exact: true })).toBeVisible();
        await expect(page.getByText("No Metricool blog is saved for this band.")).toBeVisible();
      }
      await expect(page.getByText(/could not be loaded|could not be verified|could not be checked/i)).toHaveCount(0);
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await page.screenshot({
        path: path.join(artifactDir, `${view.slug}.png`),
        fullPage: true,
        animations: "disabled",
        caret: "hide"
      });
      await expectNoHorizontalOverflow(page, view.slug);
      await expectPrimaryTapTargets(page, view.slug);
      if (view.slug === "01-today") {
        await page.getByRole("button", { name: "More numbers & tools" }).click();
        await expectMinTapTarget(page.getByRole("link", { name: "Open tasks", exact: true }), "01-today Open tasks");
      }
      if (view.slug === "07-campaigns") {
        const summaries = page.locator("main summary").filter({ hasText: pitchVersionSummary });
        for (const summary of await summaries.all()) {
          await expectMinTapTarget(summary, "07-campaigns pitch versions");
        }
      }
      drain(consoleErrors, pageErrors, view.slug);
    });
  }

  await test.step("social composer and saved logins fit mobile", async () => {
    await page.goto("/social");
    await expect(page.getByTestId("social-publishing-status")).toHaveText("Simulated posting");
    await expectNoHorizontalOverflow(page, "Social composer");
    await expectPrimaryTapTargets(page, "Social composer");
    await page.screenshot({ path: path.join(artifactDir, "14-social.png"), fullPage: true });
    await page.getByRole("tab", { name: "Connections" }).click();
    await expect(page.getByRole("heading", { name: "Saved logins" })).toBeVisible();
    await expectNoHorizontalOverflow(page, "Social connections");
    await expectMinTapTarget(page.getByTestId("social-check-connection"), "Check connection");
    await page.screenshot({ path: path.join(artifactDir, "15-social-connections.png"), fullPage: true });
    drain(consoleErrors, pageErrors, "Social");
  });

  await test.step("a long venue name and its draft fit mobile and desktop", async () => {
    const name = "ExampleHall".repeat(12);
    await post("/booking-prospects", { kind: "venue", city: "Example City", name });
    await page.goto("/booking-campaigns");
    const wave = page.locator("main summary").filter({ hasText: "Wave 2" });
    await expectMinTapTarget(wave, "Later pitch suggestions");
    await wave.click();
    const review = page.getByRole("button", { name: `Review pitch draft for ${name}` });
    await expectMinTapTarget(review, "Review pitch draft");
    await expectNoHorizontalOverflow(page, "Long venue name");
    await review.click();
    const dialog = page.getByRole("dialog", { name: `Pitch draft for ${name}` });
    await expectMinTapTarget(dialog.getByRole("button", { name: "Copy draft message" }), "Copy draft message");
    await expect(dialog).toContainText("Nothing is sent automatically.");
    await expect(dialog).not.toContainText(/[\u2013\u2014]/);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoHorizontalOverflow(page, `Pitch draft at ${width}px`);
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({ path: path.join(artifactDir, `13-pitch-draft-${width}.png`), animations: "disabled" });
    }
    drain(consoleErrors, pageErrors, "Pitch draft");
  });
});

test("favicon is served", async ({ page, request }) => {
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(`${message.text()} (${message.location().url})`);
  });
  expect((await request.get(`${web}/favicon.ico`)).status()).toBe(200);
  await page.goto(`${web}/`, { waitUntil: "networkidle" });
  const icons = page.locator('link[rel="icon"]');
  expect(await icons.count()).toBeGreaterThan(0);
  for (const icon of await icons.all()) {
    const href = await icon.getAttribute("href");
    expect((await request.get(new URL(href ?? "", web).toString())).status(), href ?? "").toBe(200);
  }
  expect(consoleErrors.filter((item) => /404|favicon|icon/i.test(item))).toEqual([]);
});

function drain(consoleErrors: string[], pageErrors: string[], label: string) {
  const found = [
    ...consoleErrors.splice(0, consoleErrors.length).map((item) => `console: ${item}`),
    ...pageErrors.splice(0, pageErrors.length).map((item) => `pageerror: ${item}`)
  ];
  expect(found, `${label} console and page errors`).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const size = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }));
  expect(
    size.scrollWidth,
    `${label} scrollWidth ${size.scrollWidth} clientWidth ${size.clientWidth}`
  ).toBeLessThanOrEqual(size.clientWidth);
}

async function expectPrimaryTapTargets(page: Page, label: string) {
  await expectMinTapTarget(page.getByRole("button", { name: "Menu", exact: true }), `${label} Menu`);
  await expectMinTapTarget(page.getByRole("link", { name: /^Approvals:/ }), `${label} Approvals`);
  const tabs = page.getByTestId("band-tab-bar").getByRole("link");
  await expect(tabs).toHaveText(["Home", "Booking", "Shows", "Social", "Duder"]);
  for (const tab of await tabs.all()) await expectMinTapTarget(tab, label + " tab");
  const primary = page.locator("main .sb-btn-primary");
  const count = await primary.count();
  for (let index = 0; index < count; index += 1) {
    const item = primary.nth(index);
    if (!(await item.isVisible())) continue;
    const name = (await item.innerText()).replace(/\s+/g, " ").trim() || `primary ${index}`;
    await expectMinTapTarget(item, `${label} ${name}`);
  }
}

async function expectMinTapTarget(locator: Locator, label: string) {
  await expect(locator, label).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  if (!box) return;
  expect(box.height, `${label} height`).toBeGreaterThanOrEqual(tapPx);
  expect(box.width, `${label} width`).toBeGreaterThanOrEqual(tapPx);
}

test("Duder keeps unchecked drafts visible and manages remembered facts on a phone", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Duder weekly review" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  async function post(url: string, data: Record<string, unknown>) {
    const response = await page.request.post(`${api}${url}`, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  await post("/auth/session/artist", { artistId });
  const venue = await post("/venues", { name: "Weekly Review Hall", city: "Example City" });
  await post("/contacts", { venueId: venue.id, fullName: "Morgan Reed", email: "morgan@weekly-review.test" });
  const first = await post("/commands/execute", { intent: "draft_venue_outreach", dryRun: true });
  const secondVenue = await post("/venues", { name: "Weekly Review Club", city: "Example City" });
  await post("/contacts", { venueId: secondVenue.id, fullName: "Casey Lewis", email: "casey@weekly-review.test" });
  const second = await post("/commands/execute", { intent: "draft_venue_outreach", dryRun: true });
  const memory = await post("/manager/assistant", { message: "Remember that Morgan handles production advances" });
  await post(`/manager/recommendations/${memory.proposals[0].recommendationId}/accept`, {});
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByTestId("command-palette-trigger").filter({ visible: true }).click();
  const jump = page.getByRole("combobox", { name: "Jump to" });
  await jump.fill("What is the plan for this week?");
  await page.getByTestId("ask-duder-fallback").click();
  const drawer = page.getByRole("dialog", { name: "Ask Duder" });
  const plan = drawer.getByTestId("weekly-plan");
  await plan.getByRole("button", { name: "Plan my week" }).click();
  await expect(plan).toContainText("Pitch these 2.");
  await plan.getByRole("checkbox").last().uncheck();
  const approve = plan.getByRole("button", { name: "Approve 1 selected" });
  await expectMinTapTarget(approve, "Weekly approval");
  await approve.click();
  await expect(plan).toContainText("1 approved. Nothing was sent or posted.");
  await expect(plan.getByRole("checkbox")).not.toBeChecked();
  const row = await (await page.request.get(`${api}/approvals/${first.result.approvalId}`, { headers })).json();
  const { idempotencyKey: batchKey, ...binding } = reviewApproval(row);
  const retry = await post("/approvals/batch-approve", { batchKey, items: [row.id, "missing-approval"].map(id => ({ id, ...binding })) });
  expect(retry.results.map((item: { outcome: string }) => item.outcome)).toEqual(["already_approved", "not_found"]);
  const remaining = await page.request.get(`${api}/manager/weekly-plan`, { headers });
  expect((await remaining.json()).approvalIds).toEqual([second.result.approvalId]);
  const review = drawer.getByTestId("memory-review");
  await review.getByRole("button", { name: "Review memory" }).click();
  await expect(review).toContainText("Morgan handles production advances");
  const forget = review.getByRole("button", { name: "Forget" });
  await expectMinTapTarget(forget, "Forget memory");
  await forget.scrollIntoViewIfNeeded();
  expect(await drawer.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await mkdir(artifactDir, { recursive: true });
  await page.screenshot({ path: path.join(artifactDir, "14-duder-review.png"), animations: "disabled" });
  await forget.click();
  await expect(review).not.toContainText("Morgan handles production advances");
  await review.getByRole("button", { name: "Refresh" }).click();
  await expect(review).toContainText("No saved facts to review.");
});

test("billing fits the phone and returns from Checkout without granting access", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Mobile Billing Band" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  await page.request.post(`${api}/auth/session/artist`, { headers: { origin: web }, data: { artistId } });
  await page.goto("/settings?billing=success");
  const card = page.getByRole("region", { name: "Plan and usage" });
  await expect(card).toContainText("Checkout complete");
  await expect(card).toContainText("Billing checkout is ready as soon as Stripe keys are connected.");
  const upgrade = card.getByRole("button", { name: "Upgrade to Pro ($10/mo)" });
  await expectMinTapTarget(upgrade, "Upgrade");
  await expect(upgrade).toBeDisabled();
  await card.getByRole("button", { name: "Dismiss" }).click();
  await expect(card).not.toContainText("Checkout complete");
  await mkdir(artifactDir, { recursive: true });
  await page.screenshot({ path: path.join(artifactDir, "15-billing.png"), animations: "disabled" });
  await card.getByText("Compare plans").click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(artifactDir, "15-billing-compare-plans.png"), animations: "disabled", fullPage: true });
  // The return banner is cosmetic: the band stays on Free until Stripe confirms a subscription.
  await expect(card.locator("span").filter({ hasText: /^Free$/ })).toBeVisible();
  await page.goto("/settings?billing=canceled");
  await expect(card).toContainText("Checkout canceled");
});

test("Home wraps long answers and shows paused, viewer and unavailable states", async ({ page }) => {
  const { createRequire } = await import("node:module");
  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await mkdir(artifactDir, { recursive: true });
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const original = me.currentArtistId ?? me.memberships[0].artistId;
  const id = "e2e-home-visual-" + Date.now();
  const outage = "e2e-home-outage-" + Date.now();
  const hub = page.getByTestId("home-hub");
  async function select(artistId: string) {
    const result = await page.request.post(api + "/auth/session/artist", { headers: { origin: web }, data: { artistId } });
    expect(result.ok(), await result.text()).toBe(true);
  }
  async function capture(name: string) {
    await expectNoHorizontalOverflow(page, name);
    // Center the relevant content inside the real viewport so fixed tabs do not
    // obscure the status in a stitched full page screenshot.
    const focus = name === "00-expanded-answer" ? hub.getByText("Records used") : name === "00-viewer" ? hub.getByText("View Setlists") : hub.locator("#home-automation");
    await focus.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await expect(focus).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: path.join(artifactDir, name + ".png"), animations: "disabled", caret: "hide" });
  }
  await db.connect();
  try {
    for (const artistId of [id, outage]) {
      await db.query('INSERT INTO "Artist" (id,name,slug,"updatedAt") VALUES ($1,$2,$1,NOW())',
        [artistId, artistId === id ? "The " + "MidnightRehearsal".repeat(4) : "Automation check"]);
      await db.query('INSERT INTO "ArtistMembership" (id,"artistId","operatorId",role) VALUES ($1,$1,$2,$3)',
        [artistId, me.operator.id, "owner"]);
    }
    await select(id);
    await page.goto("/dashboard");
    await page.route("**/manager/ask", (route) => route.fulfill({ json: {
      bandName: "The Midnight Rehearsal", answer: "Check the venue before rehearsal.",
      citations: [{ id: "venue", href: "/booking?tab=venues", label: "ConcertHall".repeat(12) }]
    } }));
    await hub.getByRole("textbox").fill("What is next?");
    await hub.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(hub.getByText("Records used")).toBeVisible();
    await capture("00-expanded-answer");
    const paused = await page.request.post(api + "/automation/pause", { headers: { origin: web, "x-artist-id": id } });
    expect(paused.ok(), await paused.text()).toBe(true);
    await page.reload();
    await expect(hub.getByText("Channel automation paused")).toBeVisible();
    await capture("00-paused");
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE id=$2', ["viewer", id]);
    await page.reload();
    await expect(hub.getByText("View Setlists")).toBeVisible();
    await expect(hub.locator("#home-automation")).toHaveCount(0);
    await expect(hub.getByRole("textbox")).toHaveCount(0);
    await capture("00-viewer");
    await select(outage);
    await page.goto("/dashboard");
    await expect(hub.getByText("Automation status unavailable")).toBeVisible();
    await expect(hub.getByText("Approve first")).toHaveCount(0);
    await expect(hub.getByText("Not tracked yet")).toBeVisible();
    await capture("00-unavailable");
  } finally {
    try {
      await select(original);
    } finally {
      try {
        const deleted = await db.query('DELETE FROM "Artist" WHERE id IN ($1, $2)', [id, outage]);
        expect(deleted.rowCount).toBe(2);
      } finally {
        await db.end();
      }
    }
  }
});

test("email checks explain blocked, warning and clean drafts on a phone", async ({ page }) => {
  await mkdir(artifactDir, { recursive: true });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Email review" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  const selected = await page.request.post(`${api}/auth/session/artist`, { headers, data: { artistId } });
  expect(selected.ok()).toBe(true);
  // There is no HTTP endpoint for creating arbitrary approval payloads. Seed only
  // this disposable band, then exercise the real queue and persisted report API.
  const { Client } = createRequire(path.resolve(process.cwd(), "../../package.json"))("pg");
  // Playwright loads specs as CommonJS, so read the explicit disposable test URL directly.
  const testDatabaseUrl = process.env.STORYBOARD_TEST_DATABASE_URL?.trim();
  if (!testDatabaseUrl) throw new Error("STORYBOARD_TEST_DATABASE_URL is required");
  const db = new Client({ connectionString: testDatabaseUrl });
  const petShop = {
    intent: { recipientKind: "venue", askKind: "open_existing_bill", target: { city: "Oklahoma City", region: "OK", venueName: "The Pet Shop" },
      home: { city: "Denton", region: "TX" }, direction: "coming_to_target", dates: [], swapOffer: null, namedEntityIds: [] },
    drafts: [{ message: { to: "buyer@example.test", subject: "Opening at The Pet Shop",
      body: "Hi The Pet Shop,\n\nWe are a North Texas trio looking for an opening slot. Could we hold a date and build the lineup?\n\nWe play a 45 minute set and are flexible on dates." } }]
  };
  const venueId = artistId + "room";
  const pitch = (body: string) => ({ drafts: [{ venueId, message: { to: "buyer@example.test", subject: "Opening slot", body } }] });
  const clear = "We're looking to play in Oklahoma City. Could we open a show you already have booked at River Room?";
  const cases = [
    ["blocked", null, petShop],
    ["destination", null, pitch("Hi River Room, we're looking for an opening slot in March. We know some OKC bands.")],
    ["warning", "Warnings · Check before approving", pitch(clear + " We play a 45-minute set.")],
    ["clean", "Guardrails pass", pitch(clear + " We play a 45 minute set.")]
  ] as const;
  await db.connect();
  try {
    await db.query(`INSERT INTO "Venue" (id, "artistId", name, city, "updatedAt")
      VALUES ($1, $2, 'River Room', 'Oklahoma City', NOW())`, [venueId, artistId]);
    for (const [key, , payload] of cases) {
      await db.query(`INSERT INTO "ApprovalRequest" (id, "artistId", title, status, "actionType", payload, "updatedAt")
        VALUES ($1, $2, $3, 'pending', 'outbound_email_batch', $4, NOW())`,
      [artistId + key, artistId, key === "blocked" ? "Opening at The Pet Shop" : "Opening at River Room", JSON.stringify(payload)]);
    }
  } finally {
    await db.end();
  }
  await page.goto("/approvals");
  for (const [key, label] of cases) {
    const card = page.locator(`#approval-${artistId}${key}`);
    if (label) await expect(card.getByText(label, { exact: true })).toBeVisible();
    else {
      await expect(card.getByText(/^Blocked · \d+ things? to fix$/)).toBeVisible();
      await expect(card.getByText(key === "destination" ? "Say where your band wants to play" : "Say where you want to play")).toBeVisible();
    }
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await card.screenshot({ path: path.join(artifactDir, `guardrails-${key}.png`) });
    if (key === "destination") {
      await card.getByText("Say where your band wants to play").evaluate(el => el.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: path.join(artifactDir, "pitch-destination-phone.png"), scale: "css", animations: "disabled" });
    }
  }
});

test("Duder links skipped venues to Contacts and only offers review for a real draft", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "River Crossing" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  async function post(url: string, data: Record<string, string>) {
    const response = await page.request.post(api + url, { headers: { origin: web, "x-artist-id": artistId }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  await post("/auth/session/artist", { artistId });
  const blue = await post("/venues", { name: "The Blue Room", city: "Tulsa" });
  const hall = await post("/venues", { name: "River Hall", city: "Tulsa" });
  const casey = await post("/contacts", { venueId: blue.id, fullName: "Casey Lewis" });
  await mkdir(artifactDir, { recursive: true });

  for (const state of ["missing", "mixed"]) {
    if (state === "mixed") {
      await post("/contacts", { venueId: hall.id, fullName: "Morgan Reed", email: "morgan@river-hall.test" });
    }
    await page.goto("/contacts");
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByTestId("command-palette-trigger").filter({ visible: true }).click();
    await page.getByRole("combobox", { name: "Jump to" }).fill("Draft venue outreach emails");
    await page.getByTestId("ask-duder-fallback").click();
    const drawer = page.getByRole("dialog", { name: "Ask Duder" });
    await drawer.getByRole("button", { name: "Send to the manager" }).click();
    await drawer.getByRole("button", { name: "Prepare venue follow-up drafts" }).click();
    await expect(drawer).toContainText(state === "mixed" ? "1 draft is waiting" : "No drafts were prepared");
    const contact = drawer.getByRole("link", { name: "Add a working email for The Blue Room" });
    await expect(contact).toHaveAttribute("href", `/contacts?venue=${blue.id}&contact=${casey.id}`);
    await expectMinTapTarget(contact, "Add a working email");
    const review = drawer.getByRole("link", { name: "Review the draft in Approvals" });
    const other = drawer.getByRole("link", { name: "Add a contact for River Hall" });
    if (state === "mixed") {
      await expect(review).toBeVisible();
      await expectMinTapTarget(review, "Review draft");
      await expect(drawer.getByRole("article").last()).toContainText(/River Hall.*The Blue Room.*Nothing is emailed/s);
      await expect(other).toHaveCount(0);
    } else {
      await expect(review).toHaveCount(0);
      await expect(other).toHaveAttribute("href", `/contacts?venue=${hall.id}`);
      await expectMinTapTarget(other, "Add a contact");
    }
    await expect(drawer.getByLabel("Message the manager")).toBeEnabled();
    await expect(drawer).not.toContainText("A draft stays here");
    expect(await drawer.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expectNoHorizontalOverflow(page, state);
    await expect(contact).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: path.join(artifactDir, `outreach-${state}-390x844.png`), scale: "css", animations: "disabled" });
    if (state === "mixed") {
      await drawer.getByLabel("Message the manager").fill("How do our venues rank by fit?");
      await drawer.getByRole("button", { name: "Send to the manager" }).click();
      await expect(drawer.getByRole("article").last()).toContainText("Venues by fit");
      await expect(drawer).toContainText("1 draft is waiting in Approvals for River Hall");
      await expect(drawer).not.toContainText("A draft stays here");
    }
    await contact.click();
    await expect(page.locator("#contact-venue")).toHaveValue(blue.id);
    await expect(page.getByLabel("Full name")).toHaveValue("Casey Lewis");
    const save = page.getByRole("button", { name: "Save email" });
    await expectMinTapTarget(save, "Save email");
    await expectNoHorizontalOverflow(page, "Contact email");
    await page.screenshot({ path: path.join(artifactDir, "outreach-contact-390x844.png"), scale: "css", animations: "disabled" });
    if (state === "mixed") {
      await page.getByLabel("Email", { exact: true }).fill("casey@blue-room.test");
      const saved = page.waitForResponse(response =>
        response.url().endsWith(`/contacts/${casey.id}`) && response.request().method() === "PATCH");
      await save.click();
      expect((await saved).ok()).toBe(true);
      await expect(page.getByRole("status").filter({ hasText: "Email saved" })).toBeVisible();
      await expect(page.getByRole("row").filter({ hasText: "Casey Lewis" })).toHaveCount(1);
      await expect(page.getByRole("row").filter({ hasText: "Casey Lewis" })).toContainText("casey@blue-room.test");
      const retry = await post("/commands/execute", { intent: "draft_venue_outreach" });
      expect(retry.result.draftPreviews.map((d: { venueId: string }) => d.venueId)).toEqual([blue.id]);

      await page.goto(`/contacts?venue=${blue.id}&contact=deleted`);
      await expect(page.getByRole("main").getByRole("alert")).toContainText("no longer linked");
      await expect(page.getByRole("row").filter({ hasText: "Casey Lewis" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Create contact" })).toHaveCount(0);
      await page.getByRole("link", { name: "Reload contacts" }).click();
      await expect(page).toHaveURL(`${web}/contacts`);
      await expect(page.getByRole("button", { name: "Create contact" })).toBeEnabled();
    }
  }
});

test("a venue yes fits a phone through conflict review and confirmation", async ({ page }) => {
  await mkdir(artifactDir, { recursive: true });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Lake Street Trio" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web }, data: { artistId }
  });
  expect(selected.ok(), await selected.text()).toBe(true);

  // Start after a reply, with a competing hold. Both confirmation attempts go through the API.
  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    await db.query(`INSERT INTO "BookingProspect" (id, "artistId", kind, name, city, "updatedAt")
      VALUES ($1, $1, 'venue', 'June Hall', 'Chicago', NOW())`, [artistId]);
    await db.query(`INSERT INTO "BookingCampaign" (id, "artistId", name, status, "subjectTemplate", "bodyTemplate", "updatedAt")
      VALUES ($1, $1, 'Chicago summer dates', 'active', 'June dates', 'Any June dates available?', NOW())`, [artistId]);
    await db.query(`INSERT INTO "BookingCampaignRecipient" (id, "campaignId", "prospectId", status, "updatedAt")
      VALUES ($1, $1, $1, 'replied', NOW())`, [artistId]);
    await db.query(`INSERT INTO "BookingOpportunity" (id, "artistId", title, stage, "targetDate", "updatedAt")
      VALUES ($1, $1, 'River Room', 'hold', '2041-06-15', NOW())`, [artistId]);
  } finally {
    await db.end();
  }

  await page.goto("/booking-campaigns");
  const row = page.getByRole("article", { name: "June Hall", exact: true });
  async function capture(name: string) {
    // Keep the campaign heading below the fixed phone header in each capture.
    await page.getByRole("heading", { name: "Saved campaigns" }).evaluate(node => node.scrollIntoView());
    const tabsTop = await page.getByTestId("band-tab-bar").evaluate(node => node.getBoundingClientRect().top);
    expect(await row.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(tabsTop);
    await expect(row).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalOverflow(page, name);
    expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    for (const control of await row.locator("input, select, button, a").all()) {
      await expectMinTapTarget(control, name);
    }
    await page.screenshot({ path: path.join(artifactDir, name + ".png"), scale: "css", animations: "disabled", caret: "hide" });
  }
  const yes = row.getByRole("button", { name: "June Hall said yes" });
  await expectMinTapTarget(yes, "Said yes");
  await yes.click();
  const date = row.getByLabel("Show date");
  const time = row.getByLabel("Start time at the venue");
  const zone = row.getByLabel("Venue time zone");
  await expect(date).toHaveValue("");
  await expect(time).toHaveValue("");
  await capture("07-yes-empty");
  await date.fill("2041-06-15");
  await time.fill("21:30");
  await zone.selectOption("America/Chicago");
  const conflict = page.waitForResponse(response =>
    response.url().endsWith("/confirm-show") && response.request().method() === "POST");
  await row.getByRole("button", { name: "Confirm show" }).click();
  expect((await conflict).status()).toBe(409);
  await expect(row.getByRole("alert")).toContainText("River Room");
  const proceed = row.getByRole("button", { name: "Confirm anyway" });
  await expect(proceed).toBeVisible();
  await capture("07-yes-conflict");
  await proceed.click();
  await expect(row.getByText("Show confirmed")).toBeVisible();
  await page.reload();
  await expect(row.getByText("Show confirmed")).toBeVisible();
  const review = row.getByRole("link", { name: "Review promotion drafts" });
  await expect(review).toBeVisible();
  await capture("07-yes-confirmed");
  await review.click();
  await expect(page.getByRole("heading", { name: "Campaign drafts" })).toBeVisible();
  for (const summary of await page.getByRole("region", { name: "Other steps" }).locator("summary").all()) {
    await summary.click();
  }
  await expect(page.getByRole("heading", { name: "Instagram draft" })).toHaveCount(4);
});

test("a manager can check pitch history, pause, resume and see an opt-out on a phone", async ({ page }) => {
  await mkdir(artifactDir, { recursive: true });
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Silver Lake Trio" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  const selected = await page.request.post(`${api}/auth/session/artist`, { headers, data: { artistId } });
  expect(selected.ok(), await selected.text()).toBe(true);

  // Start with a tracked pitch and its waiting draft. No mailbox or worker runs in browser tests.
  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  const to = "booking@riverside.example.test";
  const sentAt = "2027-02-02T00:30:00Z";
  const dueAt = "2027-02-08T12:00:00Z";
  const pitch = {
    drafts: [{ message: { to, subject: "Spring dates", body: "Could we open a show at Riverside Hall this spring?" } }],
    campaign: { campaignId: artistId, deliveryMode: "send_on_execution", recipients: [{ recipientId: artistId, followUpDueAt: dueAt }] },
    executionResult: { gmailMode: "real", sent: [{ recipientId: artistId, messageId: "pitch", status: "sent" }] }
  };
  const draft = {
    drafts: [{ message: { to, subject: "Re: Spring dates", body: "Do you still have a spring opening?" } }],
    followUp: { campaignId: artistId, step: 1, deliveryMode: "draft_only", scheduledPitchSentAt: sentAt, recipients: [{ recipientId: artistId }] }
  };
  await db.connect();
  try {
    await db.query(`INSERT INTO "BookingAgentSettings" (id, "artistId", "timeZone", "updatedAt")
      VALUES ($1, $1, 'America/Los_Angeles', NOW()) ON CONFLICT ("artistId") DO UPDATE SET "timeZone" = EXCLUDED."timeZone"`, [artistId]);
    await db.query(`INSERT INTO "Contact" (id, "artistId", "fullName", email, "updatedAt")
      VALUES ($1, $1, 'Morgan Davis', $2, NOW())`, [artistId, to]);
    await db.query(`INSERT INTO "BookingProspect" (id, "artistId", kind, name, city, "contactId", "updatedAt")
      VALUES ($1, $1, 'venue', 'Riverside Hall', 'Los Angeles', $1, NOW())`, [artistId]);
    await db.query(`INSERT INTO "ApprovalRequest" (id, "artistId", title, status, "actionType", "proposedBy", "sourceKey", payload, "updatedAt")
      VALUES ($1, $1, 'Spring dates', 'executed', 'outbound_email_send_batch', NULL, NULL, $2, NOW()),
      ($1 || '-draft', $1, 'Follow-up to Riverside Hall', 'pending', 'outbound_email_batch', 'campaign follow-up scheduler',
       'campaign_follow_up_schedule:' || $1 || ':1', $3, NOW())`, [artistId, pitch, draft]);
    await db.query(`INSERT INTO "BookingCampaign" (id, "artistId", name, status, "subjectTemplate", "bodyTemplate", "approvalRequestId", "deliveryMode", "updatedAt")
      VALUES ($1, $1, 'Spring club dates', 'active', 'Spring dates', 'Any spring openings?', $1, 'send_on_execution', NOW())`, [artistId]);
    await db.query(`INSERT INTO "BookingCampaignRecipient" (id, "campaignId", "prospectId", "contactId", status, "followUpDueAt", "updatedAt")
      VALUES ($1, $1, $1, $1, 'sent', $2, NOW())`, [artistId, dueAt]);
    await db.query(`INSERT INTO "BookingCampaignDelivery" (id, "artistId", "approvalId", "recipientId", status, "providerMessageId", "providerThreadId", "sentAt", "createdAt", "updatedAt")
      VALUES ($1, $1, $1, $1, 'sent', 'pitch', 'spring', $2, $2, NOW()),
      ($1 || '-draft', $1, $1 || '-draft', $1, 'pending', NULL, NULL, NULL, '2027-02-09 00:30:00', NOW())`, [artistId, sentAt]);
  } finally {
    await db.end();
  }

  await page.goto("/booking-campaigns");
  const row = page.getByRole("article", { name: "Riverside Hall", exact: true });
  const history = row.locator("summary", { hasText: "Follow-up history" });
  const date = row.getByLabel("Follow-up date for Riverside Hall");
  const pause = row.getByRole("button", { name: "Pause follow-ups for Riverside Hall" });
  async function capture(name: string) {
    await page.getByRole("heading", { name: "Saved campaigns" }).evaluate(node => node.scrollIntoView());
    await expectNoHorizontalOverflow(page, name);
    const tabsTop = await page.getByTestId("band-tab-bar").evaluate(node => node.getBoundingClientRect().top);
    expect(await row.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(tabsTop);
    await expect(row).toBeInViewport({ ratio: 1 });
    expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    for (const control of await row.locator("input, summary, button").all()) await expectMinTapTarget(control, name);
    await page.screenshot({ path: path.join(artifactDir, name + ".png"), scale: "css", animations: "disabled", caret: "hide" });
  }
  await expect(date).toHaveValue("2027-02-08");
  await capture("07-follow-up-scheduled");
  await history.focus();
  await page.keyboard.press("Enter");
  await expect(history).toBeFocused();
  await expect(history).toHaveCSS("outline-style", "solid");
  const waiting = row.getByText("Draft 1 prepared Feb 8, 2027 · Waiting for review");
  await expect(waiting).toBeVisible();
  const focusBottom = await history.evaluate(node => {
    const style = getComputedStyle(node);
    return node.getBoundingClientRect().bottom + parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
  });
  expect(await waiting.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThan(focusBottom);
  await capture("07-follow-up-history");
  await pause.click();
  const paused = row.getByText("Follow-ups paused. Choose a date to resume.");
  await expect(paused).toBeVisible();
  await page.reload();
  await expect(paused).toBeVisible();
  await expect(pause).toHaveCount(0);
  await capture("07-follow-up-paused");
  const resume = row.getByLabel("Resume on a date for Riverside Hall");
  await resume.fill("2027-02-12");
  await resume.blur();
  await expect(date).toHaveValue("2027-02-12");
  await history.click();
  await expect(waiting).toBeVisible();
  await expect(row.getByRole("listitem")).toHaveCount(1);
  const optOut = await page.request.post(`${api}/booking-agent/opt-outs`, { headers, data: { kind: "email", value: to } });
  expect(optOut.ok(), await optOut.text()).toBe(true);
  await page.reload();
  await expect(row.getByText("Follow-ups stopped. This contact opted out.")).toBeVisible();
  await expect(row.locator("input")).toHaveCount(0);
  await expect(pause).toHaveCount(0);
  await history.click();
  await expect(row.getByText("Draft 1 prepared Feb 8, 2027 · Cancelled")).toBeVisible();
  await capture("07-follow-up-opt-out");
});
