import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("a blocked hold keeps the original excerpt private and opens a review task on a phone", async ({ page }) => {
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const original = me.currentArtistId ?? me.memberships[0].artistId;
  const id = "e2e-hold-" + randomUUID();
  const saved = "Yes, June 21 works. <b>Please confirm the time.</b>";
  const select = async (artistId: string) => {
    const response = await page.request.post(api + "/auth/session/artist", { headers: { origin }, data: { artistId } });
    expect(response.ok()).toBe(true);
  };
  const writes: string[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method()) && /booking|task|approval|calendar/.test(url.pathname)) writes.push(url.pathname);
  });
  await db.connect();
  try {
    await db.query('INSERT INTO "Artist" (id, name, slug, "updatedAt") VALUES ($1,$2,$1,NOW())', [id, "Tulsa rehearsal"]);
    await db.query('INSERT INTO "ArtistMembership" (id,"artistId","operatorId",role) VALUES ($1,$1,$2,$3)', [id, me.operator.id, "owner"]);
    await db.query(`INSERT INTO "BookingAgentReply"
      (id, "artistId", "providerMessageId", "threadId", "fromEmail", subject, snippet, classification, confidence,
       "extractedDates", status, escalated, "escalationReason", "receivedAt")
      VALUES ($1,$1,$1,$1,'buyer@example.test','Tulsa opening slot',$2,'yes',1,'[]','escalated',true,'booking_owner_review',TIMESTAMP '2031-06-02 04:15:00')`,
      [id, saved]);
    await db.query(`INSERT INTO "Task" (id,"artistId",title,"sourceKey","updatedAt")
      VALUES ($1,$1,'Review Tulsa opening slot',$2,NOW())`, [id, "booking_agent_reply:" + id]);
    await select(id);
    await page.goto("/booking-agent?tab=replies");
    const card = page.getByRole("listitem").filter({ hasText: "Tulsa opening slot" });
    const summary = card.locator("summary");
    const link = card.getByRole("link", { name: "Review task" });
    await expect(card).toContainText("could not verify an owner");
    await expect(card.locator("time")).toContainText("Jun 1, 2031");
    await expect(card.locator("time")).toContainText("11:15 PM");
    await expect(card.locator("blockquote")).toBeHidden();
    await summary.press("Enter");
    await expect(card.locator("blockquote")).toHaveText(saved);
    await expect(card.locator("blockquote b")).toHaveCount(0);
    await expect(link).toHaveAttribute("href", "/tasks#task-" + id);
    for (const target of [summary, link]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    await card.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(link).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/hold-owner.png" });
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE id=$2 AND "artistId"=$2', ["viewer", id]);
    await page.reload();
    await expect(card).toContainText("could not verify an owner");
    await expect(summary).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("June 21 works");
    await card.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.screenshot({ path: "e2e-artifacts/mobile-390/hold-viewer.png" });
    expect(writes).toEqual([]);
  } finally {
    try { await select(original); }
    finally {
      try { await db.query('DELETE FROM "Artist" WHERE id=$1 AND slug=$1', [id]); }
      finally { await db.end(); }
    }
  }
});
