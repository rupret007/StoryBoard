import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

test("a market suggestion opens the specific lead with the shared inbox and saved reference", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const added = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Evening Parade " + Date.now() }
  });
  expect(added.ok(), await added.text()).toBeTruthy();
  const { artistId } = await added.json();
  const headers = { origin, "x-artist-id": artistId };
  async function save(url: string, data: object, method = "POST") {
    const response = await page.request.fetch(api + url, { method, headers, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response;
  }
  await save("/auth/session/artist", { artistId });
  await save("/manager/members", { name: "Linked Performer", linkedOperatorId: me.operator.id });
  const city = "Oklahoma City";
  await save("/booking-profile", { homeCity: city, genres: ["soul"], showSwapMarket: city }, "PUT");
  const websiteUrl = "https://musicbrainz.org/artist";
  const name = "West Lantern Room";
  async function lead(title: string, link?: string) {
    const response = await save("/booking-prospects", { name: title, kind: "venue", city, status: "qualified", websiteUrl: link });
    const { id } = await response.json();
    await save("/booking-prospects/" + id + "/contact",
      { contact: { fullName: "Sample Buyer", email: "lantern@example.test", role: "Talent buyer" } }, "PUT");
    return id as string;
  }
  const id = await lead(name, websiteUrl);
  const alias = await lead("A duplicate", websiteUrl + "?token=fixture");
  const unexpected: string[] = [];
  await page.route("https://musicbrainz.org/**", route => {
    unexpected.push("requested external reference");
    return route.abort();
  });
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method()) && /booking-|campaign|approval|contact|prospect|pitch/.test(path)) {
      unexpected.push(path);
    }
  });
  await page.goto("/manager");
  const desk = page.getByTestId("market-pitch-desk");
  const open = desk.getByRole("link", { name, exact: true });
  await expect(open).toBeVisible();
  await expect(desk.getByRole("listitem")).toHaveCount(1);
  await expect(desk).not.toContainText("A duplicate");
  await expect(open).toHaveAttribute("href", new RegExp("#prospect-" + id + "$"));
  await desk.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const shot = async (suffix: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/market-" + suffix + ".png", scale: "css" });
  };
  await shot("source");
  await open.press("Enter");
  const chosen = page.locator("#prospect-" + id);
  await expect(chosen).toContainText("lantern@example.test");
  await expect(chosen).toBeFocused();
  await expect(page.locator("#prospect-" + alias).getByRole("link", { name: /Research/ })).toHaveCount(0);
  await expect(chosen.getByText(/Buyer: Sample Buyer/)).toBeInViewport({ ratio: 1 });
  expect((await chosen.boundingBox())!.y).toBeGreaterThanOrEqual(64);
  await shot("destination");
  const research = chosen.getByRole("link", { name: /Research West Lantern Room/ });
  await expect(research).toHaveAttribute("href", websiteUrl);
  await expect(research).toHaveAttribute("rel", "noopener noreferrer");
  await expect(research).toBeInViewport({ ratio: 1 });
  expect((await research.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await research.boundingBox())!.y).toBeGreaterThanOrEqual(60);
  expect(unexpected).toEqual([]);
});


test("reopening a market lead goes to the right campaign and then the recorded reply", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const added = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Evening Parade " + Date.now() }
  });
  expect(added.ok(), await added.text()).toBeTruthy();
  const { artistId } = await added.json();
  const headers = { origin, "x-artist-id": artistId };
  async function save(url: string, data: object, method = "POST") {
    const response = await page.request.fetch(api + url, { method, headers, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response;
  }
  await save("/auth/session/artist", { artistId });
  await save("/manager/members", { name: "Linked Performer", linkedOperatorId: me.operator.id });
  const city = "Oklahoma City";
  await save("/booking-profile", { homeCity: city, homeRegion: "OK", homeCountry: "US",
    genres: ["soul"], targetCapacityMin: 80, targetCapacityMax: 350, bookingPitch: "A live soul set." }, "PUT");
  const name = "Willow Room";
  const websiteUrl = "http://www.thevenue.com/";
  const prospect = await (await save("/booking-prospects", { name, kind: "venue", city, status: "qualified", websiteUrl })).json();
  await save("/booking-prospects/" + prospect.id + "/contact",
    { contact: { fullName: "Sample Buyer", email: "willow@example.test" } }, "PUT");
  const external: string[] = [];
  await page.route("**://www.thevenue.com/**", route => {
    external.push("opened without intent");
    return route.abort();
  });
  await page.goto("/booking?tab=venues#prospect-" + prospect.id);
  const row = page.locator("#prospect-" + prospect.id);
  await expect(row).toBeFocused();
  await expect.soft(row.getByRole("link", { name: /Research Willow Room/ })).toHaveAttribute("href", websiteUrl);
  const campaign = await (await save("/booking-campaigns", { name: "Willow support", subjectTemplate: "Opening slot",
    bodyTemplate: "Hi {{contactName}}", defaultFollowUpDays: 7, deliveryMode: "draft_only" })).json();
  const recipient = await (await save("/booking-campaigns/" + campaign.id + "/recipients", { prospectId: prospect.id })).json();
  async function reopen(anchor: string, suffix: string) {
    await page.goto("/manager");
    const open = page.getByTestId("market-pitch-desk").getByRole("link", { name, exact: true });
    await expect(open).toHaveAttribute("href", new RegExp("#" + anchor + "$"));
    await open.press("Enter");
    const target = page.locator("#" + anchor);
    await expect(target).toBeAttached();
    await expect.soft(target).toBeFocused();
    await expect.soft(target).toBeInViewport();
    expect.soft((await target.boundingBox())!.y).toBeGreaterThanOrEqual(64);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/market-" + suffix + ".png", scale: "css" });
  }
  await reopen("campaign-recipient-" + recipient.id, "recipient");
  // Seed a fictional inbound message only for the just-created artist in the isolated browser database.
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  const replyId = "fiction" + recipient.id;
  await db.connect();
  try {
    const inserted = await db.query(`INSERT INTO "BookingReply"
      (id, "artistId", "recipientId", "providerMessageId", "providerThreadId", "fromEmail", subject, snippet, "receivedAt", "updatedAt")
      SELECT $1, c."artistId", r.id, $1, $1, 'willow@example.test', 'March', 'Can you open next Friday?', NOW(), NOW()
      FROM "BookingCampaignRecipient" r JOIN "BookingCampaign" c ON c.id = r."campaignId"
      WHERE r.id = $2 AND c."artistId" = $3 AND c.id = $4`, [replyId, recipient.id, artistId, campaign.id]);
    expect(inserted.rowCount).toBe(1);
  } finally {
    await db.end();
  }
  await reopen("reply-" + replyId, "reply");
  expect(external).toEqual([]);
});

