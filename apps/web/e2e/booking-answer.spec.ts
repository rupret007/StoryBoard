import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("a saved draft still needs attention until the band reports an answer", async ({ page }) => {
  test.setTimeout(90_000);
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const original = me.currentArtistId ?? me.memberships[0].artistId;
  const id = "e2e-answer-" + randomUUID();
  const select = async (artistId: string) => {
    const response = await page.request.post(api + "/auth/session/artist", { headers: { origin }, data: { artistId } });
    expect(response.ok()).toBe(true);
  };
  const writes: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && /booking|send|approv|publish|draft|calendar|reply-triage/.test(path)) writes.push(path);
  });
  await db.connect();
  try {
    await db.query('INSERT INTO "Artist" (id, name, slug, "updatedAt") VALUES ($1,$2,$1,NOW())', [id, "Lantern Parade"]);
    await db.query('INSERT INTO "ArtistMembership" (id,"artistId","operatorId",role) VALUES ($1,$1,$2,$3)', [id, me.operator.id, "owner"]);
    await db.query(`INSERT INTO "BookingCampaign" (id,"artistId",name,"subjectTemplate","bodyTemplate","updatedAt")
      VALUES ($1,$1,'OKC · March openings','Friday support','Hi',NOW())`, [id]);
    await db.query(`INSERT INTO "BookingProspect" (id,"artistId",kind,name,city,"updatedAt")
      VALUES ($1,$1,'venue','Example Hall','Oklahoma City',NOW())`, [id]);
    await db.query(`INSERT INTO "BookingCampaignRecipient" (id,"campaignId","prospectId",status,"updatedAt")
      VALUES ($1,$1,$1,'replied',NOW())`, [id]);
    await db.query(`INSERT INTO "BookingReply" (id,"artistId","recipientId","providerMessageId","providerThreadId",
      "fromEmail",subject,snippet,intent,"receivedAt","updatedAt")
      VALUES ($1,$1,$1,$1,$1,'casey@example.test','Re: Open in OKC','Can you send a live video for March 12?',
        'needs_info', NOW() - interval '10 days', NOW())`, [id]);
    await db.query(`INSERT INTO "ApprovalRequest" (id,"artistId",title,"actionType",status,payload,"updatedAt")
      VALUES ($1,$1,'Reply draft','outbound_email_batch','executed',$2::jsonb,NOW())`, [id, JSON.stringify({
      bookingReplyId: id, drafts: [{ message: { to: "casey@example.test", threadId: id, subject: "Re: Open in OKC", body: "Hi Casey" } }],
      executionResult: { gmailMode: "mock", drafts: [{ draftId: id, messageId: id, providerMode: "mock" }] }
    })]);
    await select(id);
    // Enter via the saved question. The streamed route can reset an early
    // scripted scroll while the shell is still positioning the page.
    await page.goto("/booking?tab=replies#reply-" + id);
    const queue = page.getByTestId("reply-triage");
    const card = page.locator("#reply-" + id);
    const answer = card.getByTestId("answer-status");
    await expect(card).toBeFocused();
    await expect(answer).toBeInViewport();
    const prompt = answer.locator("summary");
    const phone = answer.getByRole("button", { name: "Phone" });
    const undo = answer.getByRole("button", { name: "Undo report" });
    const capture = async (name: string) => {
      // Reposition only the camera after a layout change, never the interaction.
      await expect(async () => {
        await answer.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
        await expect(answer).toBeInViewport({ ratio: 0.95, timeout: 1000 });
      }).toPass({ timeout: 5000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: "e2e-artifacts/mobile-390/answer-" + name + ".png" });
    };
    await expect(queue).toContainText("Test draft. Nothing was sent.");
    await expect(queue.getByRole("button", { name: /Prepare an answer/ })).toHaveCount(0);
    await expect(answer).toContainText("Test draft");
    await expect(card.getByRole("textbox", { name: "Reply body" })).toHaveCount(0);
    await capture("draft");
    await prompt.press("Enter");
    for (const el of [prompt, phone]) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await capture("options");
    await phone.click();
    await expect(answer).toContainText("Answer reported");
    await expect(answer).toContainText("phone");
    await expect(queue).toContainText("No replies need you");
    expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(answer.getByRole("status")).toBeFocused();
    await capture("reported");
    await page.reload();
    await expect(card).toBeFocused();
    await expect(undo).toBeVisible();
    await undo.click();
    await expect(queue).toContainText("Test draft");
    await expect(prompt).toBeVisible();
    await capture("undo");
    await prompt.click();
    await db.query(`INSERT INTO "BookingReply" (id,"artistId","recipientId","providerMessageId","providerThreadId",
      "fromEmail",subject,snippet,intent,"receivedAt","updatedAt")
      VALUES ($2,$1,$1,$2,$1,'casey@example.test','Re: Open in OKC','The date is gone. Can you play March 19?',
        'needs_info',NOW(),NOW())`, [id, id + "-later"]);
    await phone.click();
    await expect(answer.getByRole("status")).toContainText("conversation changed");
    await expect(prompt).toHaveCount(0);
    await expect(queue).toContainText("March 19");
    await expect(answer.getByRole("status")).toBeFocused();
    await capture("stale");
    await page.reload();
    await expect(queue).toContainText("March 19");
    await expect(queue).toContainText("0 handled");
    await expect(answer).toContainText("newer message");
    await expect(prompt).toHaveCount(0);
    await db.query(`INSERT INTO "BookingReply" (id,"artistId","recipientId","providerMessageId","providerThreadId",
      "fromEmail",subject,snippet,intent,"receivedAt","updatedAt")
      VALUES ($2,$1,$1,$2,$1,'casey@example.test','Automatic reply','Back next week',
        'out_of_office',NOW(),NOW())`, [id, id + "-away"]);
    await page.reload();
    await expect(queue).toContainText("March 19");
    const paused = page.locator("#reply-" + id + "-later");
    await expect(paused).toContainText("automatic reply paused");
    await expect(paused.locator("summary", { hasText: "I already answered" })).toBeVisible();
    await expect(paused.getByRole("textbox", { name: "Reply body" })).toHaveCount(0);
    await expect(page.locator("#reply-" + id + "-away")).toContainText("No answer needed");
    await paused.getByTestId("answer-status").evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/answer-away.png" });
    const previous = id + "-approval";
    await db.query(`INSERT INTO "ApprovalRequest" (id,"artistId",title,status,"actionType",payload,"executionState","approvedAt","updatedAt")
      VALUES ($1,$2,'Confirm the earlier date','approved','outbound_email_batch',$3,'pending',NOW(),NOW())`,
      [previous, id, JSON.stringify({ bookingReplyId: id, drafts: [{ message: {
        to: "casey@example.test", threadId: id, subject: "Re: Open in OKC", body: "Can we confirm March 12?"
      } }] })]);
    await page.goto("/approvals");
    const reset = page.getByRole("button", { name: "Return to review" });
    await expect(reset).toBeVisible();
    await reset.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    expect((await reset.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/answer-recovery.png" });
    await reset.press("Enter");
    await expect(page.getByText(/Back in review/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Reject", exact: true })).toBeVisible();
    const result = await db.query('SELECT status, revision, "executionAttemptedAt" FROM "ApprovalRequest" WHERE id=$1 AND "artistId"=$2', [previous, id]);
    expect(result.rows).toEqual([{ status: "pending", revision: 2, executionAttemptedAt: null }]);
    await db.query(`INSERT INTO "BookingOpportunity" (id,"artistId",title,stage,"updatedAt")
      VALUES ($1,$1,'Example Hall in OKC','offer',NOW())`, [id]);
    await db.query('UPDATE "BookingReply" SET "opportunityId"=$1 WHERE "artistId"=$1', [id]);
    await db.query('UPDATE "BookingCampaignRecipient" SET "opportunityId"=$1 WHERE id=$1 AND "campaignId"=$1', [id]);
    await db.query(`INSERT INTO "DealOffer" (id,"artistId","opportunityId",title,status,"offerAmountMinor","performanceDate","updatedAt")
      VALUES ($1,$1,$1,'Example Hall in OKC','proposed',40000,'2027-03-12T12:00:00Z',NOW())`, [id]);
    await db.query(`INSERT INTO "DealMemo" (id,"dealOfferId",version,"termsSnapshot") VALUES ($1,$1,1,$2)`,
      [id, JSON.stringify({ source: "reply", replyId: id })]);
    await page.goto("/booking?tab=replies");
    const latest = page.getByTestId("deal-latest-reply");
    await expect(latest).toContainText("The date is gone. Can you play March 19?");
    const link = latest.getByRole("link", { name: "Review latest reply" });
    await expect(link).toHaveAttribute("href", "#reply-" + id + "-later");
    await link.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/answer-deal.png" });
    await link.press("Enter");
    await expect(page.locator("#reply-" + id + "-later")).toBeInViewport();
    await db.query('DELETE FROM "BookingReply" WHERE id=$1 AND "artistId"=$2', [id + "-away", id]);
    await db.query('UPDATE "ArtistMembership" SET role=$1 WHERE id=$2 AND "artistId"=$2', ["viewer", id]);
    await page.reload();
    await expect(queue).toContainText("March 19");
    await expect(page.getByText("I already answered", { exact: true })).toHaveCount(0);
    await capture("viewer");
    await page.setViewportSize({ width: 1360, height: 940 });
    await capture("desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await capture("zoom");
    await db.query('DELETE FROM "BookingReply" WHERE "artistId"=$1', [id]);
    await page.reload();
    await expect(queue).toContainText("No replies need you");
    await queue.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.screenshot({ path: "e2e-artifacts/mobile-390/answer-empty.png" });
    expect(writes).toHaveLength(3);
    expect(writes.every(path => path.endsWith("/booking-replies/" + id + "/answer-report"))).toBe(true);
  } finally {
    try { await select(original); }
    finally {
      try {
        await db.query('DELETE FROM "BookingCampaign" WHERE id=$1 AND "artistId"=$1', [id]);
        await db.query('DELETE FROM "Artist" WHERE id=$1 AND slug=$1', [id]);
      } finally { await db.end(); }
    }
  }
});
