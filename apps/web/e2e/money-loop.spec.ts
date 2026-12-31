import { expect, test, type Locator, type Page } from "@playwright/test";

const api = (process.env.E2E_API_URL ?? "http://localhost:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://localhost:3000").replace(/\/$/, "");
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function createMoneyBand(page: Page, offset = 20) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const bandName = `Example Money Band ${Date.now()}`;
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: bandName }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const headers = { origin: web, "x-artist-id": artistId };
  async function post(path: string, data: object) {
    const result = await page.request.post(`${api}${path}`, { headers, data });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  }
  await post("/manager/members", { name: "Avery Example" });
  await post("/manager/members", { name: "Blake Example" });
  const event = await post("/events", { type: "gig", status: "confirmed", title: "Money Loop Hall", startsAt: `${day(offset)}T20:00:00.000Z` });
  return { event, bandName, post };
}

async function openToday(page: Page, bandName: string) {
  await page.goto("/dashboard");
  const today = page.getByTestId("manager-today");
  await expect(today).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Band", exact: true })).toHaveAttribute("title", bandName);
  return today;
}

/** No sideways scroll, and every visible control inside `scope` is at least 44px tall. */
async function expectPhoneSafe(page: Page, scope: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const short = await page.locator(scope).locator("button, input, select, summary, a").evaluateAll((elements) => elements
    .map((element) => ({ text: element.textContent || element.getAttribute("name"), height: element.getBoundingClientRect().height }))
    .filter((box) => box.height > 0 && box.height < 43.5));
  expect(short).toEqual([]);
}

/** Check the bottom gutter with the last controls in view. */
async function expectClearOfFloatingChrome(page: Page, targets: Locator) {
  await expect(targets.first()).toBeVisible();
  for (const position of ["page end", "main end"] as const) {
    await page.evaluate((where) => {
      if (where === "page end") window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
      else document.getElementById("main")!.scrollIntoView({ block: "end", behavior: "instant" });
    }, position);
    const chrome = [await page.getByTestId("band-tab-bar").boundingBox()];
    for (const element of await targets.all()) {
      // A closed <details> still reports boxes for what it hides.
      const shown = await element.evaluate((node) => node.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true }));
      const box = shown ? await element.boundingBox() : null;
      if (!box) continue;
      for (const cover of chrome) {
        if (!cover) continue;
        const overlaps = box.x < cover!.x + cover!.width && cover!.x < box.x + box.width
          && box.y < cover!.y + cover!.height && cover!.y < box.y + box.height;
        expect(overlaps, `${position}: ${await element.evaluate((node) => node.outerHTML.slice(0, 120))}`).toBe(false);
      }
    }
  }
}

test("the tab bar clears the end of the money pages on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Its own date: the dev operator plays in every test band, so dates collide.
  const { event } = await createMoneyBand(page, 27);

  await page.goto(`/money?month=${day(27).slice(0, 7)}`);
  const totals = page.locator('section[aria-label^="Month"] > *');
  await expect(totals.nth(1)).toContainText("Gross");
  await expectClearOfFloatingChrome(page, totals.nth(1));
  await expectClearOfFloatingChrome(page, page.locator("#main > div > div > *").last());

  await page.goto(`/operations/events/${event.id}`);
  const money = page.getByTestId("show-money");
  await expectClearOfFloatingChrome(page, money.getByLabel("Bonus (USD)"));
  await expectClearOfFloatingChrome(page, money.locator("button, input, select, summary, a"));
});

async function expectNoOverlapWhileScrolling(page: Page, label: string) {
  const height = page.viewportSize()!.height;
  const total = await page.evaluate(() => document.documentElement.scrollHeight);
  const problems: string[] = [];
  for (let y = 0; y <= total; y += Math.round(height / 2)) {
    await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), y);
    await page.waitForTimeout(50);
    const atEnd = await page.evaluate(() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2);
    const hits = await page.evaluate((checkTabBar) => {
      const visible = (el: Element) => (el as HTMLElement).checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true });
      const box = (el: Element | null) => {
        if (!el || !visible(el)) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? r : null;
      };
      const covers = [
        ...(checkTabBar ? [{ name: "tab bar", rect: box(document.querySelector("[data-testid=band-tab-bar]")) }] : [])
      ];
      const main = document.getElementById("main")!;
      const targets = [...main.querySelectorAll("a, button, input, select, textarea, summary, [role=button], section, article, [class*='rounded-xl'], [class*='rounded-lg']")];
      const found: string[] = [];
      for (const el of targets) {
        if (el.closest("[data-app-chrome]")) continue;
        const r = box(el);
        if (!r) continue;
        if (r.bottom <= 0 || r.top >= window.innerHeight) continue;
        for (const cover of covers) {
          const c = cover.rect;
          if (!c) continue;
          if (r.left < c.right && c.left < r.right && r.top < c.bottom && c.top < r.bottom) {
            found.push(cover.name + " covers " + el.tagName.toLowerCase() + " \"" + (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40) + "\"");
          }
        }
      }
      return found;
    }, atEnd);
    for (const hit of hits) problems.push("scroll " + y + ": " + hit);
    if (atEnd) break;
  }
  expect([...new Set(problems)], label).toEqual([]);
}

