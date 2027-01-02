import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, timezoneId: "America/Chicago" });

test("Carry out without Google Calendar leaves the approved show waiting and offers the private link", async ({ page }) => {
  // A regular owner with no Google grant, separate from the Dev login simulator.
  const fixture = createRequire(__filename);
  const { Client } = fixture("pg");
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { signSessionPayload } = fixture("../../api/dist/auth/session-cookie.js");
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Test session signing requires SESSION_SECRET");
  const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
  const origin = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  const artistId = randomUUID();
  const operatorId = randomUUID();
  const email = `sam-${operatorId.slice(0, 8)}@example.test`;
  await db.connect();
  try {
    await db.query('INSERT INTO "Artist" (id, name, slug, "updatedAt") VALUES ($1,$2,$3,NOW())',
      [artistId, "Evening Parade", `calendar-${artistId}`]);
    await db.query('INSERT INTO "Operator" (id, email, "updatedAt") VALUES ($1,$2,NOW())',
      [operatorId, email]);
    await db.query('INSERT INTO "ArtistMembership" (id, "operatorId", "artistId", role) VALUES ($1,$2,$3,$4)',
      [randomUUID(), operatorId, artistId, "owner"]);
    const value = signSessionPayload({ v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 3600000 }, secret);
    await page.context().addCookies([{ name: "sb_session", value, url: origin, httpOnly: true, sameSite: "Lax" }]);

    const start = new Date(Date.now() + 14 * 86400000);
    start.setUTCHours(1, 0, 0, 0);
    const show = await page.request.post(api + "/events", {
      headers: { origin, "x-artist-id": artistId },
      data: { type: "gig", status: "confirmed", title: "Willow Room", timezone: "America/Chicago",
        startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3 * 3600000).toISOString() }
    });
    expect(show.ok(), await show.text()).toBe(true);
    const { id } = await show.json();
    await page.goto("/approvals");
    const card = page.getByRole("article", { name: "Add Willow Room to Google Calendar" });
    await card.getByRole("button", { name: "Approve", exact: true }).click();
    const execution = page.waitForResponse(res => res.request().method() === "POST" && res.url().endsWith("/execute"));
    await card.getByRole("button", { name: "Carry out" }).click();
    const response = await execution;
    const saved = await db.query(`SELECT a.status, a."executionState", a."executionAttemptedAt", a."executionClaimId",
        a.payload->'executionResult' AS result, e."calendarEventId",
        EXISTS (SELECT 1 FROM "ApprovalDecision" WHERE "approvalId" = a.id AND kind = 'execute') AS receipt
      FROM "ApprovalRequest" a JOIN "BandEvent" e ON a."eventId" = e.id
      WHERE e.id = $1 AND a."actionType" = 'calendar_hold_batch'`, [id]);
    expect(saved.rows).toEqual([{ status: "approved", executionState: "none", executionAttemptedAt: null,
      executionClaimId: null, result: null, calendarEventId: null, receipt: false }]);
    expect(response.status()).toBe(400);
    const alert = card.getByRole("alert");
    await expect(alert).toContainText("No Google Calendar is connected");
    await expect(alert).toBeInViewport({ ratio: 1 });
    await expect(page.getByText(/Result saved/)).toHaveCount(0);
    const link = alert.getByRole("link", { name: /private calendar link on Shows/i });
    await expect(link).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/calendar-not-connected.png", scale: "css" });
    await expect(card.locator(".sb-btn-primary")).toHaveAccessibleName(/private calendar link on Shows/i);
    await expect(card.getByText(`by ${email}`, { exact: true })).toHaveCount(2);
    await link.click();
    await expect(page).toHaveURL(/\/operations\?tab=events#subscribe-calendar$/);
    await expect(page.getByRole("button", { name: "Create private link" })).toBeInViewport();
    await page.goto("/approvals");
    await expect(card.getByRole("button", { name: "Carry out" })).toBeEnabled();
  } finally {
    await db.end();
  }
});