test("Home and the desk keep a verified pitch separate from a test for the same buyer", async ({ page }) => {
  const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
  const origin = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
  await page.goto(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const sourceArtistId = me.memberships.find((row: { role: string }) => row.role === "owner").artistId;
  const added = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId, name: "Satin Avenue " + Date.now() }
  });
  expect(added.ok()).toBeTruthy();
  const { artistId } = await added.json();
  const headers = { origin, "x-artist-id": artistId };
  async function save(url: string, data: object, method = "POST") {
    const response = await page.request.fetch(api + url, { method, headers, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response;
  }
  await save("/auth/session/artist", { artistId });
  await save("/manager/members", { name: "Linked Performer", linkedOperatorId: me.operator.id });
  const city = "Tulsa";
  await save("/booking-profile", { homeCity: city, homeRegion: "OK", homeCountry: "US",
    genres: ["soul"], targetCapacityMin: 80, targetCapacityMax: 350, bookingPitch: "A live soul set." }, "PUT");
  const name = "Meadow Room";
  const to = "fixture@meadow.music";
  const prospect = await (await save("/booking-prospects", { name, kind: "venue", city, status: "qualified" })).json();
  await save("/booking-prospects/" + prospect.id + "/contact", { contact: { fullName: "Sample Buyer", email: to } }, "PUT");
  const fixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { Client } = fixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  // Fixture rows only. A saved real-mode receipt is simulated in the test database. No provider call.
  async function seed(title: string, mode: "mock" | "real") {
    const campaign = await (await save("/booking-campaigns", { name: title, subjectTemplate: "Opening slot",
      bodyTemplate: "Hi {{contactName}}", defaultFollowUpDays: 7, deliveryMode: "send_on_execution" })).json();
    const { id } = await (await save("/booking-campaigns/" + campaign.id + "/recipients", { prospectId: prospect.id })).json();
    const active = await db.query(`UPDATE "BookingCampaign" SET status = 'active' WHERE id = $1 AND "artistId" = $2`,
      [campaign.id, artistId]);
    expect(active.rowCount).toBe(1);
    const messageId = "fixture-" + id;
    const payload = {
      campaign: { campaignId: campaign.id, deliveryMode: "send_on_execution", recipients: [{ recipientId: id }] },
      drafts: [{ message: { to, subject: title, body: "fixture-only-content" } }],
      executionResult: { gmailMode: mode, sent: [{ recipientId: id, status: "sent", messageId }] }
    };
    const result = await db.query(`WITH member AS (
      UPDATE "BookingCampaignRecipient" r SET status = 'sent' FROM "BookingCampaign" c
      WHERE r.id = $1 AND r."campaignId" = c.id AND c.id = $2 AND c."artistId" = $3 RETURNING r.id
    ), approval AS (
      INSERT INTO "ApprovalRequest" (id, "artistId", title, status, "actionType", payload, "updatedAt", "executionAttemptedAt")
      SELECT $4, $3, 'Fictional receipt', 'executed', 'outbound_email_send_batch', $5::jsonb, NOW(), NOW() FROM member RETURNING id
    ) INSERT INTO "BookingCampaignDelivery"
      (id, "artistId", "recipientId", "approvalId", status, "providerMessageId", "sentAt", "updatedAt")
      SELECT $4, $3, $1, id, 'sent', $4, NOW(), NOW() FROM approval`,
      [id, campaign.id, artistId, messageId, JSON.stringify(payload)]);
    expect(result.rowCount).toBe(1);
    return id as string;
  }
  const writes: string[] = [];
  async function capture(target: import("@playwright/test").Locator, suffix: string) {
    await expect(target).toBeVisible();
    await target.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(target).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({ path: "e2e-artifacts/mobile-390/receipt-" + suffix + ".png", scale: "css" });
  }
  await db.connect();
  try {
    const spring = await seed("March support", "real");
    const summer = await seed("Summer festival", "mock");
    page.on("request", request => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method()) &&
          /booking-|campaign|approval|contact|prospect|pitch|sync/.test(new URL(request.url()).pathname)) writes.push(request.method());
    });
    const desk = page.getByTestId("market-pitch-desk");
    const open = desk.getByRole("link", { name, exact: true });
    await page.goto("/manager");
    await expect(open).toHaveAttribute("href", "/booking?tab=campaigns#campaign-recipient-" + spring);
    await expect(desk).toContainText("Check the original mailbox");
    await capture(desk, "desk");
    await open.press("Enter");
    await expect(page.locator("#campaign-recipient-" + spring)).toBeFocused();
    const card = (id: string) => page.locator('article[aria-labelledby="campaign-recipient-' + id + '"]');
    await expect(card(spring).getByText("Sent", { exact: true })).toBeVisible();
    await capture(card(spring), "spring");
    await page.goto("/dashboard");
    const tools = page.getByTestId("home-more-tools");
    await tools.getByRole("button", { name: "More numbers & tools" }).click();
    const pitches = tools.getByRole("region", { name: "Who we pitched" });
    const summerLink = pitches.getByRole("link", { name: /Test only.*Summer festival/ });
    await expect(pitches.getByRole("link", { name: /Sent.*March support/ })).toBeVisible();
    await expect(tools.getByTestId("whats-working-summary")).toContainText("1 pitch sent so far");
    await capture(pitches, "home");
    expect((await summerLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await summerLink.press("Enter");
    await expect(page.locator("#campaign-recipient-" + summer)).toBeFocused();
    await expect(card(summer)).toContainText("No email went out from this test");
    await capture(card(summer), "test");
    const broken = await db.query('UPDATE "BookingCampaignDelivery" SET "providerMessageId" = NULL WHERE "recipientId" = $1 AND "artistId" = $2', [spring, artistId]);
    expect(broken.rowCount).toBe(1);
    await page.goto("/manager");
    await expect(desk).toContainText("This send is unconfirmed");
    await capture(desk, "unknown");
    await open.press("Enter");
    await expect(page.locator("#campaign-recipient-" + spring)).toBeFocused();
    await expect(card(spring)).toContainText("Check Sent");
    await capture(card(spring), "check");
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture(card(spring), "desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/manager/market-pitch-desk", route => route.fulfill({
      status: 403, contentType: "application/json", body: JSON.stringify({ message: "Access unavailable" })
    }));
    await page.goto("/manager");
    await expect(desk.getByRole("alert")).toBeVisible();
    await expect(desk).not.toContainText(name);
    await capture(desk, "denied");
    expect(writes).toEqual([]);

    // Return to the same buyer with two verified campaigns, a test and an
    // incomplete receipt. The question must open the precise campaign recipient.
    await page.unroute("**/manager/market-pitch-desk");
    const april = await seed("April opening", "real");
    const may = await seed("May support", "real");
    const aged = await db.query(`UPDATE "BookingCampaignDelivery" SET "sentAt" =
      NOW() - CASE WHEN "recipientId" = $2 THEN INTERVAL '13 days' ELSE INTERVAL '10 days' END
      WHERE "artistId" = $1 AND "recipientId" IN ($2, $3, $4, $5)`, [artistId, april, may, spring, summer]);
    expect(aged.rowCount).toBe(4);
    const writesBeforeAsk = writes.length;
    await page.goto("/duder");
    const panel = page.locator('section[aria-labelledby="ask-storyboard-heading"]');
    await page.locator("#storyboard-question").fill("Which venues haven't replied in 7 days?");
    await panel.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(panel).toContainText("No reply recorded");
    await expect(panel).toContainText("original mailbox");
    await expect(panel).not.toContainText(/March support|Summer festival|fixture-only-content/);
    const links = panel.locator('a[href*="#campaign-recipient-"]');
    await expect(links).toHaveCount(2);
    for (const [index, id] of [april, may].entries()) {
      await expect(links.nth(index)).toHaveAttribute("href", "/booking?tab=campaigns#campaign-recipient-" + id);
      expect((await links.nth(index).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await capture(links.first(), "unanswered");
    await links.last().press("Enter");
    await expect(page.locator("#campaign-recipient-" + may)).toBeFocused();
    await expect(card(may).getByText("Sent", { exact: true })).toBeVisible();
    await capture(card(may), "unanswered-open");
    expect(writes).toHaveLength(writesBeforeAsk);
  } finally {
    await db.end();
    await save("/auth/session/artist", { artistId: sourceArtistId });
  }
});