test("the tab bar clears controls and cards at the end of a phone page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { event } = await createMoneyBand(page, 33);

  await page.goto("/manager");
  await expect(page.getByRole("main")).toBeVisible();
  await expectNoOverlapWhileScrolling(page, "/manager");

  await page.goto("/money?month=" + day(33).slice(0, 7));
  await expect(page.getByRole("main")).toBeVisible();
  await expectNoOverlapWhileScrolling(page, "/money");

  await page.goto("/operations/events/" + event.id);
  await expect(page.getByTestId("show-money")).toBeVisible();
  await expectNoOverlapWhileScrolling(page, "show money");

  await expect(page.getByTestId("band-tab-bar").getByRole("link", { name: "Duder" })).toBeVisible();
  await expect(page.getByTestId("ask-manager-button")).toBeHidden();

  // The viewport opts into the device safe areas.
  const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
  expect(viewport).toContain("viewport-fit=cover");
});

test("deal, deposit, expense, profit, shares and an invoice draft on a phone, with nothing sent",async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { event, bandName } = await createMoneyBand(page);

  const allowed = new Set([new URL(web).origin, new URL(api).origin]);
  const outside: string[] = [];
  const writes: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && !allowed.has(url.origin)) outside.push(url.origin);
    if (request.method() !== "GET" && request.method() !== "OPTIONS") writes.push(`${request.method()} ${url.pathname}`);
  });

  await page.goto(`/operations/events/${event.id}#money`);
  const money = page.getByTestId("show-money");
  await expect(money.getByText("Choose the deal type to see profit.")).toBeVisible();
  await money.getByLabel("Deal type").selectOption("guarantee_vs_door");
  await money.getByLabel("Guarantee (USD)").fill("500");
  await money.getByLabel("Band's door share (%)").fill("70");
  await money.getByLabel("Expected door take (USD)").fill("900");
  await money.getByLabel("Deposit (USD)").fill("250");
  await money.getByLabel("Deposit due", { exact: true }).fill(day(-1));
  await money.getByRole("button", { name: "Save money details" }).click();
  await expect(money.getByText("Money details saved.")).toBeVisible();
  const deposit = money.getByTestId("show-money-deposit");
  await expect(deposit.getByText("Overdue")).toBeVisible();

  const before = await openToday(page, bandName);
  await expect(before.getByText("Deposit overdue: Money Loop Hall")).toBeVisible();

  await page.goto(`/operations/events/${event.id}#money`);
  await deposit.getByRole("button", { name: "Record deposit received" }).click();
  await expect(money.getByText("Deposit recorded as received.")).toBeVisible();
  await expect(deposit.getByText("Received", { exact: true })).toBeVisible();

  await money.getByLabel("What it was").fill("Example fuel");
  await money.getByLabel("Cost (USD)").fill("40");
  await money.getByRole("button", { name: "Add expense" }).click();
  await expect(money.getByText("Expense recorded.")).toBeVisible();
  await expect(money.getByText("Gas and travel · $40.00")).toBeVisible();
  await expect(money.getByText("$590.00").first()).toBeVisible();
  const payouts = money.getByTestId("show-money-payouts");
  await expect(payouts.getByRole("listitem")).toHaveCount(2);
  await expect(payouts.getByText("$295.00")).toHaveCount(2);
  await expectPhoneSafe(page, "[data-testid=show-money]");

  const after = await openToday(page, bandName);
  await expect(after.getByText("Deposit overdue: Money Loop Hall")).toHaveCount(0);

  await page.goto(`/operations/events/${event.id}#money`);
  await money.getByRole("link", { name: "Open invoice draft" }).click();
  const invoice = page.getByTestId("invoice-draft");
  await expect(invoice.getByText("Door share (estimate)")).toBeVisible();
  await expect(invoice.getByText("Less deposit received")).toBeVisible();
  await expect(page.getByText("Draft only. BandDuder does not send invoices, charge cards or create payment links.")).toBeVisible();
  await page.getByRole("button", { name: "Copy email text" }).click();
  await expect(page.getByText("Copied. Paste it into your own email.")).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("Balance due: $380.00");
  expect(copied).not.toMatch(/https?:|mailto:/);
  await expectPhoneSafe(page, "[data-testid=invoice-draft]");

  await page.goto(`/money?month=${day(20).slice(0, 7)}`);
  await expect(page.getByRole("link", { name: /Money Loop Hall/ })).toBeVisible();
  await expectPhoneSafe(page, "nav[aria-label=Month]");

  expect(outside).toEqual([]);
  expect(writes.filter((write) => /approval|send|telegram|gmail|stripe|invoices/i.test(write))).toEqual([]);
});

