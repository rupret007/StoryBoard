import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

test.use({ viewport: { width: 390, height: 844 }, trace: "off" });

test("phone shows the band and member before changing access and Cancel makes no write", async ({ page }) => {
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
  const origin = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.currentArtistId ?? me.memberships[0].artistId;
  const created = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Midnight Practice" }
  });
  expect(created.ok()).toBe(true);
  const { artistId } = await created.json();
  const id = randomUUID();
  const email = "stage.manager." + id.slice(0, 8) + "@example.test";
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  try {
    await db.query('INSERT INTO "Operator" (id,email,name,"updatedAt") VALUES ($1,$2,$3,NOW())', [id, email, "Sam Rivers"]);
    await db.query('INSERT INTO "ArtistMembership" (id,"operatorId","artistId",role) VALUES ($1,$2,$3,$4)',
      [randomUUID(), id, artistId, "member"]);
    await page.goto("/team");
    const role = page.getByRole("button", { name: "Role for " + email });
    await expect(role).toHaveText("Manager");
    const capture = async (state: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await page.screenshot({ path: "e2e-artifacts/mobile-390/team-" + state + ".png", animations: "disabled" });
    };
    let writes = 0;
    page.on("request", request => {
      if (request.method() === "PATCH" && request.url().endsWith("/memberships")) writes++;
    });
    await role.click();
    await role.evaluate(el => window.scrollBy({ top: el.getBoundingClientRect().top - 124, behavior: "instant" }));
    const change = page.getByRole("button", { name: "Change " + email + " to Bandmate" });
    await expect(change).toBeVisible();
    await expect(page.getByText("Can send approved email. Only an Admin can publish social posts.", { exact: true })).toBeVisible();
    await capture("role");
    await change.click();
    const dialog = page.getByRole("dialog", { name: "Confirm role change" });
    await expect(dialog).toContainText("Midnight Practice");
    await expect(dialog).toContainText(email);
    await expect(dialog.getByRole("heading")).toBeFocused();
    for (const button of await dialog.getByRole("button").all()) {
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await dialog.evaluate(el => window.scrollBy({ top: el.getBoundingClientRect().top - 124, behavior: "instant" }));
    await capture("confirm");
    await dialog.getByRole("button", { name: "Cancel role change" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(role).toHaveText("Manager");
    expect(writes).toBe(0);
    await change.click();
    const response = page.waitForResponse(res => res.request().method() === "PATCH" && res.url().endsWith("/memberships"));
    await dialog.getByRole("button", { name: "Confirm role change" }).click();
    expect((await response).ok()).toBe(true);
    await expect(role).toHaveText("Bandmate");
    expect(writes).toBe(1);
    await role.evaluate(el => window.scrollBy({ top: el.getBoundingClientRect().top - 124, behavior: "instant" }));
    await capture("changed");
    await role.press("Enter");
    const promote = page.getByRole("button", { name: "Change " + email + " to Manager" });
    const guidance = page.getByText(/higher role requires BandDuder Pro.*On Free, remove them and invite them again with the right role/);
    await expect(guidance).toBeInViewport({ ratio: 1 });
    await expect(promote).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    expect(writes).toBe(1);
    await capture("free-promotion");

    // Exercise the existing stale-role and revoked-access checks with promotions enabled.
    const plan = await db.query(`UPDATE "ArtistPlan" SET plan = 'pro' WHERE "artistId" = $1 AND plan = 'free'`, [artistId]);
    expect(plan.rowCount).toBe(1);
    await page.reload();
    await role.press("Enter");
    await expect(promote).toBeVisible();
    await expect(guidance).toHaveCount(0);
    await promote.press("Enter");
    await expect(dialog.getByRole("heading")).toBeFocused();
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "operatorId"=$2 AND "artistId"=$3', ["owner", id, artistId]);
    for (const code of [409, 403]) {
      if (code === 403) {
        const revoked = await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "operatorId"<>$2 AND "artistId"=$3', ["viewer", id, artistId]);
        expect(revoked.rowCount).toBe(1);
      }
      const rejected = page.waitForResponse(res => res.request().method() === "PATCH" && res.url().endsWith("/memberships"));
      await dialog.getByRole("button", { name: "Confirm role change" }).press("Enter");
      expect((await rejected).status()).toBe(code);
      await expect(dialog.getByRole("alert")).toContainText(code === 403 ? "Only an Admin" : "Access changed");
      await dialog.evaluate(el => window.scrollBy({ top: el.getBoundingClientRect().top - 124, behavior: "instant" }));
      await capture(code === 409 ? "stale" : "denied");
    }
    await dialog.getByRole("button", { name: "Cancel role change" }).press("Enter");
    await expect(dialog).toHaveCount(0);
    expect(writes).toBe(3);
    const stored = await db.query('SELECT role FROM "ArtistMembership" WHERE "operatorId"=$1 AND "artistId"=$2', [id, artistId]);
    expect(stored.rows[0].role).toBe("owner");
  } finally {
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE "operatorId"<>$2 AND "artistId"=$3', ["owner", id, artistId]);
    await db.query(`UPDATE "ArtistPlan" SET plan = 'free' WHERE "artistId" = $1 AND plan = 'pro'`, [artistId]);
    await db.end();
    await page.request.post(api + "/auth/session/artist", { headers: { origin }, data: { artistId: sourceArtistId } });
  }
});
