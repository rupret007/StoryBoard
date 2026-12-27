import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const api = process.env.E2E_API_URL ?? "http://127.0.0.1:4000";
const origin = process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000";

for (const action of ["Approve and make drafts", "Approve and send"]) {
  test(`${action} keeps a venue pitch waiting without Gmail`, async ({ page }) => {
    // A regular owner with neither a band nor a personal Google connection.
    const fixture = createRequire(__filename);
    const { Client } = fixture("pg");
    const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
    const { signSessionPayload } = fixture("../../api/dist/auth/session-cookie.js");
    const secret = process.env.SESSION_SECRET;
    if (!secret) throw new Error("Test session signing requires SESSION_SECRET");
    const db = new Client({ connectionString: requireTestDatabaseUrl() });
    const artistId = randomUUID();
    const operatorId = randomUUID();
    await db.connect();
    try {
      await db.query('INSERT INTO "Artist" (id, name, slug, "updatedAt") VALUES ($1,$2,$3,NOW())',
        [artistId, "Evening Parade", `pitch-${artistId}`]);
      await db.query('INSERT INTO "Operator" (id, email, "updatedAt") VALUES ($1,$2,NOW())', [operatorId, `${operatorId}@example.test`]);
      await db.query('INSERT INTO "ArtistMembership" (id, "operatorId", "artistId", role) VALUES ($1,$2,$3,$4)',
        [randomUUID(), operatorId, artistId, "owner"]);
      const value = signSessionPayload({ v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 3600000 }, secret);
      await page.context().addCookies([{ name: "sb_session", value, url: origin, httpOnly: true, sameSite: "Lax" }]);
      async function save(path: string, data: object, method = "POST") {
        const response = await page.request.fetch(api + path, { method, headers: { origin, "x-artist-id": artistId }, data });
        expect(response.ok(), await response.text()).toBe(true);
        return response.json();
      }
      await save("/booking-profile", {
        homeCity: "Chicago", genres: ["rock"], targetCapacityMin: 100, targetCapacityMax: 350, bookingPitch: "We play original rock."
      }, "PUT");
      const room = await save("/booking-prospects", { kind: "venue", status: "qualified", name: "Willow Room", city: "Chicago" });
      await save(`/booking-prospects/${room.id}/contact`, { contact: { fullName: "Casey", email: "casey@example.test" } }, "PUT");
      const campaign = await save("/booking-campaigns", {
        name: "Willow Room in May", subjectTemplate: "Opening slot in May", deliveryMode: "draft_only",
        bodyTemplate: "Hi {{contactName}}, we're looking to play in Chicago. Could we open a show you already have booked in May? {{bookingPitch}}"
      });
      const path = `/booking-campaigns/${campaign.id}`;
      await save(path + "/recipients", { prospectId: room.id });
      const { approval } = await save(path + "/prepare-approval", {});

      await page.goto("/approvals");
      const card = page.locator("#approval-" + approval.id);
      const outcome = page.waitForResponse(response => response.request().method() === "POST" &&
        (response.url() === api + `/approvals/${approval.id}/execute` ||
          (response.url() === api + `/approvals/${approval.id}/approve` && !response.ok())));
      await card.getByRole("button", { name: action, exact: true }).click();
      const response = await outcome;
      const result = await db.query(`SELECT a.status, a."executionState", a."executionAttemptedAt", a."actionType",
          d.status AS delivery, r.status AS recipient
        FROM "ApprovalRequest" a JOIN "BookingCampaignDelivery" d ON d."approvalId" = a.id
        JOIN "BookingCampaignRecipient" r ON r.id = d."recipientId" WHERE a.id = $1`, [approval.id]);
      expect(result.rows).toEqual([{
        status: "pending", executionState: "none", executionAttemptedAt: null, actionType: "outbound_email_batch",
        delivery: "pending", recipient: "approval_requested"
      }]);
      expect(response.status()).toBe(400);
      const refusal = page.getByText(/Gmail is not connected.*Nothing was drafted or sent/i);
      await expect(refusal).toContainText(/Manage email accounts.*copy the message/i);
      await expect(refusal).toBeInViewport({ ratio: 1 });
      expect((await refusal.boundingBox())!.y).toBeGreaterThanOrEqual(64);
      await expect(card.getByRole("button", { name: action, exact: true })).toBeEnabled();
      await expect(card.getByTestId("approval-email-preview")).toContainText("Could we open a show you already have booked in May?");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      const mode = action.endsWith("send") ? "send" : "draft";
      await page.screenshot({ path: `e2e-artifacts/mobile-390/pitch-no-gmail-${mode}.png`, scale: "css" });

      await page.goto("/booking?tab=campaigns");
      const recipient = page.getByRole("article", { name: "Willow Room", exact: true });
      await expect(recipient).toContainText("Waiting for approval");
      await expect(recipient).not.toContainText(/Draft created|Sent|Test only/i);
    } finally {
      await db.end();
    }
  });
}