test("desktop opens Ask Duder through the palette", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await createMoneyBand(page, 35);
  await page.goto("/manager");
  await expect(page.getByTestId("band-tab-bar")).toHaveCount(0);
  await expect(page.getByTestId("desktop-nav").locator('[aria-current="page"]')).toHaveText("Duder");
  await expect(async () => {
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("ask-duder-fallback")).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
  await page.getByTestId("ask-duder-fallback").click();
  await expect(page.getByRole("dialog", { name: "Ask Duder" })).toBeVisible();
});

test("a phone tab bar keeps its tabs above the home indicator safe area", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await createMoneyBand(page, 36);
  await page.goto("/manager");
  const bar = page.getByTestId("band-tab-bar");
  await expect(bar).toBeVisible();
  await expect(page.getByTestId("band-tab-bar").getByRole("link", { name: "Duder" })).toBeVisible();
  await expect(bar).toHaveClass(/pb-\[env\(safe-area-inset-bottom\)\]/);
  // Emulate a home indicator and check the bar's computed padding follows it.
  const emulated = await setSafeAreaInsets(page, { top: 47, bottom: 34, left: 0, right: 0 });
  test.skip(!emulated, "this Chromium cannot emulate safe-area insets");
  await expect.poll(() => bar.evaluate((el) => getComputedStyle(el).paddingBottom)).toBe("34px");
});

// Fractional widths (1023-1024 CSS px) cannot be emulated reliably here: device
// metrics take whole pixels and iframe widths snap. test/safe-area-breakpoints.test.mjs
// checks the phone queries are the exact complement of Tailwind lg instead.

/**
 * Emulate a notched phone's safe-area insets through CDP. Returns false when the
 * browser does not support the override, so the caller can fall back.
 */
async function setSafeAreaInsets(page: Page, insets: { top: number; bottom: number; left: number; right: number }) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setSafeAreaInsetsOverride" as never, { insets } as never);
    return true;
  } catch {
    return false;
  }
}

async function expectClearOfInsets(
  target: import("@playwright/test").Locator,
  viewport: { width: number; height: number },
  insets: { top: number; bottom: number; left: number; right: number },
  label: string
) {
  await expect(target, label).toBeVisible();
  const box = (await target.boundingBox())!;
  expect(box.y, label + " top").toBeGreaterThanOrEqual(insets.top);
  expect(box.y + box.height, label + " bottom").toBeLessThanOrEqual(viewport.height - insets.bottom);
  expect(box.x, label + " left").toBeGreaterThanOrEqual(insets.left);
  expect(box.x + box.width, label + " right").toBeLessThanOrEqual(viewport.width - insets.right);
}

