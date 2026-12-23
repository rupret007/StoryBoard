import { expect, test, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";

test.use({ viewport: { width: 390, height: 844 }, trace: "off" });

const dir = "e2e-artifacts/mobile-390";
const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const sentence = "Every Monday at 9 check OKC replies and draft follow-ups.";
const hashPattern = /^[0-9a-f]{64}$/;

function apiPath(path: string) {
  const origin = new URL(api).origin;
  return (url: URL) => url.origin === origin && url.pathname === path;
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

async function tapTargets(page: Page) {
  for (const target of await page.locator("main input, main textarea, main select, main button, main a").all()) {
    const box = await target.boundingBox();
    if (!box) continue;
    expect(box.height).toBeGreaterThanOrEqual(44);
    if (await target.evaluate((node) => node.tagName === "BUTTON" || node.getAttribute("role") === "button")) {
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
  }
}

async function shot(page: Page, name: string) {
  await mkdir(dir, { recursive: true });
  await noOverflow(page);
  await tapTargets(page);
  const detail = name === "trial" ? "Trial result" : name === "success" ? "Matched rule" : null;
  const focus = detail ? page.getByRole("region", { name: detail })
    : name === "empty" ? page.getByRole("button", { name: "Review routine" })
    : name === "cancel" ? page.getByRole("button", { name: "Cancel" })
    : name === "list-failure" ? page.getByRole("button", { name: "Retry" })
    : page.locator("main").getByRole("alert");
  if (name !== "empty") await focus.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await expect.poll(() => focus.evaluate(node => {
    const { left, right, top, bottom } = node.getBoundingClientRect();
    return [top + 2, bottom - 2].every(y => (node.matches(":disabled") ? node.parentElement! : node).contains(document.elementFromPoint((left + right) / 2, y)));
  })).toBe(true);
  await page.screenshot({ path: `${dir}/routine-${name}.png`, fullPage: false });
}

async function dedicatedBand(page: Page, name: string) {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const created = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId, name }
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { artistId } = await created.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web },
    data: { artistId }
  });
  expect(selected.ok(), await selected.text()).toBe(true);
  return { artistId, sourceArtistId };
}

async function seedCampaigns(artistId: string, names: string[]) {
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  const ids: string[] = [];
  try {
    for (const name of names) {
      const id = "c" + randomUUID().replace(/-/g, "").slice(0, 24);
      await db.query(
        `INSERT INTO "BookingCampaign" (id, "artistId", name, "subjectTemplate", "bodyTemplate", status, "updatedAt")
         VALUES ($1,$2,$3,$4,$5,'draft',NOW())`,
        [id, artistId, name, "Booking inquiry", "Hi"]
      );
      ids.push(id);
    }
  } finally {
    await db.end();
  }
  return ids;
}

async function fillSentence(page: Page, value: string) {
  const box = page.getByLabel("Routine sentence");
  await box.fill("");
  await box.fill(value);
}

test("real phone compile and trial stay on one synthetic band", async ({ page }) => {
  const band = await dedicatedBand(page, `Routine Preview ${Date.now()}`);
  await seedCampaigns(band.artistId, ["OKC spring rooms"]);
  await page.goto("/duder/routines");
  await expect(page.getByRole("heading", { name: "Routines" })).toBeVisible();
  await expect(page.getByText("No routines yet")).toBeVisible();
  await shot(page, "empty");

  const box = page.getByLabel("Routine sentence");
  await box.focus();
  await fillSentence(page, sentence);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Review routine" })).toBeFocused();
  const compileResponse = page.waitForResponse((response) =>
    response.url() === `${api}/routines/compile` && response.request().method() === "POST"
  );
  await page.keyboard.press("Enter");
  const compiled = await compileResponse;
  expect(compiled.ok(), await compiled.text()).toBe(true);
  expect(compiled.request().postDataJSON()).toEqual({ text: sentence });
  expect(compiled.request().headers()["x-artist-id"]).toBe(band.artistId);
  const preview = await compiled.json();
  expect(preview.status).toBe("preview");
  expect(preview.evidenceHash).toMatch(hashPattern);
  expect(preview.activationAvailable).toBe(false);
  const matched = page.getByRole("region", { name: "Matched rule" });
  await expect(matched.getByText("OKC spring rooms")).toBeVisible();
  await expect(matched.getByText(preview.timeZone)).toBeVisible();
  await expect(matched.getByText("Never sends on its own")).toBeVisible();
  await expect(matched.getByText(preview.nextOccurrence)).toBeVisible();
  await expect(page.getByRole("button", { name: /activate/i })).toHaveCount(0);
  await shot(page, "success");

  const trialResponse = page.waitForResponse((response) =>
    response.url() === `${api}/routines/${preview.id}/trial` && response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Try it now" }).click();
  const tried = await trialResponse;
  expect(tried.ok(), await tried.text()).toBe(true);
  expect(tried.request().postDataJSON()).toEqual({
    expectedVersion: preview.version,
    expectedEvidenceHash: preview.evidenceHash
  });
  const result = await tried.json();
  expect(result.truncated).toBe(false);
  expect(typeof result.scannedCount).toBe("number");
  await expect(page.getByRole("region", { name: "Trial result" }).getByRole("status")).toContainText(/qualified/);
  await shot(page, "trial");
  await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web },
    data: { artistId: band.sourceArtistId }
  });
});

