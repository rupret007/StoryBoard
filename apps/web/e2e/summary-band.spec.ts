import { expect, test, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const proof = api + "/monthly-summary/anonymized-proof";
const local = createRequire(__filename);
const { requireTestDatabaseUrl } = local("../../../scripts/test-database.mjs");
const { Client } = local("pg");

async function setup(page: Page) {
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const create = async (sourceArtistId: string, name: string): Promise<string> => {
    const response = await page.request.post(api + "/onboarding/additional-artist", {
      headers: { origin }, data: { sourceArtistId, name: name + " " + randomUUID().slice(0, 8) }
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).artistId;
  };
  const first = await create(me.currentArtistId ?? me.memberships[0].artistId, "Juniper Arcade");
  const second = await create(first, "Copper Window");
  const current = await page.request.post(api + "/auth/session/artist", { headers: { origin }, data: { artistId: first } });
  expect(current.ok()).toBe(true);
  const month = new Date().toISOString().slice(0, 7);
  const gig = await page.request.post(api + "/events", {
    headers: { origin, "x-artist-id": second },
    data: { type: "gig", status: "confirmed", title: "Copper Window rehearsal hall", startsAt: month + "-15T20:00:00Z", timezone: "UTC" }
  });
  expect(gig.ok()).toBe(true);
  await page.goto("/summary");
  await expect(page.getByRole("heading", { name: "What worked this month" })).toBeVisible();
  const band = page.getByRole("combobox", { name: "Band", exact: true });
  await expect(band).toHaveValue(first);
  const shows = page.getByRole("listitem").filter({ hasText: "Shows booked" }).first();
  await expect(shows).toHaveText(/Shows booked\s*0/);
  return { first, second, operatorId: me.operator.id, band, shows };
}

async function fit(page: Page, file: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (page.viewportSize()?.width === 390) {
    await page.screenshot({ path: "e2e-artifacts/mobile-390/summary-" + file + ".png" });
  }
}

for (const width of [390, 1280]) test("Summary drafts and audits for the band still on screen at " + width + "px", async ({ page, context }) => {
  test.setTimeout(100_000);
  await page.setViewportSize({ width, height: 844 });
  const { first, second, band, shows } = await setup(page);
  const other = await context.newPage();
  await other.setViewportSize({ width, height: 844 });
  await other.goto("/summary");
  const otherBand = other.getByRole("combobox", { name: "Band", exact: true });
  await otherBand.selectOption(second);
  await expect(otherBand).toHaveValue(second);
  await expect(other.getByRole("listitem").filter({ hasText: "Shows booked" }).first()).toHaveText(/Shows booked\s*1/);
  await page.bringToFront();
  await expect(band).toHaveValue(first);
  const draft = page.getByRole("button", { name: "Draft anonymized proof" });
  const visibleBand = await band.locator("option:checked").innerText();
  await expect(draft).toHaveAccessibleDescription(visibleBand + " · " + new Date().toISOString().slice(0, 7));
  await draft.focus();
  const bounds = await draft.boundingBox();
  expect(bounds?.height).toBeGreaterThanOrEqual(44);
  expect(bounds?.width).toBeGreaterThanOrEqual(44);
  await fit(page, "start");
  const announcement = page.locator("#monthly-proof-status");
  await expect(announcement).toHaveAttribute("role", "status");
  await expect(announcement).toBeEmpty();
  const pending = page.waitForResponse(r => r.request().method() === "POST" && r.url().startsWith(proof));
  await draft.press("Enter");
  const response = await pending;
  expect(response.status()).toBe(201);
  const body = await response.json();
  expect(body.published).toBe(false);
  expect(body.pendingOwnerApproval).toBe(true);
  await expect(page.locator("pre").filter({ hasText: "Draft anonymized proof" })).toBeVisible();
  await expect(announcement).toContainText("Draft anonymized proof");
  await fit(page, "draft");
  if (width === 390) {
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await draft.evaluate(element => element.scrollIntoView({ block: "center" }));
    await fit(page, "zoom");
    // Keep both the band name and action clear of sticky phone controls.
    for (const target of [page.locator("#monthly-proof-band"), draft]) {
      expect(await target.evaluate(element => {
        const box = element.getBoundingClientRect();
        return [box.top + 2, box.bottom - 2].every(y =>
          element.contains(document.elementFromPoint(box.left + box.width / 2, y)));
      })).toBe(true);
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  } else {
    await page.screenshot({ path: "e2e-artifacts/summary-desktop.png" });
  }
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    const audit = await db.query('SELECT "artistId" FROM "AuditEvent" WHERE "artistId" IN ($1,$2) AND action=$3', [first, second, "monthly_proof.drafted"]);
    expect.soft(audit.rows).toEqual([{ artistId: first }]);
  } finally { await db.end(); }
  expect.soft(response.request().headers()["x-artist-id"]).toBe(first);
  expect.soft(body.snippet).toContain("Shows booked: 0");
  expect.soft(body.snippet).not.toMatch(/Juniper Arcade|Copper Window/);
  await band.selectOption(second);
  await expect(band).toHaveValue(second);
  await expect(shows).toHaveText(/Shows booked\s*1/);
  await expect(page.locator("pre").filter({ hasText: "Draft anonymized proof" })).toHaveCount(0);
});

test("Summary refuses stale editor access even if the other band still allows drafts", async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { first, second, operatorId } = await setup(page);
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    const other = await context.newPage();
    const switched = await other.request.post(api + "/auth/session/artist", { headers: { origin }, data: { artistId: second } });
    expect(switched.ok()).toBe(true);
    const changed = await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3 AND role=$4', ["viewer", first, operatorId, "owner"]);
    expect(changed.rowCount).toBe(1);
    const pending = page.waitForResponse(r => r.request().method() === "POST" && r.url().startsWith(proof));
    await page.getByRole("button", { name: "Draft anonymized proof" }).click();
    const response = await pending;
    const audit = await db.query('SELECT count(*)::int AS n FROM "AuditEvent" WHERE "artistId" IN ($1,$2) AND action=$3', [first, second, "monthly_proof.drafted"]);
    expect.soft(audit.rows[0].n).toBe(0);
    expect(response.status()).toBe(403);
    await expect(page.getByRole("alert").filter({ hasText: "Your access to this band changed. Reload the page to check your permissions." }).first()).toBeVisible();
    await expect(page.locator("pre").filter({ hasText: "Draft anonymized proof" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Draft anonymized proof" })).toBeDisabled();
    await fit(page, "denied");
  } finally {
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3', ["owner", first, operatorId]);
    await db.end();
  }
});

test("Menu hides Summary when another tab has changed bands until the header catches up", async ({ page, context }) => {
  test.setTimeout(100_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { first, second, operatorId, band, shows } = await setup(page);
  const other = await context.newPage();
  await page.goto("/dashboard");
  await expect(band).toHaveValue(first);
  await other.goto("/dashboard");
  const picker = other.getByRole("combobox", { name: "Band", exact: true });
  await picker.selectOption(second);
  await expect(picker).toHaveValue(second);
  await page.bringToFront();
  await expect(band).toHaveValue(first);
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Weekly summary", exact: true }).click();
  await expect(page).toHaveURL(/\/summary$/);
  const draft = page.getByRole("button", { name: "Draft anonymized proof" });
  const reload = page.getByRole("button", { name: "Reload summary" });
  await expect(reload).toBeVisible();
  await expect(shows).toHaveCount(0);
  await expect(draft).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Operational snapshot" })).toHaveCount(0);
  await fit(page, "mismatch");
  await reload.click();
  await expect(band).toHaveValue(second);
  await expect(page.locator("#monthly-proof-band")).toContainText("Copper Window");
  await expect(shows).toHaveText(/Shows booked\s*1/);

  await page.route("**/monthly-summary/anonymized-proof**", route => route.fulfill({
    status: 503,
    headers: { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true" },
    json: { message: "Synthetic private failure details" }
  }), { times: 1 });
  const failed = page.waitForResponse(r => r.request().method() === "POST" && r.url().startsWith(proof));
  await draft.click();
  expect((await failed).status()).toBe(503);
  await expect(page.getByRole("alert").filter({ hasText: "Could not verify the draft." })).toBeVisible();
  await expect(page.getByText(/Synthetic private failure details/)).toHaveCount(0);
  await expect(draft).toBeDisabled();
  await expect(page.locator("pre")).toHaveCount(0);
  await fit(page, "failed");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    const changed = await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3 AND role=$4', ["viewer", second, operatorId, "owner"]);
    expect(changed.rowCount).toBe(1);
    await page.reload();
    const note = page.getByText("Owners and members can draft a proof for review.");
    await expect(note).toBeVisible();
    await expect(draft).toHaveCount(0);
    await note.evaluate(element => element.scrollIntoView({ block: "center" }));
    await fit(page, "viewer");
    const audit = await db.query('SELECT count(*)::int AS n FROM "AuditEvent" WHERE "artistId" IN ($1,$2) AND action=$3', [first, second, "monthly_proof.drafted"]);
    expect(audit.rows[0].n).toBe(0);
  } finally {
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3', ["owner", second, operatorId]);
    await db.end();
  }
});
