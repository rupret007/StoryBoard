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
