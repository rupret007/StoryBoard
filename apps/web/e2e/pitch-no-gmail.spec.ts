import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { expect, test, type Locator, type Page } from "@playwright/test";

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

type Pitch = { id: string; recipientId: string };
type Pitches = [Pitch, Pitch, Pitch];

async function preparePitches(page: Page, artistId: string) {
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
    const { approval, previews } = await save(path + "/prepare-approval", {});
    return { id: approval.id, recipientId: previews[0].recipientId };
  }
  return pitch;
}

test("five selected pitches stay below the phone header and decision result", async ({ page }) => {
  await page.request.get(api + "/auth/dev/login");
  const me = await (await page.request.get(api + "/auth/me")).json();
  const workspace = await page.request.post(api + "/onboarding/additional-artist", {
    headers: { origin }, data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: "Lantern Street" }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const pitch = await preparePitches(page, artistId);
  for (const room of ["Willow", "Cedar", "Elm", "Aspen", "Pine", "Oak"]) await pitch(room + " Room");

  const button = page.getByRole("button", { name: "Approve and send 5 selected" });
  async function capture(name: string) {
    const path = `e2e-artifacts/mobile-390/${name}.png`;
    await page.screenshot({ path, scale: "css" });
    await test.info().attach(name, { path, contentType: "image/png" });
  }

  async function selectFiveAndScroll(cards: Locator) {
    await expect(cards).toHaveCount(6);
    for (let i = 0; i < 5; i++) await cards.nth(i).getByRole("checkbox", { name: /^Select / }).check();
    await cards.last().evaluate(card => card.scrollIntoView({ block: "center" }));
    await expectOnPhone(button);
    const header = (await page.getByRole("banner").boundingBox())!;
    const box = (await button.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  await page.goto("/approvals/quick");
  await selectFiveAndScroll(page.getByTestId("quick-queue").locator("ol > li"));
  await capture("approvals-bulk-quick");

  await page.goto("/approvals");
  const cards = page.locator("#pending-decisions").getByRole("article");
  await selectFiveAndScroll(cards);
  await capture("approvals-bulk-selected");

  async function checkSummaryJump() {
    await page.getByRole("link", { name: /Needs a decision/ }).click();
    const heading = page.locator("#pending-decisions-heading");
    await expect(heading).toBeInViewport({ ratio: 1 });
    const bar = (await button.boundingBox())!;
    expect.soft((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  }
  await checkSummaryJump();
  await cards.last().getByRole("button", { name: "Reject", exact: true }).click();
  await cards.last().getByRole("button", { name: "Confirm reject" }).click();
  await expect(cards).toHaveCount(5);
  await cards.last().evaluate(card => card.scrollIntoView({ block: "center" }));
  const receipt = page.getByText("Set aside.", { exact: true });
  await expectOnPhone(receipt);
  await expectOnPhone(button);
  const result = (await receipt.boundingBox())!;
  expect((await button.boundingBox())!.y).toBeGreaterThanOrEqual(result.y + result.height);
  await capture("approvals-bulk");
  await checkSummaryJump();
  await capture("approvals-bulk-summary");

  // A failed decision wraps to several lines on a phone. Keep the five selections.
  await page.route(api + "/approvals/*/reject", route => route.fulfill({ status: 503 }));
  await cards.last().getByRole("button", { name: "Reject", exact: true }).click();
  await cards.last().getByRole("button", { name: "Confirm reject" }).click();
  const error = page.getByRole("alert").filter({ hasText: "Refresh Approvals" });
  await expectOnPhone(error);
  const alert = (await error.boundingBox())!;
  expect(alert.height).toBeGreaterThan(result.height);
  expect((await button.boundingBox())!.y).toBeGreaterThanOrEqual(alert.y + alert.height);
  await checkSummaryJump();
  await capture("approvals-bulk-error");
});

async function waitingPitches({ page }: { page: Page }, use: (pitches: Pitches) => Promise<void>) {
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
    const pitch = await preparePitches(page, artistId);
    // Preparing approvals concurrently can conflict in the serializable campaign transaction.
    const first = await pitch("Room One");
    const second = await pitch("Room Two");
    const third = await pitch("Room Three");
    await use([first, second, third]);

    const pending = await db.query('SELECT count(*)::int AS n FROM "ApprovalRequest" WHERE id = ANY($1) AND status = $2',
      [[first.id, second.id, third.id], "pending"]);
    expect(pending.rows).toEqual([{ n: 3 }]);
  } finally {
    await db.end();
  }
}

const pitchTest = test.extend<{ pitches: Pitches }>({ pitches: waitingPitches });
const refusalText = /Gmail is not connected.*Nothing was drafted or sent/i;

async function expectOnPhone(notice: Locator) {
  await expect(notice).toBeVisible();
  await expect(notice).toBeInViewport({ ratio: 1 });
  const page = notice.page();
  const box = (await notice.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(64);
  expect(box.y + box.height).toBeLessThanOrEqual((await page.getByTestId("band-tab-bar").boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
}

pitchTest("selected pitches and Quick approvals keep the Gmail refusal on screen", async ({ page, pitches }) => {
  const [first, second] = pitches;
  await page.goto("/approvals");
  for (const { id } of [first, second]) await page.locator("#approval-" + id).getByRole("checkbox").first().check();
  const together = page.getByRole("button", { name: /Approve and send 2 selected/ });
  await together.scrollIntoViewIfNeeded();
  await together.click();
  const refusal = page.getByText(refusalText);
  await expectOnPhone(refusal);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/pitch-no-gmail-selected.png", scale: "css" });

  await page.goto("/approvals/quick");
  const row = page.locator("li").filter({ hasText: "Room Three" });
  const approveOnly = row.getByRole("button", { name: "Approve only", exact: true });
  await approveOnly.scrollIntoViewIfNeeded();
  await approveOnly.click();
  const quickRefusal = row.getByText(refusalText);
  await expectOnPhone(quickRefusal);
  await page.screenshot({ path: "e2e-artifacts/mobile-390/pitch-no-gmail-quick-approve.png", scale: "css" });

  await row.getByRole("button", { name: "Approve and send", exact: true }).click();
  await expectOnPhone(page.getByRole("region", { name: "Send results" }).getByText(refusalText));
  await expect(page.getByText(refusalText)).toHaveCount(1);
});

// Simulate only the successful receipt. The disconnected pitches still hit the real Gmail guard.
async function simulateSend(page: Page, pitch: Pitch, quick = false) {
  await page.route(api + `/approvals/${quick ? "quick/" : ""}${pitch.id}/approve`, route =>
    route.fulfill({ json: { id: pitch.id, status: "approved", revision: 2, contentHash: "a".repeat(64) } }));
  await page.route(api + `/approvals/${pitch.id}/execute`, route =>
    route.fulfill({ json: { status: "executed", payload: { executionResult: {
      gmailMode: "real", sent: [{ recipientId: pitch.recipientId, status: "sent" }]
    } } } }));
}

pitchTest("a mixed batch names the refused pitches alongside the sent receipt", async ({ page, pitches }) => {
  await simulateSend(page, pitches[0]);
  await page.goto("/approvals");
  for (const { id } of pitches) await page.locator("#approval-" + id).getByRole("checkbox").first().check();
  await page.getByRole("button", { name: "Approve and send 3 selected" }).click();
  const results = page.getByRole("region", { name: "Send results" });
  await expect(results.getByText("Sent", { exact: true })).toBeVisible();
  const alert = results.getByRole("alert");
  await expect(alert).toContainText("Gmail is not connected");
  await expect(alert).toContainText("Room Two");
  await expect(alert).toContainText("Room Three");
  await expect(alert).not.toContainText(/Room One|Nothing was drafted or sent/);
  await expectOnPhone(alert);
});

pitchTest("Quick approvals clears the refusal after a successful send", async ({ page, pitches }) => {
  await page.goto("/approvals/quick");
  const row = page.locator("li").filter({ hasText: "Room One" });
  await row.getByRole("button", { name: "Approve only" }).click();
  await expect(page.getByText(refusalText)).toBeVisible();
  await simulateSend(page, pitches[0], true);
  await row.getByRole("button", { name: "Approve and send", exact: true }).click();
  await expect(page.getByText("Sent", { exact: true })).toBeVisible();
  await expect(page.getByText(refusalText)).toHaveCount(0);
});

pitchTest("a selected pitch shows its refusal with the reject form open", async ({ page, pitches }) => {
  await page.goto("/approvals");
  const card = page.locator("#approval-" + pitches[0].id);
  await card.getByRole("checkbox").first().check();
  await card.getByRole("button", { name: "Reject", exact: true }).click();
  await page.getByRole("button", { name: "Approve and send 1 selected" }).click();
  await expect(card.getByRole("button", { name: "Confirm reject" })).toBeVisible();
  const alert = card.getByText(refusalText);
  await expectOnPhone(alert);
});