test("cancel, empty clarification and mocked failure or denied states stay inspectable", async ({ page }) => {
  const band = await dedicatedBand(page, `Routine States ${Date.now()}`);
  await seedCampaigns(band.artistId, ["OKC spring rooms", "Oklahoma City holds"]);
  await page.goto("/duder/routines");
  await fillSentence(page, sentence);
  await page.getByRole("button", { name: "Review routine" }).click();
  await expect(page.getByText("Which campaign should this routine check?")).toBeVisible();
  await expect(page.getByRole("button", { name: "OKC spring rooms" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Oklahoma City holds" })).toBeVisible();
  await shot(page, "cancel");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Which campaign should this routine check?")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Try it now" })).toHaveCount(0);

  const compilePath = apiPath("/routines/compile");
  await page.route(compilePath, (route) =>
    route.fulfill({ status: 503, json: { message: "Could not verify the band plan." } })
  );
  await fillSentence(page, sentence);
  await page.getByRole("button", { name: "Review routine" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("Could not");
  await shot(page, "failure");
  await page.unroute(compilePath);

  await page.route(compilePath, (route) =>
    route.fulfill({ status: 403, json: { message: "Insufficient permissions for this artist" } })
  );
  await page.getByRole("button", { name: "Review routine" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("permission");
  await shot(page, "denied");
  await page.unroute(compilePath);

  await page.route(apiPath("/routines"), (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ status: 500, json: { message: "Could not load routines." } });
    }
    return route.continue();
  });
  await page.reload();
  await expect(page.locator("main").getByRole("alert")).toContainText("Could not load routines");
  await expect(page.getByText("No routines yet")).toHaveCount(0);
  await shot(page, "list-failure");
  await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web },
    data: { artistId: band.sourceArtistId }
  });
});

test("a slow start cannot accept and then lose a routine sentence", async ({ page }) => {
  const band = await dedicatedBand(page, `Routine Start ${Date.now()}`);
  let resume!: () => void;
  const loading = new Promise<void>((resolve) => { resume = resolve; });
  const scripts = /\/_next\/static\/.*\.js(?:\?.*)?$/;
  await page.route(scripts, async (route) => {
    await loading;
    await route.continue();
  });
  const listPath = apiPath("/routines");
  let releaseList!: () => void;
  const waitingForList = new Promise<void>((resolve) => { releaseList = resolve; });
  await page.route(listPath, async (route) => {
    if (route.request().method() === "GET") await waitingForList;
    await route.continue();
  });
  const box = page.getByLabel("Routine sentence");
  const review = page.getByRole("button", { name: "Review routine" });
  try {
    await page.goto("/duder/routines", { waitUntil: "commit" });
    await expect(box).toBeVisible();
    await expect(box).toBeDisabled();
    await expect(review).toBeDisabled();
    await expect(box).toHaveAttribute("placeholder", "Loading routine editor…");
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: `${dir}/routine-loading.png`, scale: "css" });
    resume();
    await expect(box).toBeEditable();
    await box.fill(sentence);
    await expect(review).toBeEnabled();
    await expect(page.getByText("Loading routines.", { exact: true })).toBeVisible();
    releaseList();
    await expect(page.getByText("No routines yet")).toBeVisible();
    await expect(box).toHaveValue(sentence);
    await expect(review).toBeEnabled();
    await noOverflow(page);
    await tapTargets(page);
    await page.screenshot({ path: `${dir}/routine-entered.png`, scale: "css" });
  } finally {
    resume();
    releaseList();
    await page.unroute(scripts);
    await page.unroute(listPath);
    const restored = await page.request.post(`${api}/auth/session/artist`, {
      headers: { origin: web }, data: { artistId: band.sourceArtistId }
    });
    expect(restored.ok()).toBe(true);
  }
});