test("selected pitches and Quick approvals keep the Gmail refusal on screen", async ({ page }) => {
  // Three waiting pitches, none with Gmail: two sent together from Approvals, one approved on Quick approvals.
  const fixture = createRequire(__filename);
  const { Client } = fixture("pg");
  const { requireTestDatabaseUrl } = fixture("../../../scripts/test-database.mjs");
  const { signSessionPayload } = fixture("../../api/dist/auth/session-cookie.js");
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Test session signing requires SESSION_SECRET");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  const artistId = randomUUID();
  const operatorId = randomUUID();
  await db.connect();
  try {
    await db.query('INSERT INTO "Artist" (id, name, slug, "updatedAt") VALUES ($1,$2,$3,NOW())',
      [artistId, "Lantern Street", `pitch-batch-${artistId}`]);
    await db.query('INSERT INTO "Operator" (id, email, "updatedAt") VALUES ($1,$2,NOW())', [operatorId, `${operatorId}@example.test`]);
    await db.query('INSERT INTO "ArtistMembership" (id, "operatorId", "artistId", role) VALUES ($1,$2,$3,$4)',
      [randomUUID(), operatorId, artistId, "owner"]);
    const value = signSessionPayload({ v: 1, operatorId, currentArtistId: artistId, iat: Date.now(), exp: Date.now() + 3600000 }, secret);
    await page.context().addCookies([{ name: "sb_session", value, url: origin, httpOnly: true, sameSite: "Lax" }]);
    async function save(path: string, data: object, method = "POST") {
      const response = await page.request.fetch(api + path, { method, headers: { origin, "x-artist-id": artistId }, data });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    }
    await save("/booking-profile", {
      homeCity: "Chicago", genres: ["rock"], targetCapacityMin: 100, targetCapacityMax: 350, bookingPitch: "We play original rock."
    }, "PUT");
    async function pitch(room: string) {
      const prospect = await save("/booking-prospects", { kind: "venue", status: "qualified", name: room, city: "Chicago" });
      await save(`/booking-prospects/${prospect.id}/contact`, { contact: { fullName: "Casey", email: `${room.toLowerCase().replace(/ /g, ".")}@example.test` } }, "PUT");
      const campaign = await save("/booking-campaigns", {
        name: `Pitch ${room}`, subjectTemplate: `Opening slot at ${room}`, deliveryMode: "draft_only",
        bodyTemplate: "Hi {{contactName}}, we're looking to play in Chicago. Could we open a show you already have booked in May? {{bookingPitch}}"
      });
      const path = `/booking-campaigns/${campaign.id}`;
      await save(path + "/recipients", { prospectId: prospect.id });
      const { approval } = await save(path + "/prepare-approval", {});
      return approval.id as string;
    }
    // Preparing approvals concurrently can conflict in the serializable campaign transaction.
    const first = await pitch("Room One");
    const second = await pitch("Room Two");
    const third = await pitch("Room Three");
    const refusalText = /Gmail is not connected.*Nothing was drafted or sent/i;

    await page.goto("/approvals");
    for (const id of [first, second]) await page.locator("#approval-" + id).getByRole("checkbox").first().check();
    const together = page.getByRole("button", { name: /Approve and send 2 selected/ });
    await together.scrollIntoViewIfNeeded();
    await together.click();
    const refusal = page.getByText(refusalText);
    await expect(refusal).toBeVisible();
    await expect(refusal).toBeInViewport({ ratio: 1 });
    expect((await refusal.boundingBox())!.y).toBeGreaterThanOrEqual(64);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/pitch-no-gmail-selected.png", scale: "css" });

    await page.goto("/approvals/quick");
    const row = page.locator("li").filter({ hasText: "Room Three" });
    const approveOnly = row.getByRole("button", { name: "Approve only", exact: true });
    await approveOnly.scrollIntoViewIfNeeded();
    await approveOnly.click();
    const quickRefusal = row.getByText(refusalText);
    await expect(quickRefusal).toBeVisible();
    await expect(quickRefusal).toBeInViewport({ ratio: 1 });
    expect((await quickRefusal.boundingBox())!.y).toBeGreaterThanOrEqual(64);
    await page.screenshot({ path: "e2e-artifacts/mobile-390/pitch-no-gmail-quick-approve.png", scale: "css" });

    const pending = await db.query('SELECT count(*)::int AS n FROM "ApprovalRequest" WHERE id = ANY($1) AND status = $2',
      [[first, second, third], "pending"]);
    expect(pending.rows).toEqual([{ n: 3 }]);
  } finally {
    await db.end();
  }
});
