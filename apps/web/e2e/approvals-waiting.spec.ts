import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { OutboundEmailBatchPayload, VenueContactAddPayload } from "@storyboard/shared";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const api = (process.env.E2E_API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const web = (process.env.E2E_WEB_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, timezoneId: "UTC" });

async function createBand(request: APIRequestContext, name: string) {
  await request.get(`${api}/auth/dev/login`);
  const me = await (await request.get(`${api}/auth/me`)).json();
  const workspace = await request.post(`${api}/onboarding/additional-artist`, {
    headers: { origin: web },
    data: { sourceArtistId: me.currentArtistId ?? me.memberships[0].artistId, name }
  });
  expect(workspace.ok(), await workspace.text()).toBe(true);
  const { artistId } = await workspace.json();
  const requireFixture = createRequire(__filename);
  const { requireTestDatabaseUrl } = requireFixture("../../../scripts/test-database.mjs");
  const { Client } = requireFixture("pg");
  const db = new Client({ connectionString: requireTestDatabaseUrl() });
  await db.connect();
  return { artistId, operatorId: me.operator.id, db };
}

/**
 * An owner who comes back after a few days sees on Home's first phone screen
 * that requests are waiting, opens them, and decides one each way without help.
 */
test("Home shows waiting approvals at 390x844 and the owner approves one and turns one down", async ({ page, request }) => {
  const capture = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: `e2e-artifacts/mobile-390/approvals-waiting/${name}.png`, animations: "disabled" });
  };
  const tap = async (control: Locator) => {
    await expect(control).toBeVisible();
    const box = await control.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
    await control.tap();
  };

  const { artistId, db } = await createBand(request, "Juniper Creek");
  const venue = randomUUID();
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
  const pitchId = randomUUID(), hold = randomUUID(), folder = randomUUID(), contact = randomUUID();
  try {
    await db.query('INSERT INTO "Venue" (id,"artistId",name,city,"updatedAt") VALUES ($1,$2,$3,$4,NOW())',
      [venue, artistId, "The Pet Shop", "Oklahoma City"]);
    // Different kinds, different ages, nobody has decided.
    const rows = [
      { id: pitchId, title: "Follow-up pitch to The Pet Shop", status: "pending", actionType: "outbound_email_batch", age: 6,
        payload: { drafts: [{ venueId: venue, message: { to: "buyer@example.test", subject: "Following up", body: "Checking on our dates." } }] } satisfies OutboundEmailBatchPayload },
      { id: hold, title: "Hold Sun Mar 14 at The Pet Shop", status: "pending", actionType: "calendar_hold_batch", age: 4,
        payload: { holds: [{ kind: "hold", title: "The Pet Shop", start: "2027-03-14T20:00:00.000Z", end: "2027-03-14T23:00:00.000Z", timeZone: "America/Chicago" }] } },
      { id: folder, title: "Create the show folder", status: "proposed", actionType: "drive_ensure_folder", age: 3,
        payload: { folderName: "The Pet Shop" } },
      { id: contact, title: "Add The Pet Shop buyer as a contact", status: "pending", actionType: "venue_contact_add", age: 2,
        payload: { bookingReplyId: randomUUID(), prospectId: null, venueId: venue, fullName: "Sam Buyer",
          email: "buyer@example.test", reason: "The venue said Sam handles booking." } satisfies VenueContactAddPayload }
    ];
    for (const row of rows) {
      await db.query(`INSERT INTO "ApprovalRequest" (id,"artistId",title,status,"actionType",payload,"createdAt","updatedAt")
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
      [row.id, artistId, row.title, row.status, row.actionType, JSON.stringify(row.payload), daysAgo(row.age)]);
    }
  } finally { await db.end(); }

  await page.goto("/login");
  const signIn = page.getByRole("link", { name: "Dev login (local only)" });
  await expect(signIn).toBeVisible();
  await capture("01-sign-in");
  await tap(signIn);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.locator('[data-home-ready="true"]')).toBeVisible();
  await page.getByRole("banner").getByRole("combobox", { name: "Band" }).selectOption(artistId);
  const waiting = page.getByTestId("approvals-waiting");
  await expect(waiting.getByRole("heading", { name: "4 requests are waiting for you" })).toBeVisible();
  // On the first screen, not below the fold.
  await expect(waiting).toBeInViewport({ ratio: 1 });
  const today = page.getByTestId("manager-today");
  const badge = page.getByRole("banner").getByTestId("approval-count-badge");
  await expect(badge).toHaveText("4");
  await expect(waiting).toContainText("Follow-up pitch to The Pet Shop");
  await expect(waiting).toContainText("Approve or reject each request.");
  await expect(waiting).not.toContainText("sent");
  await expect(today.locator(".sb-btn-primary")).toHaveCount(1);
  await expect(today.getByRole("link", { name: /^Review approvals?$/ })).toHaveCount(1);
  const review = waiting.getByRole("link", { name: "Review approvals" });
  await capture("02-home");
  await tap(review);
  await expect(page).toHaveURL(/\/approvals#pending-decisions$/);
  await expect(page.getByRole("heading", { name: "Needs a decision" })).toBeVisible();

  const pitch = page.getByRole("article", { name: "Follow-up pitch to The Pet Shop" });
  await expect(pitch.getByRole("region", { name: "Email checks" })).toBeVisible();

  const pending = page.getByRole("region", { name: "Needs a decision" });
  await expect(pending.getByRole("article")).toHaveCount(4);
  await expect(pending.getByRole("heading", { name: "Needs a decision" })).toBeInViewport({ ratio: 1 });
  await capture("03-review");

  // A sticky receipt can be present in the viewport but hidden by the phone header.
  const expectReceipt = async (message: string) => {
    const receipt = page.getByText(message);
    await expect(receipt).toBeVisible();
    await expect(receipt).toBeInViewport({ ratio: 1 });
    const header = await page.getByRole("banner").boundingBox();
    expect((await receipt.boundingBox())!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  };

  const holdCard = page.locator(`#approval-${hold}`);
  await holdCard.scrollIntoViewIfNeeded();
  await expect(holdCard.getByTestId("approval-age")).toContainText("Check the details before you approve.");
  await capture("04-hold");
  await tap(holdCard.getByRole("button", { name: "Approve", exact: true }));
  await expect(pending.getByRole("article")).toHaveCount(3);
  await expectReceipt("Approval saved.");
  await tap(page.getByRole("link", { name: "Ready to carry out 1" }));
  await expect(page).toHaveURL(/\/approvals#ready-to-execute$/);
  const readyHeading = page.locator("#ready-to-execute-heading");
  await expect(readyHeading).toBeInViewport({ ratio: 1 });
  const approvalReceipt = await page.getByText("Approval saved.").boundingBox();
  expect((await readyHeading.boundingBox())!.y).toBeGreaterThanOrEqual(approvalReceipt!.y + approvalReceipt!.height);
  await expect(page.locator(`#ready-to-execute #approval-${hold}`)).toBeInViewport({ ratio: 1 });
  await expect(holdCard.getByTestId("approval-age")).toContainText("Check the details before you carry it out.");
  await capture("05-approved");

  const folderCard = page.locator(`#approval-${folder}`);
  await tap(folderCard.getByRole("button", { name: "Reject", exact: true }));
  await expect(page.getByText("Approval saved.")).toBeHidden();
  await folderCard.scrollIntoViewIfNeeded();
  await capture("06-confirm-reject");
  await tap(folderCard.getByRole("button", { name: "Confirm reject" }));
  await expect(pending.getByRole("article")).toHaveCount(2);
  await expect(folderCard).toHaveCount(0);
  await expectReceipt("Set aside.");
  await capture("07-rejected");

  await tap(page.getByTestId("band-tab-bar").getByRole("link", { name: "Home", exact: true }));
  await expect(waiting.getByRole("heading", { name: "2 requests are waiting for you" })).toBeVisible();
  await expect(badge).toHaveText("3");
  await expect(today).toContainText("1 approved request is ready to carry out");
  await expect(today.locator(".sb-btn-primary")).toHaveCount(1);
  await expect(today.getByText("1 approved request is ready to carry out")).toBeInViewport({ ratio: 1 });
  await capture("08-home");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  // Read back the saved decisions independently of the queue and its receipts.
  for (const [id, status] of [[pitchId, "pending"], [hold, "approved"], [folder, "rejected"], [contact, "pending"]]) {
    const result = await page.request.get(`${api}/approvals/${id}`, { headers: { "x-artist-id": artistId } });
    expect(result.ok()).toBe(true);
    expect(await result.json()).toMatchObject({ id, status, executionAttemptedAt: null });
  }
});

test("Home counts only requests the signed-in person can decide", async ({ page }) => {
  const { artistId, operatorId, db } = await createBand(page.request, "Cedar Run");
  const waiting = page.getByTestId("approvals-waiting");
  const badge = page.getByRole("banner").getByTestId("approval-count-badge");
  const changeRole = (role: string) => db.query(
    'UPDATE "ArtistMembership" SET role=$1 WHERE "artistId"=$2 AND "operatorId"=$3', [role, artistId, operatorId]);
  try {
    await db.query(`INSERT INTO "ApprovalRequest" (id,"artistId",title,status,"actionType",payload,"updatedAt")
      VALUES ($1,$2,'Publish the Friday show announcement','pending','social_post_batch',$3,NOW())`,
    [randomUUID(), artistId, { postId: randomUUID() }]);
    await page.goto("/dashboard");
    await expect(waiting).toContainText("1 request is waiting for you");
    await expect(badge).toHaveText("1");

    // Social posts are executable, so only the checklist belongs in approvedNotExecutable.
    const reconciled = randomUUID();
    await db.query(`INSERT INTO "ApprovalRequest" (id,"artistId",title,status,"actionType",payload,"executionAttemptedAt","updatedAt")
      VALUES ($1,$6,'Friday post','approved','social_post_batch','{}',NULL,NOW()),
             ($2,$6,'Saturday post','approved','social_post_batch','{}',NOW() AT TIME ZONE 'UTC',NOW()),
             ($3,$6,'Sunday post','failed','social_post_batch','{}',NOW() AT TIME ZONE 'UTC',NOW()),
             ($4,$6,'Monday post','failed','social_post_batch','{}',NOW() AT TIME ZONE 'UTC',NOW()),
             ($5,$6,'Release checklist','approved','release_checklist_draft','{}',NULL,NOW())`,
    [randomUUID(), randomUUID(), randomUUID(), reconciled, randomUUID(), artistId]);
    await db.query(`INSERT INTO "ApprovalReconciliation"
      (id,"artistId","approvalId",outcome,note,evidence,"idempotencyKey","observedAt")
      VALUES ($1,$2,$3,'no_external_effect_observed','Checked the post history.','{}',$4,NOW())`,
    [randomUUID(), artistId, reconciled, randomUUID()]);

    const checkCounts = async (social: 0 | 1) => {
      const expected = {
        pendingDecision: social, readyToExecute: social, executionInProgress: social,
        needsReconciliation: social, reconciled: social, approvedNotExecutable: 1, attentionTotal: social * 3
      };
      const home = await (await page.request.get(`${api}/dashboard/home`)).json();
      const me = await (await page.request.get(`${api}/auth/me?shell=1`)).json();
      const queue = await (await page.request.get(`${api}/approvals/work-queue`)).json();
      expect(queue.counts).toEqual(expected);
      expect(home.stats.approvalAttention).toEqual(expected);
      expect(me.shell.approvalAttention).toEqual(expected);
      expect(home.oldestPendingTitle).toBe(social ? "Publish the Friday show announcement" : null);
      return queue;
    };
    await checkCounts(1);
    await changeRole("member");
    const queue = await checkCounts(0);
    expect(queue.capabilities.canDecide).toBe(false);
    expect(queue.counts.pendingDecision).toBe(0);
    await page.reload();
    await expect(page.getByTestId("dashboard-loaded")).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await expect(badge).toHaveText("0");

    await db.query(`INSERT INTO "ApprovalRequest" (id,"artistId",title,status,"actionType",payload,"updatedAt")
      VALUES ($1,$2,'Create the show folder','proposed','drive_ensure_folder',$3,NOW())`,
    [randomUUID(), artistId, { folderName: "Friday show" }]);
    await page.reload();
    await expect(waiting).toContainText("1 request is waiting for you");
    await expect(badge).toHaveText("1");
    await expect(waiting).toContainText("Create the show folder");
    await expect(waiting).not.toContainText("Publish the Friday show announcement");
    await waiting.getByRole("link", { name: "Review approvals" }).tap();
    const pending = page.getByRole("region", { name: "Needs a decision" });
    await expect(pending.getByRole("article")).toHaveCount(1);
    await expect(pending.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  } finally {
    await changeRole("owner");
    await db.end();
  }
});
