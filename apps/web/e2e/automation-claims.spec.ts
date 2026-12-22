import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("visitors see delivery limits before joining, at each setting and beside Pro", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", request => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method()) && /waitlist|booking|social|approval|automation/.test(request.url())) {
      writes.push(new URL(request.url()).pathname);
    }
  });
  await page.goto("/");
  const shot = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/claims-" + name + ".png" });
  };
  const limits = "Booking email and social comment replies are simulated.";
  await expect(page.getByText(limits).first()).toBeInViewport();
  await shot("hero");
  const dial = page.locator("#automation-dial");
  await expect(dial).toContainText("Nothing here sends or publishes");
  for (const choice of ["Draft only", "Approve first", "Auto within rules"]) {
    const button = dial.getByRole("button", { name: choice, exact: true });
    await button.focus();
    await button.press("Enter");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect((await button.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44);
    await expect(dial).toContainText(limits);
    await expect(dial).not.toContainText(/one tap from you sends|tap approve, and it posts|posted inside your rules/i);
  }
  await expect(dial.getByText("Simulated reply", { exact: true })).toHaveCount(2);
  await expect(dial).toContainText("Check each account in Social");
  await dial.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }));
  await page.evaluate(() => window.scrollBy({ top: -64, behavior: "instant" }));
  expect((await dial.getByText("Controlled Automation", { exact: true }).boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(70);
  await shot("auto");
  const pricing = page.locator("#pricing");
  await expect(pricing).toContainText("Simulated booking email and social comment replies");
  await expect(pricing).toContainText("Pro does not guarantee publishing access");
  await pricing.getByText("Simulated booking email and social comment replies").evaluate(node =>
    node.scrollIntoView({ block: "center", behavior: "instant" }));
  await shot("pro");
  for (const route of ["terms", "privacy"]) {
    await page.goto("/" + route);
    const policy = page.getByText("Approve first is the default", { exact: false });
    await expect(policy).toContainText("band owner enables Auto within rules");
    await expect(policy).toContainText("without another approval");
    await expect(policy).toContainText("connected account");
    await expect(policy).toContainText("live publishing");
    await policy.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await shot(route);
  }
  expect(writes).toEqual([]);
});

test("a disposable owner workspace shows reply limits and distinguishes approval from publication", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Automation fixture " + Date.now() }
  });
  expect(created.ok()).toBe(true);
  const { artistId } = await created.json();
  expect((await page.request.post(api + "/auth/session/artist", {
    headers: { origin: web }, data: { artistId }
  })).ok()).toBe(true);
  await page.goto("/settings#controlled-automation");
  const card = page.getByTestId("controlled-automation");
  const booking = card.getByTestId("automation-explain-booking_email_replies");
  await expect(booking).toContainText("simulated");
  await expect(card.getByTestId("automation-explain-social_replies")).toContainText("simulated");
  await expect(card.getByTestId("automation-mode-social_posts")).toContainText("Approve first");

  // The setup creates and selects an isolated artist. Stub only the settings read after setup.
  const claim = {
    action: "automation.social_post.auto_published", channel: "social_posts",
    createdAt: new Date().toISOString(), actorLabel: null,
    provenance: { sourceLabel: "Social planner", actionHref: "/social", actionLabel: "Open social planner", isExternal: false }
  };
  await page.route("**/automation", async route => {
    if (route.request().method() !== "GET") return route.abort();
    const response = await route.fetch();
    const view = await response.json();
    await route.fulfill({ response, json: {
      ...view, inQuietHours: false,
      recent: [
        { ...claim, id: "unverified", delivery: null, summary: "Approved by the Auto rule for facebook, instagram. Some accounts are simulated." },
        { ...claim, id: "simulated", delivery: "simulated", summary: "Approved by the Auto rule for facebook." }
      ],
      settings: { ...view.settings, bookingEmailRepliesLevel: "AUTO_WITHIN_RULES", socialPostsLevel: "AUTO_WITHIN_RULES", socialRepliesLevel: "AUTO_WITHIN_RULES" }
    } });
  });
  await expect(async () => {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(card.getByTestId("automation-kill-switch")).toContainText("replies are simulated", { timeout: 1200 });
  }).toPass({ timeout: 12000 });
  const pause = card.getByTestId("automation-kill-switch");
  await expect(pause).toContainText("separate kill switch");
  await pause.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/claims-scope.png" });
  await expect(booking).toContainText("No message reaches");
  await expect(card.getByTestId("automation-explain-social_posts")).toContainText("live publishing");
  await expect(card.getByTestId("automation-explain-social_replies")).toContainText("No message reaches");
  await booking.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/claims-settings.png" });
  const recent = card.getByTestId("automation-recent");
  await expect(recent.getByRole("listitem").filter({ hasText: "Rule approval" })).toHaveCount(2);
  await expect(recent.getByTestId("automation-receipt-status")).toHaveText(["Check Social for results", "Simulation only"]);
  await expect(recent).not.toContainText(/Auto post|posted|sent|ran automatically/i);
  await expect(recent.getByRole("link", { name: "Open social planner" }).first()).toHaveAttribute("href", "/social");
  await recent.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/claims-receipt.png" });

  await page.goto("/booking-agent");
  const delivery = page.getByText("Agent delivery: simulated.", { exact: false });
  await expect(delivery).toBeVisible();
  await delivery.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: "e2e-artifacts/mobile-390/claims-overview.png" });
  await page.goto("/booking-agent?tab=settings");
  const notice = page.getByText("Agent emails are simulated", { exact: false });
  await expect(notice).toContainText("create, confirm or release holds");
  await expect(notice).toContainText("channel pause");
  await expect(page.locator('select[name="autonomyLevel"]')).toContainText("simulate eligible emails");
  await notice.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/claims-booking.png" });
});
