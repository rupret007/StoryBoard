import { expect, test } from "@playwright/test";
import type { OutboundEmailBatchPayload, VenueContactAddPayload } from "@storyboard/shared";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

/**
 * An owner who comes back after a few days sees on Home's first phone screen
 * that requests are waiting, opens them, and decides one each way without help.
 */
test("Home shows waiting approvals at 390x844 and the owner approves one and turns one down", async ({ page }) => {
  await page.goto(`${api}/auth/dev/login`);
  const me = await (await page.request.get(`${api}/auth/me`)).json();
  const workspace = await page.request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name: `Waiting Band ${Date.now()}` }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const selected = await page.request.post(`${api}/auth/session/artist`, {
    headers: { origin: web }, data: { artistId }
  });
  expect(selected.ok(), await selected.text()).toBe(true);

  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  const venue = randomUUID();
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
  const hold = randomUUID(), folder = randomUUID();
  try {
    await db.query('INSERT INTO "Venue" (id,"artistId",name,city,"updatedAt") VALUES ($1,$2,$3,$4,NOW())',
      [venue, artistId, "The Pet Shop", "Oklahoma City"]);
    // Different kinds, different ages, nobody has decided.
    const rows = [
      { id: randomUUID(), title: "Follow-up pitch to The Pet Shop", status: "pending", actionType: "outbound_email_batch", age: 6,
        payload: { drafts: [{ venueId: venue, message: { to: "buyer@example.test", subject: "Following up", body: "Checking on our dates." } }] } satisfies OutboundEmailBatchPayload },
      { id: hold, title: "Hold Sun Mar 14 at The Pet Shop", status: "pending", actionType: "calendar_hold_batch", age: 4,
        payload: { holds: [{ kind: "hold", title: "The Pet Shop", start: "2027-03-14T20:00:00.000Z", end: "2027-03-14T23:00:00.000Z", timeZone: "America/Chicago" }] } },
      { id: folder, title: "Create the show folder", status: "proposed", actionType: "drive_ensure_folder", age: 3,
        payload: { folderName: "The Pet Shop" } },
      { id: randomUUID(), title: "Add The Pet Shop buyer as a contact", status: "pending", actionType: "venue_contact_add", age: 2,
        payload: { bookingReplyId: randomUUID(), prospectId: null, venueId: venue, fullName: "Sam Buyer",
          email: "buyer@example.test", reason: "The venue said Sam handles booking." } satisfies VenueContactAddPayload }
    ];
    for (const row of rows) {
      await db.query(`INSERT INTO "ApprovalRequest" (id,"artistId",title,status,"actionType",payload,"createdAt","updatedAt")
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
      [row.id, artistId, row.title, row.status, row.actionType, JSON.stringify(row.payload), daysAgo(row.age)]);
    }
  } finally { await db.end(); }

  await page.goto("/dashboard");
  const waiting = page.getByTestId("approvals-waiting");
  await expect(waiting.getByRole("heading", { name: "4 requests are waiting for you" })).toBeVisible();
  // On the first screen, not below the fold.
  await expect(waiting).toBeInViewport({ ratio: 1 });
  await expect(waiting.getByText("These requests haven’t been sent.")).toBeVisible();
  const review = waiting.getByRole("link", { name: "Review approvals" });
  const box = await review.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);

  await review.click();
  await expect(page).toHaveURL(/\/approvals#pending-decisions$/);
  await expect(page.getByRole("heading", { name: "Needs a decision" })).toBeVisible();

  const pitch = page.getByRole("article", { name: "Follow-up pitch to The Pet Shop" });
  await expect(pitch.getByRole("region", { name: "Email checks" })).toBeVisible();

  // A sticky receipt can be present in the viewport but hidden by the phone header.
  const expectReceipt = async (message: string) => {
    const receipt = page.getByText(message);
    await expect(receipt).toBeVisible();
    await expect(receipt).toBeInViewport({ ratio: 1 });
    const header = await page.getByRole("banner").boundingBox();
    expect((await receipt.boundingBox())!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  };

  const holdCard = page.locator(`#approval-${hold}`);
  await holdCard.getByRole("button", { name: "Approve", exact: true }).click();
  await expectReceipt("Approval saved.");
  const folderCard = page.locator(`#approval-${folder}`);
  await folderCard.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(page.getByText("Approval saved.")).toBeHidden();
  await folderCard.getByRole("button", { name: "Confirm reject" }).click();
  await expectReceipt("Set aside.");

  await page.goto("/dashboard");
  await expect(waiting.getByRole("heading", { name: "2 requests are waiting for you" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
