/*
 * HARD RULE: this suite is READ-ONLY. It runs against live deploys, so it only
 * navigates and reads. Never click Prepare, Approve, Send, Replace link or
 * Create band, never submit a form, never rotate the calendar (.ics) link.
 * The browser context also aborts and fails any non-GET request to the deploy.
 */
import path from "node:path";
import { test as base, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import {
  SMOKE_PAGES,
  STAGE_LINK_PAGES,
  TAP_TARGET_SELECTOR,
  collectTapFacts,
  findSmallTapTargets,
  isAllowedHttpFailure,
  resolveSmokeConfig
} from "../../../scripts/smoke/smoke-lib.mjs";

const { baseUrl, apiUrl, requireLogin, outDir } = resolveSmokeConfig(process.env);
const origins = [new URL(baseUrl).origin, new URL(apiUrl).origin];
const short = (url: string) => url.replace(/\?.*$/, "").replace(baseUrl, "") || "/";
const firstLine = (error: unknown) => (error as Error).message.replace(/\n[\s\S]*$/, "").slice(0, 200);

type Watched = { page: Page; context: BrowserContext; log: string[]; signedOut: boolean };

async function openWatched(context: BrowserContext, signedOut: boolean): Promise<Watched> {
  const log: string[] = [];
  const watched = { context, log, signedOut } as Watched;
  // Stage mode asks for a screen wake lock; headless Chromium has none to give.
  await context.addInitScript(() => {
    const sentinel = { released: false, release: async () => {}, addEventListener: () => {}, removeEventListener: () => {} };
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: async () => sentinel } });
  });
  await context.route("**/*", (route) => {
    const request = route.request();
    if (["GET", "HEAD", "OPTIONS"].includes(request.method()) || !origins.includes(new URL(request.url()).origin)) {
      return route.continue();
    }
    log.push(`blocked write: ${request.method()} ${short(request.url())}`);
    return route.abort();
  });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const url = message.location().url;
    const status = Number(/status of (\d{3})/.exec(message.text())?.[1]);
    if (isAllowedHttpFailure(status, url, { signedOut: watched.signedOut, apiBase: apiUrl })) return;
    log.push(`console: ${message.text().slice(0, 160)}${url ? ` (${short(url)})` : ""}`);
  });
  page.on("pageerror", (error) => log.push(`pageerror: ${error.message.slice(0, 160)}`));
  page.on("response", (response) => {
    const status = response.status();
    if (status < 400) return;
    if (isAllowedHttpFailure(status, response.url(), { signedOut: watched.signedOut, apiBase: apiUrl })) return;
    log.push(`http ${status} ${response.request().method()} ${short(response.url())}`);
  });
  watched.page = page;
  return watched;
}

function newContext(browser: import("@playwright/test").Browser, info: { project: { use: object } }) {
  return browser.newContext({ ...info.project.use, baseURL: baseUrl });
}

/** One signed-in page per worker; a failed test restarts the worker and signs in again. */
const test = base.extend<object, { session: Watched & { login: { ok: boolean; disabled: boolean; detail: string } } }>({
  session: [
    async ({ browser }, use, workerInfo) => {
      const context = await newContext(browser, workerInfo);
      const watched = await openWatched(context, false);
      const login = { ok: false, disabled: false, detail: "" };
      try {
        const response = await watched.page.goto(`${apiUrl}/auth/dev/login`, { waitUntil: "load" });
        const landed = new URL(watched.page.url());
        login.disabled =
          [403, 404, 405].includes(response?.status() ?? 0) ||
          landed.searchParams.get("authError") === "dev_login_unavailable";
        login.ok = !login.disabled && landed.pathname.endsWith("/dashboard") && (response?.status() ?? 0) < 400;
        login.detail = login.ok ? "" : `dev login landed on ${landed.pathname} (HTTP ${response?.status()})`;
      } catch (error) {
        login.detail = `dev login failed: ${firstLine(error)}`;
      }
      await use(Object.assign(watched, { login }));
      await context.close();
    },
    { scope: "worker" }
  ]
});

