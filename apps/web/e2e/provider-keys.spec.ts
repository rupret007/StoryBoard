import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, trace: "off" });

const web = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";
const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";

async function capture(page: Page, state: string) {
  const card = page.getByRole("region", { name: "AI providers" });
  await card.evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  for (const control of await card.locator("input, select, button").all()) {
    const box = await control.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({ path: `e2e-artifacts/mobile-390/providers-${state}.png`, scale: "css" });
}

async function privateBand(page: Page) {
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { signSessionPayload } = fixture("../../api/dist/auth/session-cookie.js");
  const { Client } = fixture("pg");
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Test session signing requires SESSION_SECRET");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  const artistId = randomUUID();
  const owner = randomUUID();
  const member = randomUUID();
  await db.connect();
  try {
    await db.query('INSERT INTO "Artist" (id, name, slug, "updatedAt") VALUES ($1,$2,$3,NOW())',
      [artistId, "Provider Test Band", `provider-${artistId}`]);
    for (const [id, role] of [[owner, "owner"], [member, "member"]] as const) {
      await db.query('INSERT INTO "Operator" (id, email, "updatedAt") VALUES ($1,$2,NOW())', [id, `${id}@example.test`]);
      await db.query('INSERT INTO "ArtistMembership" (id, "operatorId", "artistId", role) VALUES ($1,$2,$3,$4)',
        [randomUUID(), id, artistId, role]);
    }
  } finally {
    await db.end();
  }
  async function login(operatorId: string) {
    const value = signSessionPayload({ v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 3600000 }, secret);
    await page.context().addCookies([{ name: "sb_session", value, url: web, httpOnly: true, sameSite: "Lax" }]);
    await page.goto("/settings#ai-providers");
    await page.reload();
  }
  await login(owner);
  return { asMember: () => login(member), asOwner: () => login(owner) };
}

test("shared preview cannot enter or change a key", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  await page.goto("/settings#ai-providers");
  const card = page.getByRole("region", { name: "AI providers" });
  await expect(card).toContainText("Shared preview is read-only");
  await capture(page, "preview");
  await expect(card.getByLabel("API key")).toHaveCount(0);
  await expect(card.getByRole("button")).toHaveCount(0);
});

test("Duder key is write-only across reload, Test, replacement and Remove", async ({ page }) => {
  const key = "synthetic-local-fixture-8726";
  const band = await privateBand(page);
  const card = page.getByRole("region", { name: "AI providers" });
  const field = card.getByLabel("API key");
  await expect(field).toBeVisible();
  await capture(page, "empty");
  await field.fill(key);
  await card.getByRole("button", { name: "Save key" }).click();
  await expect(field).toHaveValue("");
  await expect(card).toContainText("••••8726");
  await page.reload();
  await expect(card).toContainText("Not checked yet");
  await expect(field).toHaveValue("");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.body.innerHTML]))).not.toContain(key);
  await capture(page, "saved");
  await card.getByRole("button", { name: "Test", exact: true }).click();
  await expect(card.getByRole("status")).toHaveText("OpenAI - Connection check unavailable");
  await expect(card.getByText(/^Connection check unavailable/)).toBeVisible();
  await capture(page, "checked");
  await card.getByRole("button", { name: "Test", exact: true }).click();
  await expect(card.getByRole("status")).toHaveText("Wait a minute before testing again.");
  await capture(page, "cooldown");
  await field.fill("synthetic-replacement-9432");
  await card.getByRole("button", { name: "Replace key" }).click();
  await expect(card).toContainText("••••9432");
  await expect(card).toContainText("Not checked yet");
  await expect(card).not.toContainText("8726");
  await band.asMember();
  await expect(card).toContainText("••••9432");
  await expect(card).toContainText("Only band owners");
  await expect(card.getByRole("button")).toHaveCount(0);
  await expect(field).toHaveCount(0);
  await capture(page, "member");
  await band.asOwner();
  await card.getByRole("button", { name: "Remove" }).click();
  await expect(card).toContainText("Key removed");
  await expect(card).not.toContainText("9432");
});

test("phone reports invalid saves, storage outage and load failure without retaining input", async ({ page }) => {
  await privateBand(page);
  const card = page.getByRole("region", { name: "AI providers" });
  const field = card.getByLabel("API key");
  await field.fill("short");
  await card.getByRole("button", { name: "Save key" }).click();
  await expect(card.getByRole("status")).toHaveText("Check the provider, model and key.");
  await expect(field).toHaveValue("");
  await capture(page, "invalid");
  let failed = false;
  await page.route("**/llm-credentials", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, status: failed ? 503 : 200,
      json: failed ? {} : { ...await response.json(), available: false } });
  });
  await page.reload();
  await expect(card).toContainText("Key storage and testing are unavailable.");
  await expect(field).toHaveCount(0);
  await capture(page, "storage");
  failed = true;
  await page.reload();
  await expect(card.getByRole("status")).toHaveText("Provider settings unavailable. Reload to try again.");
  await capture(page, "outage");
  await expect(field).toHaveCount(0);
});