for (const shape of [
  { name: "portrait", viewport: { width: 390, height: 844 }, insets: { top: 47, bottom: 34, left: 0, right: 0 } },
  { name: "landscape", viewport: { width: 844, height: 390 }, insets: { top: 0, bottom: 21, left: 47, right: 47 } }
]) {
  test("the Ask Manager drawer clears the safe-area insets in " + shape.name, async ({ page }) => {
    await page.setViewportSize(shape.viewport);
    await createMoneyBand(page, shape.name === "portrait" ? 38 : 41);
    await page.goto("/manager");
    await expect(page.getByRole("main")).toBeVisible();
    const emulated = await setSafeAreaInsets(page, shape.insets);
    test.skip(!emulated, "this Chromium cannot emulate safe-area insets");

    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByTestId("command-palette-trigger").filter({ visible: true }).click();
    await page.getByTestId("ask-duder-fallback").click();
    const dialog = page.getByRole("dialog", { name: "Ask Duder" });
    await expect(dialog).toBeVisible();
    // Confirm the override reached CSS before judging the geometry.
    const insetTop = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.cssText = "position:fixed;padding-top:env(safe-area-inset-top)";
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).paddingTop;
      probe.remove();
      return value;
    });
    expect(insetTop).toBe(shape.insets.top + "px");
    // Landscape has a zero top inset, so also confirm a non-zero inset arrived.
    const insetRight = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.cssText = "position:fixed;padding-right:env(safe-area-inset-right)";
      document.body.appendChild(probe);
      const value = getComputedStyle(probe).paddingRight;
      probe.remove();
      return value;
    });
    expect(insetRight).toBe(shape.insets.right + "px");

    await expectClearOfInsets(dialog.getByRole("button", { name: "Close Ask Duder" }), shape.viewport, shape.insets, "Close");
    await expectClearOfInsets(dialog.locator("textarea"), shape.viewport, shape.insets, "textarea");
    await expectClearOfInsets(dialog.getByRole("button", { name: "Send to the manager" }), shape.viewport, shape.insets, "Send");
  });
}

test("the tab bar and mobile header clear the safe-area insets on a notched phone", async ({ page }) => {
  const viewport = { width: 390, height: 844 };
  const insets = { top: 47, bottom: 34, left: 0, right: 0 };
  await page.setViewportSize(viewport);
  await createMoneyBand(page, 39);
  await page.goto("/manager");
  await expect(page.getByRole("main")).toBeVisible();
  const emulated = await setSafeAreaInsets(page, insets);
  test.skip(!emulated, "this Chromium cannot emulate safe-area insets");
  const bar = page.getByTestId("band-tab-bar");
  await expect(bar).toBeVisible();
  for (const tab of await bar.locator("a, button").all()) {
    await expectClearOfInsets(tab, viewport, insets, "tab " + (await tab.innerText()));
  }
  const header = page.locator("header.sticky").first();
  await expectClearOfInsets(header.getByRole("button", { name: "Menu" }), viewport, insets, "header menu button");
});

test("Money checkpoint follows a two-deal deposit receipt and undo without a reload", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { event, post } = await createMoneyBand(page, 47);
  await post("/deals", { eventId: event.id, title: "First set", status: "accepted", currency: "USD",
    offerAmountMinor: 62500, depositMinor: 10000, depositDueAt: `${day(-4)}T12:00:00.000Z` });
  await post("/deals", { eventId: event.id, title: "Second set", status: "accepted", currency: "USD",
    offerAmountMinor: 30000, depositMinor: 5000, depositDueAt: `${day(-2)}T12:00:00.000Z` });

  await page.goto(`/operations/events/${event.id}#money`);
  const deposit = page.getByTestId("show-money-deposit");
  const paid = page.getByText("Recorded paid", { exact: true }).locator("..");
  const warning = page.getByText("Deposit still unrecorded: USD 150.00");
  await expect(warning).toBeVisible();
  await expect(deposit).toContainText("$150.00 overdue");
  await page.getByRole("button", { name: "Open settlement sheet" }).click();
  const sheet = page.getByTestId("settlement-sheet-preview");
  await expect(sheet).toContainText("$925.00");
  await deposit.getByRole("button", { name: "Record deposit received" }).click();
  await expect(sheet).toContainText("$775.00");
  await expect(paid).toContainText("USD 150.00");
  await expect(warning).toHaveCount(0);

  await deposit.getByRole("button", { name: "Undo deposit receipt" }).click();
  await expect(paid).toContainText("USD 0.00");
  await expect(warning).toBeVisible();
  await expect(sheet).not.toContainText("$775.00");
  await deposit.getByLabel("Deposit received (USD)").fill("40");
  await deposit.getByRole("button", { name: "Record deposit received" }).click();
  await expect(paid).toContainText("USD 40.00");
  await expect(page.getByText("Deposit still unrecorded: USD 110.00")).toBeVisible();
});