/** Visit one page and collect every reason it should not have been deployed. */
async function checkPage(
  watched: Watched,
  info: TestInfo,
  pathname: string,
  ready?: (page: Page) => Promise<unknown>
) {
  const { page, log } = watched;
  const fails: string[] = [];
  log.length = 0;
  try {
    const response = await page.goto(`${baseUrl}${pathname}`, { waitUntil: "load" });
    if (!response || response.status() >= 400) fails.push(`document HTTP ${response?.status() ?? "none"}`);
    // Pages that poll never go idle; the cap keeps them moving.
    await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
    await ready?.(page);
    const facts = await page.evaluate(collectTapFacts, TAP_TARGET_SELECTOR);
    if (facts.overflow > 0) fails.push(`overflow +${facts.overflow}px: ${facts.wide.slice(0, 3).join(" | ")}`);
    if (info.project.name.startsWith("mobile")) {
      const small = findSmallTapTargets(facts.candidates, facts.vw);
      if (small.length) fails.push(`tap<44px x${small.length}: ${small.slice(0, 6).join(" | ")}`);
    }
  } catch (error) {
    fails.push(`assert: ${firstLine(error)}`);
  }
  fails.push(...log.splice(0).slice(0, 5));
  if (fails.length) {
    const name = `${info.project.name}${pathname.replace(/\W+/g, "-")}.png`;
    await page.screenshot({ path: path.join(outDir, "screenshots", name) }).catch(() => {});
    throw new Error(fails.join("; "));
  }
}

test("A1 signed-out gate", async ({ browser }, info) => {
  const context = await newContext(browser, info);
  try {
    const watched = await openWatched(context, true);
    const { page } = watched;
    await checkPage(watched, info, "/dashboard", async () => {
      await page.getByText("Sign in to BandDuder").first().waitFor({ timeout: 10_000 });
    });
    for (const pathname of ["/grok-bot", "/booking-inbox"]) {
      await checkPage(watched, info, pathname, async () => {
        await page.getByText(/Sign in/).first().waitFor({ timeout: 10_000 });
      });
    }
    const approvals = await page.request.get(`${apiUrl}/approvals?status=pending`);
    if (![401, 403].includes(approvals.status())) throw new Error(`signed-out /approvals returned ${approvals.status()}`);
    const feed = await page.request.get(`${apiUrl}/calendar-feed/smoke-bogus-token.ics`);
    if (feed.status() < 400 || (await feed.text()).includes("BEGIN:VCALENDAR")) {
      throw new Error(`bogus calendar token returned ${feed.status()}`);
    }
    // Headless Chromium does not always request the favicon itself.
    const favicon = await page.request.get(`${baseUrl}/favicon.ico`);
    if (favicon.status() >= 400) throw new Error(`/favicon.ico returned ${favicon.status()}`);
  } finally {
    await context.close();
  }
});

test("A2 demo login", ({ session }) => {
  test.skip(session.login.disabled && !requireLogin, "dev login disabled");
  if (!session.login.ok) throw new Error(session.login.detail || "dev login disabled but SMOKE_REQUIRE_LOGIN=1");
});

/** A signed-in page is ready when it stayed put, rendered, and loaded its data. */
async function expectSignedInPage(page: Page, pathname: string) {
  const expected = new URL(pathname, baseUrl);
  const actual = new URL(page.url());
  if (actual.pathname !== expected.pathname || (expected.search && actual.search !== expected.search)) throw new Error(`landed on ${actual.pathname}${actual.search}`);
  await page.locator("main").first().waitFor({ timeout: 10_000 });
  if (await page.getByText("Sign in to BandDuder").count()) throw new Error("shows the sign-in gate");
  if (await page.getByText(/could not be loaded|could not be verified|could not be checked/i).count()) {
    throw new Error("page reports data that could not be loaded");
  }
}

for (const { id, path: pathname } of SMOKE_PAGES) {
  test(`${id} ${pathname}`, async ({ session }, info) => {
    test.skip(!session.login.ok, "not signed in");
    await checkPage(session, info, pathname, async (page) => {
      await expectSignedInPage(page, pathname);
      if (pathname === "/dashboard") {
        await page.getByRole("heading", { name: "Needs you", exact: true }).waitFor({ timeout: 10_000 });
      }
    });
  });
}

test("F3 stage mode", async ({ session }, info) => {
  test.skip(!session.login.ok, "not signed in");
  let stagePath: string | null = null;
  for (const source of STAGE_LINK_PAGES) {
    await session.page.goto(`${baseUrl}${source}`, { waitUntil: "load" });
    const link = session.page.locator('main a[href$="/stage"]').first();
    await link.waitFor({ state: "attached", timeout: 5_000 }).catch(() => {});
    stagePath = (await link.count()) ? await link.getAttribute("href") : null;
    if (stagePath) break;
  }
  test.skip(!stagePath, "no setlist links to Stage mode");
  const target = stagePath as string;
  await checkPage(session, info, target, (page) => expectSignedInPage(page, target));
});
